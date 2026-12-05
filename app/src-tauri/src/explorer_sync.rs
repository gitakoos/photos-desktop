/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

//! Carries what is done in the Proton Photos folder over to the library.
//!
//! File Explorer changes the folder first and tells the provider afterwards, so the
//! folder is watched (`ReadDirectoryChangesExW`, which names every entry by its file
//! id), the events are gathered until the folder has been quiet for a moment, and the
//! batch is read with `explorer_rules`. What it asks of the library goes to the sidecar;
//! the folder is then filled again from the library, which puts back whatever the
//! library did not take and brings the copies a move left behind.
//!
//! The marks Explorer's "Always keep on this device" and "Free up space" leave on a file
//! are handed to the provider as they come, outside the batches.
//!
//! What the app itself does in the folder (making its folders, clearing placeholders
//! the library no longer has) is registered as its own beforehand and is not read back.

#![cfg(windows)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::explorer_rules::{self as rules, Action, Change, Library, RawEvent, RawKind};
use crate::notices::Notice;

/// How long the folder has to stay quiet before a batch is read, and the longest a
/// batch keeps gathering while it does not.
const QUIET: Duration = Duration::from_millis(1500);
const LONGEST_BATCH: Duration = Duration::from_secs(10);
/// How long a path stays marked as the app's own doing. The watcher reads an event as it
/// happens, so a few seconds is plenty; longer, and the user's own delete or rename of the
/// same file right after a fill would be taken for the app's and never reach the library.
const OWN_FOR: Duration = Duration::from_secs(5);
/// How long a path stays marked as moved out of the folder: Explorer downloads the file
/// before it asks, and moves it straight after.
const MOVED_OUT_FOR: Duration = Duration::from_secs(60);

fn marks(which: &'static OnceLock<Mutex<HashMap<String, Instant>>>) -> &'static Mutex<HashMap<String, Instant>> {
    which.get_or_init(|| Mutex::new(HashMap::new()))
}

static OWN: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
static MOVED_OUT: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();

fn mark(which: &'static OnceLock<Mutex<HashMap<String, Instant>>>, rel: &str, lasting: Duration) {
    let mut m = marks(which).lock().unwrap();
    let now = Instant::now();
    m.retain(|_, until| *until > now);
    m.insert(rel.to_lowercase(), now + lasting);
}

fn marked(which: &'static OnceLock<Mutex<HashMap<String, Instant>>>, rel: &str) -> bool {
    let m = marks(which).lock().unwrap();
    m.get(&rel.to_lowercase()).is_some_and(|until| *until > Instant::now())
}

/// Something the app is about to do at `rel` (relative to the folder's root), which the
/// watcher must not read as the user's.
pub fn expect_own(rel: &str) {
    mark(&OWN, rel, OWN_FOR);
}

pub fn is_own(rel: &str) -> bool {
    marked(&OWN, rel)
}

/// A file Explorer is moving out of the folder: it leaves as an ordinary copy, and its
/// disappearing is not a deletion.
pub fn note_moved_out(rel: &str) {
    mark(&MOVED_OUT, rel, MOVED_OUT_FOR);
}

/// How long the photo a placeholder carried is remembered after Explorer deleted, moved or
/// renamed it, for the batch that reads the change back.
const IDENTITY_FOR: Duration = Duration::from_secs(60);

fn identities() -> &'static Mutex<HashMap<String, (String, Instant)>> {
    static IDENTITIES: OnceLock<Mutex<HashMap<String, (String, Instant)>>> = OnceLock::new();
    IDENTITIES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The photo the placeholder at `rel` carries, from the provider's callback as Explorer
/// deletes, moves or renames it. The change is read back once the file is gone from that path,
/// and then this, not the name, says which photo it was.
pub fn note_identity(rel: &str, uid: &str) {
    if uid.is_empty() {
        return;
    }
    let mut m = identities().lock().unwrap();
    let now = Instant::now();
    m.retain(|_, (_, until)| *until > now);
    m.insert(rel.to_lowercase(), (uid.to_string(), now + IDENTITY_FOR));
}

fn identity_at(rel: &str) -> Option<String> {
    let m = identities().lock().unwrap();
    m.get(&rel.to_lowercase()).filter(|(_, until)| *until > Instant::now()).map(|(uid, _)| uid.clone())
}

/// A path under the folder's root, relative to it, or None for one outside it.
pub fn relative(root: &Path, path: &Path) -> Option<String> {
    path.strip_prefix(root).ok().map(|r| r.to_string_lossy().into_owned())
}

/// Whether the file put in at `path` is a photo or video the upload takes.
fn takes_file(path: &Path) -> bool {
    crate::file_types::is_media_file(path, &crate::local_file::extension_of(&path.to_string_lossy()))
}

/// Files that are never photos: Explorer's own and editors' scratch files.
fn ignorable(rel: &str) -> bool {
    let name = rules::name_of(rel).to_lowercase();
    name == "desktop.ini"
        || name == "thumbs.db"
        || name.starts_with("~$")
        || name.starts_with(".~")
        || name.ends_with(".tmp")
        || name.ends_with(".part")
        || name.ends_with(".crdownload")
}

/// A running watcher, and what it takes to make it let go of the folder.
struct Watching {
    stop: Arc<AtomicBool>,
    /// The folder's handle while the watcher holds one, so a read waiting for news can be cancelled.
    handle: Arc<AtomicIsize>,
    thread: std::thread::JoinHandle<()>,
}

static WATCHING: Mutex<Option<Watching>> = Mutex::new(None);

/// Whether the slot holds a watcher that still runs.
fn watching(slot: &Option<Watching>) -> bool {
    slot.as_ref().is_some_and(|w| !w.thread.is_finished())
}

/// Starts watching the folder. A watcher that runs already is left alone.
pub fn start(app: tauri::AppHandle, root: PathBuf) {
    let mut slot = WATCHING.lock().unwrap_or_else(|p| p.into_inner());
    if watching(&slot) {
        return;
    }
    let (tx, rx) = channel();
    let stop = Arc::new(AtomicBool::new(false));
    let handle = Arc::new(AtomicIsize::new(0));
    let watch_app = app.clone();
    let (watch_stop, watch_handle) = (stop.clone(), handle.clone());
    let thread = std::thread::spawn(move || watch(watch_app, root, tx, watch_stop, watch_handle));
    std::thread::spawn(move || gather(app, rx));
    *slot = Some(Watching { stop, handle, thread });
}

/// Stops watching and lets go of the folder. Returns once the watcher has ended, or false if it
/// did not end in time.
pub fn stop() -> bool {
    stop_within(Duration::from_secs(5))
}

fn stop_within(limit: Duration) -> bool {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::IO::CancelIoEx;
    let Some(watching) = WATCHING.lock().unwrap_or_else(|p| p.into_inner()).take() else {
        return true;
    };
    watching.stop.store(true, Ordering::SeqCst);
    // A cancel that lands before the watcher has begun its read finds nothing to cancel, so
    // it is repeated until the watcher is gone.
    let until = Instant::now() + limit;
    while !watching.thread.is_finished() {
        let raw = watching.handle.load(Ordering::SeqCst);
        if raw != 0 {
            let _ = unsafe { CancelIoEx(HANDLE(raw as *mut core::ffi::c_void), None) };
        }
        if Instant::now() >= until {
            // Not ended in time: it is told to go on and stays the folder's watcher, so a move
            // that stops here leaves the folder watched.
            watching.stop.store(false, Ordering::SeqCst);
            *WATCHING.lock().unwrap_or_else(|p| p.into_inner()) = Some(watching);
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = watching.thread.join();
    true
}

/// Reads the folder's change notifications and forwards them, one event at a time.
fn watch(app: tauri::AppHandle, root: PathBuf, tx: Sender<RawEvent>, stop: Arc<AtomicBool>, held: Arc<AtomicIsize>) {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::*;

    // FILE_LIST_DIRECTORY, every sharing mode, and FILE_FLAG_BACKUP_SEMANTICS to open a folder.
    let dir = match std::fs::OpenOptions::new().access_mode(0x1).share_mode(0x7).custom_flags(0x0200_0000).open(&root) {
        Ok(f) => f,
        Err(e) => {
            crate::note(&app, &format!("[explorer] watcher could not open the folder: {:?}", e.kind()));
            return;
        }
    };
    let handle = HANDLE(dir.as_raw_handle());
    held.store(handle.0 as isize, Ordering::SeqCst);
    let mut buf = vec![0u64; 16_384];
    loop {
        // The handle is published above, so a stop either cancels the read or is seen here.
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let mut got = 0u32;
        let filter = FILE_NOTIFY_CHANGE_FILE_NAME
            | FILE_NOTIFY_CHANGE_DIR_NAME
            | FILE_NOTIFY_CHANGE_ATTRIBUTES
            | FILE_NOTIFY_CHANGE_LAST_WRITE
            | FILE_NOTIFY_CHANGE_SIZE;
        let read = unsafe {
            ReadDirectoryChangesExW(
                handle,
                buf.as_mut_ptr() as *mut _,
                (buf.len() * 8) as u32,
                true,
                filter,
                Some(&mut got),
                None,
                None,
                ReadDirectoryNotifyExtendedInformation,
            )
        };
        if let Err(e) = read {
            if !stop.load(Ordering::SeqCst) {
                crate::note(&app, &format!("[explorer] watcher stopped: {e:?}"));
            }
            break;
        }
        if got == 0 {
            // More happened than fit in the buffer: nothing to read back reliably, so the
            // folder is filled again from the library instead.
            crate::note(&app, "[explorer] too many changes at once, refreshing the folder");
            request_refresh(&app);
            continue;
        }
        let base = buf.as_ptr() as *const u8;
        let mut offset = 0usize;
        loop {
            // The entries are only 4-byte aligned, so every read of one is unaligned.
            let at = unsafe { base.add(offset) } as *const FILE_NOTIFY_EXTENDED_INFORMATION;
            let info: FILE_NOTIFY_EXTENDED_INFORMATION = unsafe { std::ptr::read_unaligned(at) };
            let len = info.FileNameLength as usize / 2;
            let name_at = unsafe { std::ptr::addr_of!((*at).FileName) } as *const u8;
            let name: Vec<u16> =
                (0..len).map(|i| unsafe { std::ptr::read_unaligned(name_at.add(i * 2) as *const u16) }).collect();
            let rel = String::from_utf16_lossy(&name);
            // Explorer's "Always keep on this device" and "Free up space" change only a mark,
            // which the provider acts on.
            if info.Action == FILE_ACTION_MODIFIED && crate::cloud_mount::pin_mark(info.FileAttributes).is_some() {
                crate::cloud_mount::pin_mark_changed(&app, rel.clone());
            }
            let kind = match info.Action {
                FILE_ACTION_ADDED => Some(RawKind::Added),
                FILE_ACTION_REMOVED => Some(RawKind::Removed),
                FILE_ACTION_RENAMED_OLD_NAME => Some(RawKind::RenamedOld),
                FILE_ACTION_RENAMED_NEW_NAME => Some(RawKind::RenamedNew),
                FILE_ACTION_MODIFIED => Some(RawKind::Modified),
                _ => None,
            };
            if let Some(kind) = kind {
                if !ignorable(&rel) && !is_own(&rel) {
                    let event = RawEvent {
                        kind,
                        rel,
                        file_id: info.FileId,
                        dir: info.FileAttributes & 0x10 != 0,
                        placeholder: info.FileAttributes & 0x400 != 0,
                    };
                    if tx.send(event).is_err() {
                        held.store(0, Ordering::SeqCst);
                        return;
                    }
                }
            }
            if info.NextEntryOffset == 0 {
                break;
            }
            offset += info.NextEntryOffset as usize;
        }
    }
    held.store(0, Ordering::SeqCst);
}

/// Gathers events into batches, each read once the folder has been quiet for a moment.
fn gather(app: tauri::AppHandle, rx: Receiver<RawEvent>) {
    // Departures a batch cut short could not place yet, read again with the next one.
    let mut held: Vec<RawEvent> = Vec::new();
    loop {
        let mut batch = std::mem::take(&mut held);
        if batch.is_empty() {
            let Ok(first) = rx.recv() else { return };
            batch.push(first);
        }
        let started = Instant::now();
        let mut cut_short = false;
        loop {
            match rx.recv_timeout(QUIET) {
                Ok(e) => {
                    batch.push(e);
                    if started.elapsed() > LONGEST_BATCH {
                        cut_short = true;
                        break;
                    }
                }
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        // A batch is read against the folder's index, which a fill in progress is
        // rebuilding; it waits for the fill to finish.
        let _filling = crate::cloud_mount::populate_lock();
        drop(_filling);
        if cut_short {
            // Nothing is taken away while events are still coming: a removal waits
            // until the folder is quiet, when its move or its folder has shown up.
            let (now, later) = rules::hold_departures(batch);
            held = later;
            if !now.is_empty() {
                apply(&app, &now);
            }
        } else {
            apply(&app, &batch);
        }
    }
}

/// The library as the folder shows it: which photo a path holds, which album a folder is.
struct Index {
    photos: HashMap<String, String>,
    known: std::collections::HashSet<String>,
}

impl Index {
    fn new(photos: HashMap<String, String>) -> Index {
        let known = photos.values().cloned().collect();
        Index { photos, known }
    }
}

impl Library for Index {
    /// The photo the file carried, as the provider was told when it went, and only a photo of
    /// this library; the folder's index by name only for a file the provider was not asked
    /// about.
    fn photo_at(&self, rel: &str) -> Option<String> {
        match identity_at(rel) {
            Some(uid) => self.known.contains(&uid).then_some(uid),
            None => self.photos.get(&rel.to_lowercase()).cloned(),
        }
    }
    fn album_named(&self, folder: &str) -> Option<String> {
        crate::cloud_mount::album_for_folder(folder)
    }
}

fn apply(app: &tauri::AppHandle, batch: &[RawEvent]) {
    if crate::cloud_mount::detaching() {
        crate::note(app, "[explorer] uninstall is clearing the folder, nothing taken from the library");
        return;
    }
    let changes = rules::read_batch(batch);
    if changes.is_empty() {
        return;
    }
    let index = Index::new(crate::cloud_mount::photos_by_path());
    let mut refresh = false;
    let deletes_to_trash = crate::cloud_mount::explorer_deletes_to_trash();
    let mut removed_here: Vec<String> = Vec::new();
    for change in &changes {
        if let Change::Removed { rel, .. } = change {
            if marked(&MOVED_OUT, rel) {
                // Taken out of the folder as an ordinary copy: the library keeps it.
                refresh = true;
                continue;
            }
        }
        let mut action = rules::action_for(change, &index);
        if !crate::cloud_mount::explorer_edits_enabled() {
            action = rules::without_edits(action);
        }
        if let Some(photo) = rules::removed_here_only(change, &action, deletes_to_trash) {
            removed_here.push(photo);
            continue;
        }
        if action == Action::Nothing {
            continue;
        }
        crate::note(app, &format!("[explorer] {}", describe(&action)));
        refresh |= run(app, &action, &album_folder(change));
    }
    if !removed_here.is_empty() {
        crate::note(app, &format!("[explorer] {} removed from this PC only, kept in the library", removed_here.len()));
        crate::keep_all::note_removed(app, &removed_here);
        refresh = true;
    }
    if refresh {
        request_refresh(app);
    }
}

/// The action's kind, for the log: never a name or a uid.
fn describe(action: &Action) -> &'static str {
    match action {
        Action::Trash { .. } => "to trash",
        Action::FromAlbum { .. } => "out of an album",
        Action::IntoAlbum { .. } => "into an album",
        Action::Favorite { .. } => "favourite",
        Action::Unfavorite { .. } => "no longer a favourite",
        Action::Restore { .. } => "restore",
        Action::RenamePhoto { .. } => "rename a photo",
        Action::RenameAlbum { .. } => "rename an album",
        Action::DeleteAlbum { .. } => "delete an album",
        Action::Upload { .. } => "upload",
        Action::NewFolder { .. } => "new folder",
        Action::PutBack { .. } => "put back",
        Action::Nothing => "nothing",
    }
}

/// Whether a library call did what it was asked, for every item it names.
fn changed(app: &tauri::AppHandle, method: &str, params: serde_json::Value) -> bool {
    match crate::sidecar_rpc(app, method, params) {
        Ok(serde_json::Value::Array(results)) => {
            results.iter().all(|r| r.get("ok").and_then(|v| v.as_bool()) == Some(true))
        }
        Ok(serde_json::Value::Object(o)) => o.get("status").and_then(|v| v.as_str()).is_none_or(|s| s == "deleted"),
        Ok(_) => true,
        Err(e) => {
            crate::note(app, &format!("[explorer] {method} failed: {e}"));
            false
        }
    }
}

/// The album folder a change happened in, by name, for the notice that names the album.
fn album_folder(change: &Change) -> String {
    let rel = match change {
        Change::Removed { rel, dir: true } => rel.as_str(),
        Change::Removed { rel, .. } | Change::Added { rel, .. } => rules::parent_of(rel),
        Change::Moved { from, .. } => rules::parent_of(from),
    };
    rules::name_of(rel).to_string()
}

/// What Explorer said "permanently" about, said as it happened: into the Proton trash,
/// out of an album, and the like.
fn notice_for(action: &Action, album: &str) -> Option<Notice> {
    match action {
        Action::Trash { .. } => Some(Notice::Trashed),
        Action::FromAlbum { .. } => Some(Notice::LeftAlbum(album.to_string())),
        Action::Unfavorite { .. } => Some(Notice::Unfavorited),
        Action::DeleteAlbum { .. } => Some(Notice::AlbumDeleted(album.to_string())),
        Action::Restore { .. } => Some(Notice::Restored),
        _ => None,
    }
}

/// Carries one action out; true when the folder should be filled again afterwards.
fn run(app: &tauri::AppHandle, action: &Action, album: &str) -> bool {
    use serde_json::json;
    let ok = match action {
        Action::Trash { photo } => changed(app, "trashPhotos", json!({ "uids": [photo] })),
        Action::FromAlbum { album, photo } => {
            changed(app, "removePhotosFromAlbum", json!({ "albumUid": album, "uids": [photo] }))
        }
        Action::IntoAlbum { album, photo, leaving } => {
            let added = changed(app, "addPhotosToAlbum", json!({ "albumUid": album, "uids": [photo] }));
            match leaving {
                Some(from) if added => changed(app, "removePhotosFromAlbum", json!({ "albumUid": from, "uids": [photo] })),
                _ => added,
            }
        }
        Action::Favorite { photo } => changed(app, "setFavorite", json!({ "uids": [photo], "favorite": true })),
        Action::Unfavorite { photo } => changed(app, "setFavorite", json!({ "uids": [photo], "favorite": false })),
        Action::Restore { photo } => changed(app, "restorePhotos", json!({ "uids": [photo] })),
        Action::RenamePhoto { photo, name } => changed(app, "renamePhoto", json!({ "uid": photo, "name": name })),
        Action::RenameAlbum { album, name } => changed(app, "renameAlbum", json!({ "uid": album, "name": name })),
        Action::DeleteAlbum { album } => {
            changed(app, "deleteAlbum", json!({ "uid": album, "saveToTimeline": true }))
        }
        Action::Upload { rel, album, new_album, favorite } => {
            start_upload(app, rel.clone(), album.clone(), new_album.clone(), *favorite);
            return false;
        }
        // An album to be: made with its first photo, so an empty folder makes nothing.
        Action::NewFolder { .. } => return false,
        Action::PutBack { .. } => true,
        Action::Nothing => return false,
    };
    if !ok {
        crate::note(app, &format!("[explorer] could not {}", describe(action)));
        // A photo deleted here that did not reach the trash is not downloaded again while
        // every photo is kept; the trash is asked once more on the next round.
        if let Action::Trash { photo } = action {
            crate::keep_all::note_untrashed(app, photo);
        }
    } else if let Some(notice) = notice_for(action, album) {
        crate::notices::tell(app, notice);
    }
    true
}

/// Fills the folder again from the library, soon and once, however many batches ask.
pub fn request_refresh(app: &tauri::AppHandle) {
    static PENDING: Mutex<bool> = Mutex::new(false);
    {
        let mut pending = PENDING.lock().unwrap();
        if *pending {
            return;
        }
        *pending = true;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        *PENDING.lock().unwrap() = false;
        crate::cloud_mount::refresh_mount(&app);
    });
}

/// How long a file that arrived may keep changing before it is uploaded anyway, and how
/// long it has to stay still before it counts as complete.
const SETTLE_LIMIT: Duration = Duration::from_secs(10 * 60);
const SETTLE_STILL: Duration = Duration::from_secs(2);

/// Waits for a file that arrived to be complete: the same size and time twice, two
/// seconds apart, and no one holding it open for writing. False if it went away or never
/// settled, or turned out to be a placeholder.
fn settled(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const REPARSE_POINT: u32 = 0x400;
    let started = Instant::now();
    let mut last: Option<(u64, std::time::SystemTime)> = None;
    while started.elapsed() < SETTLE_LIMIT {
        let Ok(meta) = std::fs::symlink_metadata(path) else { return false };
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & REPARSE_POINT != 0 || !meta.is_file() {
            return false;
        }
        let now = (meta.len(), meta.modified().unwrap_or(std::time::UNIX_EPOCH));
        // Shared for reading only: this fails while anything still has it open to write.
        let free = std::fs::OpenOptions::new().read(true).share_mode(0x1).open(path).is_ok();
        if free && last == Some(now) && now.0 > 0 {
            return true;
        }
        last = Some(now);
        std::thread::sleep(SETTLE_STILL);
    }
    false
}

/// Albums being made for new folders, by lowercased folder name, so the photos of one
/// folder arriving one after another make one album between them.
static NEW_ALBUMS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// The album a new folder in `Albums\` stands for, made the first time it is needed.
fn album_for_new_folder(app: &tauri::AppHandle, folder: &str) -> Result<String, String> {
    if let Some(uid) = crate::cloud_mount::album_for_folder(folder) {
        return Ok(uid);
    }
    let mut made = NEW_ALBUMS.lock().unwrap();
    let made = made.get_or_insert_with(HashMap::new);
    if let Some(uid) = made.get(&folder.to_lowercase()) {
        return Ok(uid.clone());
    }
    let answer = crate::sidecar_rpc(app, "createAlbum", serde_json::json!({ "name": folder }))?;
    let uid = answer.get("uid").and_then(|v| v.as_str()).ok_or("no album came back")?.to_string();
    made.insert(folder.to_lowercase(), uid.clone());
    Ok(uid)
}

/// A copy of the file to upload from, in a folder of its own under `pfp-drop`, so the
/// upload reads a file nothing else is changing. The original stays where it was put,
/// and becomes the photo's own copy in the folder once the upload is in the library.
fn stage(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?;
    let mut tag = [0u8; 8];
    getrandom_fill(&mut tag);
    let folder = std::env::temp_dir()
        .join("pfp-drop")
        .join(tag.iter().map(|b| format!("{b:02x}")).collect::<String>());
    std::fs::create_dir_all(&folder).ok()?;
    let staged = folder.join(name);
    std::fs::copy(path, &staged).ok()?;
    Some(staged)
}

/// A file in the folder that is being uploaded, as it was when its copy was staged.
struct StagedFrom {
    rel: String,
    size: u64,
    modified: Option<std::time::SystemTime>,
}

/// The staged copies being uploaded, by their path, back to the file in the folder.
static STAGED: OnceLock<Mutex<HashMap<String, StagedFrom>>> = OnceLock::new();

fn staged_from() -> &'static Mutex<HashMap<String, StagedFrom>> {
    STAGED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The files in the folder whose photo went up as a lighter copy, sent to the Recycle Bin so
/// the photo's own copy can take their place at the refill that follows. A file is touched only
/// while it is still exactly as it was staged: an ordinary file, the same size and time.
/// Changed since, or already gone, it is left alone. The Recycle Bin, not a delete: a file
/// moved into the folder has no other copy on this PC.
fn recycle_replaced(app: &tauri::AppHandle) {
    const REPARSE_POINT: u32 = 0x400;
    let taken: Vec<String> = crate::sidecar_rpc(app, "dropReplaced", serde_json::json!({}))
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect();
    let root = crate::cloud_mount::sync_root_path();
    let mut map = staged_from().lock().unwrap();
    for staged in taken {
        let Some(from) = map.remove(&staged) else { continue };
        let path = root.join(&from.rel);
        use std::os::windows::fs::MetadataExt;
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        let unchanged = meta.is_file()
            && meta.file_attributes() & REPARSE_POINT == 0
            && meta.len() == from.size
            && meta.modified().ok() == from.modified;
        if !unchanged {
            continue;
        }
        expect_own(&from.rel);
        match crate::local_file::recycle(&path) {
            Ok(()) => crate::note(app, "[explorer] a file uploaded as a lighter copy went to the Recycle Bin"),
            Err(e) => crate::note(app, &format!("[explorer] could not recycle a file uploaded lighter: {e}")),
        }
    }
    // A staged copy is deleted once its upload is done; only the ones still waiting stay.
    map.retain(|staged, _| Path::new(staged).exists());
}

/// Random bytes for a staging folder's name: it only has to differ between uploads.
fn getrandom_fill(out: &mut [u8]) {
    use std::hash::{BuildHasher, Hasher};
    for chunk in out.chunks_mut(8) {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u128(Instant::now().elapsed().as_nanos());
        let bytes = h.finish().to_le_bytes();
        chunk.copy_from_slice(&bytes[..chunk.len()]);
    }
}

/// Uploads a file that arrived in the folder, once it is complete, into the album its
/// folder stands for (made first for a new folder) or onto the timeline.
fn start_upload(app: &tauri::AppHandle, rel: String, album: Option<String>, new_album: Option<String>, favorite: bool) {
    let app = app.clone();
    std::thread::spawn(move || {
        let path = crate::cloud_mount::sync_root_path().join(&rel);
        if !settled(&path) {
            return;
        }
        // Before the album: a file that is not a photo or video makes no album for a new folder.
        if !takes_file(&path) {
            crate::notices::tell(&app, Notice::NotMedia);
            return;
        }
        let folder = rules::name_of(rules::parent_of(&rel)).to_string();
        let album = match (album, new_album) {
            (Some(uid), _) => Some((uid, folder)),
            (None, Some(name)) => match album_for_new_folder(&app, &name) {
                Ok(uid) => Some((uid, name)),
                Err(e) => {
                    crate::note(&app, &format!("[explorer] could not make the album: {e}"));
                    return;
                }
            },
            (None, None) => None,
        };
        let before = std::fs::metadata(&path).ok();
        let Some(staged) = stage(&path) else {
            crate::note(&app, "[explorer] could not stage a file to upload");
            return;
        };
        let staged_key = staged.to_string_lossy().into_owned();
        if let Some(meta) = before {
            staged_from().lock().unwrap().insert(
                staged_key.clone(),
                StagedFrom { rel: rel.clone(), size: meta.len(), modified: meta.modified().ok() },
            );
        }
        let paths = vec![staged_key.clone()];
        let prep = crate::upload_frame::prepare(&app, &paths);
        let mut params = serde_json::to_value(&prep).unwrap_or_else(|_| serde_json::json!({}));
        params["paths"] = serde_json::json!(paths);
        params["albumUid"] = serde_json::json!(album.as_ref().map(|a| a.0.clone()));
        params["albumName"] = serde_json::json!(album.as_ref().map(|a| a.1.clone()));
        params["favorite"] = serde_json::json!(favorite);
        match crate::sidecar_rpc(&app, "startDropUpload", params) {
            Ok(_) => {
                use tauri::Emitter;
                // The window's upload panel shows these with its own.
                let _ = app.emit("drive-upload", ());
                watch_uploads(&app);
            }
            Err(e) => {
                staged_from().lock().unwrap().remove(&staged_key);
                // The original is still in the folder; the copy made for this upload goes.
                if let Some(folder) = staged.parent() {
                    let _ = std::fs::remove_dir_all(folder);
                }
                crate::note(&app, &format!("[explorer] upload not started: {e}"));
            }
        }
    });
}

/// Fills the folder again once the uploads have finished, which is what turns each
/// uploaded file into the photo's own copy (`reconcile_existing` adopts a local file that
/// matches the library's byte for byte). A file that went up lighter matches nothing, so it
/// goes to the Recycle Bin first and the photo takes its place. One watcher at a time.
fn watch_uploads(app: &tauri::AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static WATCHING: AtomicBool = AtomicBool::new(false);
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let running = |app: &tauri::AppHandle| {
            crate::sidecar_rpc(app, "uploadStatus", serde_json::json!({}))
                .ok()
                .and_then(|s| s.get("running").and_then(|v| v.as_bool()))
                .unwrap_or(false)
        };
        loop {
            std::thread::sleep(Duration::from_secs(3));
            while running(&app) {
                std::thread::sleep(Duration::from_secs(3));
            }
            WATCHING.store(false, Ordering::SeqCst);
            recycle_replaced(&app);
            request_refresh(&app);
            // An upload that started after the last look found the flag still up.
            if !running(&app) || WATCHING.swap(true, Ordering::SeqCst) {
                return;
            }
        }
    });
}

/// The ordinary files the folder held when it was last looked at, sealed in the app's
/// folder. Removed at sign-out, so the next account starts from a fresh look.
pub const SEEN_FILE: &str = "explorer-seen.enc";

/// Adds files to the last look, as if they had been there then, so they are never uploaded as
/// new. Without an earlier look nothing is new anyway, and nothing is written.
pub fn note_seen(app: &tauri::AppHandle, rels: &[String]) {
    if rels.is_empty() {
        return;
    }
    let Ok(Some(text)) = crate::secure_store::read_sealed(app, SEEN_FILE) else { return };
    let merged = with_seen(&text, rels);
    let _ = crate::secure_store::write_sealed(app, SEEN_FILE, &merged);
}

/// The last look's list with `rels` added, each once, in the look's lower case.
fn with_seen(text: &str, rels: &[String]) -> String {
    let mut lines: Vec<String> = text.lines().filter(|l| !l.is_empty()).map(str::to_string).collect();
    let mut known: std::collections::HashSet<String> = lines.iter().cloned().collect();
    for rel in rels {
        let rel = rel.to_lowercase();
        if known.insert(rel.clone()) {
            lines.push(rel);
        }
    }
    lines.join("\n")
}

/// Which of the ordinary files now in the folder are new since the last look. With no
/// earlier look there is nothing to compare against, and nothing is new: the files a
/// version before two-way sync left there, or copies another account kept at its
/// sign-out, are never uploaded without being put there again.
fn new_since(now: &[String], seen: Option<&std::collections::HashSet<String>>) -> Vec<String> {
    let Some(seen) = seen else { return Vec::new() };
    now.iter().filter(|rel| !seen.contains(&rel.to_lowercase())).cloned().collect()
}

/// Files put in the folder while the app was closed, uploaded once it is running again.
/// Only files that arrived since the folder was last looked at count; the first look
/// for an account only notes what is there.
pub fn upload_waiting(app: &tauri::AppHandle) {
    const REPARSE_POINT: u32 = 0x400;
    let root = crate::cloud_mount::sync_root_path();
    let mut folders = vec![rules::PHOTOS.to_string(), format!("{}\\{}", rules::PHOTOS, rules::FAVORITES)];
    if let Ok(entries) = std::fs::read_dir(root.join(rules::ALBUMS)) {
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                folders.push(format!("{}\\{}", rules::ALBUMS, entry.file_name().to_string_lossy()));
            }
        }
    }
    let index = Index::new(crate::cloud_mount::photos_by_path());
    let mut present: Vec<String> = Vec::new();
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(root.join(&folder)) else { continue };
        for entry in entries.flatten() {
            use std::os::windows::fs::MetadataExt;
            // The directory entry's own attributes: nothing here opens a placeholder.
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_file() || meta.file_attributes() & REPARSE_POINT != 0 {
                continue;
            }
            let rel = format!("{folder}\\{}", entry.file_name().to_string_lossy());
            if !ignorable(&rel) {
                present.push(rel);
            }
        }
    }
    let seen: Option<std::collections::HashSet<String>> =
        crate::secure_store::read_sealed(app, SEEN_FILE).ok().flatten().map(|text| {
            text.lines().map(str::to_string).collect()
        });
    for rel in new_since(&present, seen.as_ref()) {
        let change = Change::Added { rel, dir: false, placeholder: false };
        if let action @ Action::Upload { .. } = rules::action_for(&change, &index) {
            run(app, &action, "");
        }
    }
    let noted: Vec<String> = present.iter().map(|rel| rel.to_lowercase()).collect();
    let _ = crate::secure_store::write_sealed(app, SEEN_FILE, &noted.join("\n"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_photo_or_video_put_in_the_folder_is_taken() {
        let dir = std::env::temp_dir().join(format!("pfp-takes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut stream = vec![0u8; 392];
        stream[0] = 0x47;
        stream[188] = 0x47;
        let files: [(&str, &[u8], bool); 5] = [
            ("IMG_1.jpg", b"\xff\xd8\xff\xe0", true),
            ("clip.ts", &stream, true),
            ("invoice.pdf", b"%PDF-1.7", false),
            ("app.ts", b"export const a = 1;", false),
            ("layers.psd", b"8BPS", false),
        ];
        for (name, bytes, taken) in files {
            let path = dir.join(name);
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(takes_file(&path), taken, "{name}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_watcher_that_does_not_stop_in_time_goes_on_and_one_that_ended_counts_as_gone() {
        let stop = Arc::new(AtomicBool::new(false));
        let quit = Arc::new(AtomicBool::new(false));
        let (thread_stop, thread_quit) = (stop.clone(), quit.clone());
        // Busy for a while before it looks at its stop flag, as a watcher held up in a read.
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            while !thread_stop.load(Ordering::SeqCst) && !thread_quit.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        *WATCHING.lock().unwrap() = Some(Watching { stop: stop.clone(), handle: Arc::new(AtomicIsize::new(0)), thread });
        assert!(!stop_within(Duration::from_millis(50)));
        assert!(!stop.load(Ordering::SeqCst), "told to go on");
        std::thread::sleep(Duration::from_millis(400));
        assert!(watching(&WATCHING.lock().unwrap()), "still the folder's watcher after the stop timed out");

        quit.store(true, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(50));
        assert!(!watching(&WATCHING.lock().unwrap()), "an ended watcher leaves room for a new one");
        assert!(stop_within(Duration::from_millis(50)));
        assert!(WATCHING.lock().unwrap().is_none());
    }

    #[test]
    fn only_files_that_arrived_since_the_last_look_are_uploaded() {
        let now = vec!["Photos\\kept.jpg".to_string(), "Photos\\new.jpg".to_string()];
        assert!(new_since(&now, None).is_empty(), "a first look uploads nothing");
        let seen: std::collections::HashSet<String> = ["photos\\kept.jpg".to_string()].into_iter().collect();
        assert_eq!(new_since(&now, Some(&seen)), vec!["Photos\\new.jpg".to_string()]);
    }

    #[test]
    fn copies_turned_into_plain_files_by_a_new_registration_are_not_uploaded() {
        let merged = with_seen("photos\\kept.jpg", &["Photos\\Edited.jpg".to_string(), "Albums\\Trip\\B.jpg".to_string()]);
        let seen: std::collections::HashSet<String> = merged.lines().map(str::to_string).collect();
        let now = vec![
            "Photos\\kept.jpg".to_string(),
            "Photos\\Edited.jpg".to_string(),
            "Albums\\Trip\\B.jpg".to_string(),
            "Photos\\new.jpg".to_string(),
        ];
        assert_eq!(new_since(&now, Some(&seen)), vec!["Photos\\new.jpg".to_string()]);
        assert_eq!(with_seen(&merged, &["photos\\edited.jpg".to_string()]), merged, "each file is noted once");
    }

    #[test]
    fn a_photo_is_known_by_what_its_file_carried_not_by_its_name() {
        let photos: HashMap<String, String> = [
            ("photos\\identity-test.jpg".to_string(), "v~a".to_string()),
            ("photos\\identity-test (2).jpg".to_string(), "v~b".to_string()),
            ("photos\\identity-test (3).jpg".to_string(), "v~c".to_string()),
        ]
        .into_iter()
        .collect();
        let index = Index::new(photos);
        // The name leads to `a`, the file carried `b`: `b` it was.
        note_identity("Photos\\Identity-Test.jpg", "v~b");
        assert_eq!(index.photo_at("Photos\\identity-test.jpg"), Some("v~b".to_string()));
        // A photo this library does not have is nothing to act on, whatever the name says.
        note_identity("Photos\\identity-test (2).jpg", "other~x");
        assert_eq!(index.photo_at("Photos\\identity-test (2).jpg"), None);
        // A file the provider was not asked about is known by the index.
        note_identity("Photos\\identity-test (3).jpg", "");
        assert_eq!(index.photo_at("Photos\\IDENTITY-TEST (3).jpg"), Some("v~c".to_string()));
        assert_eq!(index.photo_at("Photos\\identity-test (4).jpg"), None);
    }

    static TEST_MARKS: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();

    #[test]
    fn a_mark_lapses_and_then_lets_the_users_change_through() {
        mark(&TEST_MARKS, "Photos\\a.jpg", Duration::from_millis(40));
        assert!(marked(&TEST_MARKS, "photos\\A.JPG"));
        assert!(!marked(&TEST_MARKS, "Photos\\b.jpg"));
        std::thread::sleep(Duration::from_millis(60));
        assert!(!marked(&TEST_MARKS, "Photos\\a.jpg"));
        assert!(OWN_FOR <= Duration::from_secs(5));
    }
}
