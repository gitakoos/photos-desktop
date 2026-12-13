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

/// Long enough to outlast the upload of a large file, so the edit that takes the placeholder's place keeps the mark.
const PINNED_FOR: Duration = Duration::from_secs(30 * 60);

fn pinned_gone() -> &'static Mutex<HashMap<String, Instant>> {
    static PINNED: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    PINNED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The ordinary file a rename puts at a pinned placeholder's name does not carry the pin.
pub fn note_pinned(rel: &str) {
    let mut m = pinned_gone().lock().unwrap();
    let now = Instant::now();
    m.retain(|_, until| *until > now);
    m.insert(rel.to_lowercase(), now + PINNED_FOR);
}

/// Whether the placeholder last at `rel` was marked "Always keep", forgetting it.
fn take_pinned(rel: &str) -> bool {
    pinned_gone().lock().unwrap().remove(&rel.to_lowercase()).is_some_and(|until| until > Instant::now())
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
        // Said once the file is shown to be changed: a download or a pin writes to it too.
        if !matches!(action, Action::Replace { .. }) {
            crate::note(app, &format!("[explorer] {}", describe(&action)));
        }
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
        Action::Replace { .. } => "replace a photo with its edit",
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
        Change::Removed { rel, .. } | Change::Added { rel, .. } | Change::Edited { rel } => rules::parent_of(rel),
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
        Action::Replace { rel, photo } => {
            start_replace(app, rel.clone(), photo.clone());
            return false;
        }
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
    settled_as(path, false)
}

/// `settled`, for a file that may also be a photo's copy holding its data (`placeholder`).
fn settled_as(path: &Path, placeholder: bool) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const REPARSE_POINT: u32 = 0x400;
    let started = Instant::now();
    let mut last: Option<(u64, std::time::SystemTime)> = None;
    while started.elapsed() < SETTLE_LIMIT {
        let Ok(meta) = std::fs::symlink_metadata(path) else { return false };
        use std::os::windows::fs::MetadataExt;
        if (!placeholder && meta.file_attributes() & REPARSE_POINT != 0) || !meta.is_file() {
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
        let key = rel.to_lowercase();
        let earlier = {
            let mut map = ARRIVING.lock().unwrap();
            let map = map.get_or_insert_with(HashMap::new);
            map.retain(|_, staged| staged.as_ref().is_none_or(|p| Path::new(p).exists()));
            match map.insert(key.clone(), None) {
                Some(None) => {
                    map.insert(key, None);
                    return;
                }
                earlier => earlier.flatten(),
            }
        };
        let staged = upload_arrived(&app, &rel, album, new_album, favorite, earlier.as_deref());
        let mut map = ARRIVING.lock().unwrap();
        let map = map.get_or_insert_with(HashMap::new);
        match staged.or(earlier) {
            Some(staged) => map.insert(key, Some(staged)),
            None => map.remove(&key),
        };
    });
}

/// Files that arrived in the folder, by lowercased path: None while one settles, then the copy staged for its upload.
static ARRIVING: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

/// Whether the file at `path` is still the very file that was staged as `staged`.
fn same_as_staged(staged: &str, path: &Path) -> bool {
    let map = staged_from().lock().unwrap();
    let Some(from) = map.get(staged) else { return false };
    std::fs::metadata(path).is_ok_and(|m| m.len() == from.size && m.modified().ok() == from.modified)
}

/// Uploads a file that arrived once it is complete; the copy staged for it, or None when nothing new went up.
fn upload_arrived(
    app: &tauri::AppHandle,
    rel: &str,
    album: Option<String>,
    new_album: Option<String>,
    favorite: bool,
    earlier: Option<&str>,
) -> Option<String> {
    let app = app.clone();
    let rel = rel.to_string();
    let path = crate::cloud_mount::sync_root_path().join(&rel);
    if !settled(&path) {
        return None;
    }
    if let Some(earlier) = earlier {
        let key = serde_json::json!({ "path": earlier });
        let state = crate::sidecar_rpc(&app, "dropUploadState", key.clone())
            .ok()
            .and_then(|v| v.get("state").and_then(|s| s.as_str()).map(str::to_string));
        match rules::upload_again(state.as_deref().map(|s| (s, same_as_staged(earlier, &path)))) {
            rules::UploadAgain::Skip => return None,
            rules::UploadAgain::WithdrawEarlier => {
                let _ = crate::sidecar_rpc(&app, "withdrawDrop", key);
            }
            rules::UploadAgain::Upload => {}
        }
    }
    // Before the album: a file that is not a photo or video makes no album for a new folder.
    if !takes_file(&path) {
        crate::notices::tell(&app, Notice::NotMedia);
        return None;
    }
    let folder = rules::name_of(rules::parent_of(&rel)).to_string();
    let album = match (album, new_album) {
        (Some(uid), _) => Some((uid, folder)),
        (None, Some(name)) => match album_for_new_folder(&app, &name) {
            Ok(uid) => Some((uid, name)),
            Err(e) => {
                crate::note(&app, &format!("[explorer] could not make the album: {e}"));
                return None;
            }
        },
        (None, None) => None,
    };
    let before = std::fs::metadata(&path).ok();
    let Some(staged) = stage(&path) else {
        crate::note(&app, "[explorer] could not stage a file to upload");
        return None;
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
            Some(staged_key)
        }
        Err(e) => {
            staged_from().lock().unwrap().remove(&staged_key);
            // The original is still in the folder; the copy made for this upload goes.
            if let Some(folder) = staged.parent() {
                let _ = std::fs::remove_dir_all(folder);
            }
            crate::note(&app, &format!("[explorer] upload not started: {e}"));
            None
        }
    }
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

/// Sealed, removed at sign-out; lines are `uid sha1` (done) or `uid sha1 tries next_ms` (failed, retried from next_ms).
pub const EDITS_FILE: &str = "explorer-edits.enc";

/// Edits remembered; the oldest go first.
const EDITS_KEPT: usize = 500;

const REPLACE_POLL: Duration = Duration::from_secs(1);

/// The wait before each next try of an edit whose upload failed; past the last, it is given up.
const EDIT_RETRY_WAITS: [Duration; 4] =
    [Duration::from_secs(60), Duration::from_secs(5 * 60), Duration::from_secs(30 * 60), Duration::from_secs(2 * 3600)];

fn edit_key(uid: &str, sha1: &[u8; 20]) -> String {
    format!("{uid} {}", sha1.iter().map(|b| format!("{b:02x}")).collect::<String>())
}

/// Where an edit stands in the list.
#[derive(Debug, PartialEq)]
enum EditState {
    New,
    Done,
    /// Its upload failed `tries` times; the next try is due at `next_ms`.
    Waiting { tries: usize, next_ms: i64 },
}

fn key_of_line(line: &str) -> Option<(String, &str)> {
    let mut words = line.split_whitespace();
    let (uid, sha1) = (words.next()?, words.next()?);
    Some((format!("{uid} {sha1}"), line))
}

fn edit_state(text: &str, key: &str) -> EditState {
    let Some(line) = text.lines().filter_map(key_of_line).find(|(k, _)| k == key).map(|(_, l)| l) else {
        return EditState::New;
    };
    let words: Vec<&str> = line.split_whitespace().collect();
    match (words.get(2).and_then(|w| w.parse().ok()), words.get(3).and_then(|w| w.parse().ok())) {
        (Some(tries), Some(next_ms)) => EditState::Waiting { tries, next_ms },
        _ => EditState::Done,
    }
}

/// The list with `key`'s line set to `line` (or dropped for None), last, the oldest dropped past the cap.
fn with_line(text: &str, key: &str, line: Option<String>) -> String {
    let mut lines: Vec<String> = text
        .lines()
        .filter(|l| !l.trim().is_empty() && key_of_line(l).is_some_and(|(k, _)| k != key))
        .map(str::to_string)
        .collect();
    lines.extend(line);
    let skip = lines.len().saturating_sub(EDITS_KEPT);
    lines[skip..].join("\n")
}

/// The list of edits with `key` done, the oldest dropped past the cap; None when it was done before.
fn with_edit(text: &str, key: &str) -> Option<String> {
    (edit_state(text, key) != EditState::Done).then(|| with_line(text, key, Some(key.to_string())))
}

/// What one more failed upload of an edit came to.
#[derive(Debug, PartialEq)]
enum FailedTry {
    /// The first: the user is told once.
    First(Duration),
    /// Tried again after `Duration`.
    Again(Duration),
    /// Every try failed: done with, and the user told it was given up.
    GaveUp,
}

/// The list with one more failed upload of `key` at `now_ms`, and what it came to.
fn with_failed_try(text: &str, key: &str, now_ms: i64) -> (String, FailedTry) {
    let tries = match edit_state(text, key) {
        EditState::Waiting { tries, .. } => tries + 1,
        _ => 1,
    };
    let Some(wait) = EDIT_RETRY_WAITS.get(tries - 1).copied() else {
        return (with_line(text, key, Some(key.to_string())), FailedTry::GaveUp);
    };
    let line = format!("{key} {tries} {}", now_ms + wait.as_millis() as i64);
    (with_line(text, key, Some(line)), if tries == 1 { FailedTry::First(wait) } else { FailedTry::Again(wait) })
}

/// An unreadable list says no, so nothing is sent twice.
fn edit_due(app: &tauri::AppHandle, key: &str, now_ms: i64) -> bool {
    match crate::secure_store::read_sealed(app, EDITS_FILE) {
        Ok(text) => match edit_state(&text.unwrap_or_default(), key) {
            EditState::New => true,
            EditState::Done => false,
            EditState::Waiting { next_ms, .. } => next_ms <= now_ms,
        },
        Err(_) => false,
    }
}

static NOTING: Mutex<()> = Mutex::new(());

/// Notes an edit as done with, once the library answered for it.
fn note_sent(app: &tauri::AppHandle, key: &str) {
    let _noting = NOTING.lock().unwrap_or_else(|p| p.into_inner());
    let Ok(text) = crate::secure_store::read_sealed(app, EDITS_FILE) else { return };
    if let Some(next) = with_edit(&text.unwrap_or_default(), key) {
        let _ = crate::secure_store::write_sealed(app, EDITS_FILE, &next);
    }
}

/// None when the list cannot be read or written; the edit is then not retried this session.
fn note_failed(app: &tauri::AppHandle, key: &str) -> Option<FailedTry> {
    let _noting = NOTING.lock().unwrap_or_else(|p| p.into_inner());
    let text = crate::secure_store::read_sealed(app, EDITS_FILE).ok()?;
    let (next, tried) = with_failed_try(&text.unwrap_or_default(), key, unix_ms(std::time::SystemTime::now()).unwrap_or(0));
    crate::secure_store::write_sealed(app, EDITS_FILE, &next).ok()?;
    Some(tried)
}

/// The user is told on the first failure and when it is given up; the file always stays.
fn edit_failed(app: &tauri::AppHandle, key: &str, rel: &str, photo: &str) {
    let wait = match note_failed(app, key) {
        Some(FailedTry::First(wait)) => {
            crate::notices::tell(app, Notice::EditNotTaken);
            wait
        }
        Some(FailedTry::Again(wait)) => wait,
        Some(FailedTry::GaveUp) => {
            crate::note(app, "[explorer] an edit failed every try, given up; the file stays");
            crate::notices::tell(app, Notice::EditGaveUp);
            return;
        }
        None => {
            crate::notices::tell(app, Notice::EditNotTaken);
            return;
        }
    };
    let (app, rel, photo) = (app.clone(), rel.to_string(), photo.to_string());
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        if crate::cloud_mount::explorer_edits_enabled() {
            start_replace(&app, rel, photo);
        }
    });
}

/// A copy a fill took up from an ordinary file is never this photo's edit, so its bytes never go up as one.
pub fn not_an_edit(app: &tauri::AppHandle, path: &Path, uid: &str) {
    if let Some(sha1) = crate::cloud_mount::sha1_of_file(path) {
        note_sent(app, &edit_key(uid, &sha1));
    }
}

/// By lowercased path, each with whether it was written to again meanwhile.
#[derive(Default)]
struct Editing {
    files: HashMap<String, bool>,
}

static EDITING: Mutex<Option<Editing>> = Mutex::new(None);

/// Rounds one file is taken up in, one after another, while it keeps being written to.
const EDIT_ROUNDS: usize = 5;

/// While true, the fill leaves the file's name to it.
pub fn edit_pending(rel: &str) -> bool {
    EDITING.lock().unwrap().as_ref().is_some_and(|e| e.files.contains_key(&rel.to_lowercase()))
}

/// The photo a copy carries, for the rules, which then say whether its place takes edits.
struct Carrying<'a>(&'a str);

impl Library for Carrying<'_> {
    fn photo_at(&self, _: &str) -> Option<String> {
        Some(self.0.to_string())
    }
    fn album_named(&self, _: &str) -> Option<String> {
        None
    }
}

/// Changed while the app was closed or the watcher missed it; sent up like an edit seen happening.
pub fn changed_here(app: &tauri::AppHandle, path: &Path, uid: &str) {
    if !crate::cloud_mount::explorer_edits_enabled() {
        return;
    }
    let Some(rel) = relative(&crate::cloud_mount::sync_root_path(), path) else { return };
    if let Action::Replace { rel, photo } = rules::action_for(&Change::Edited { rel }, &Carrying(uid)) {
        start_replace(app, rel, photo);
    }
}

/// One file at a time: a write meanwhile is taken up in its own round once the one before is done.
fn start_replace(app: &tauri::AppHandle, rel: String, photo: String) {
    if ignorable(&rel) {
        return;
    }
    let path = crate::cloud_mount::sync_root_path().join(&rel);
    // A copy's own identity is its photo; the folder's index speaks only for an ordinary file.
    let photo = crate::cloud_mount::photo_of_copy(&path).unwrap_or(photo);
    if !crate::cloud_mount::may_be_edited(&path, &photo) {
        return;
    }
    let key = rel.to_lowercase();
    {
        let mut editing = EDITING.lock().unwrap();
        let files = &mut editing.get_or_insert_with(Default::default).files;
        if let Some(again) = files.get_mut(&key) {
            *again = true;
            return;
        }
        files.insert(key.clone(), false);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut photo = photo;
        for round in 1..=EDIT_ROUNDS {
            photo = crate::cloud_mount::photo_of_copy(&path).unwrap_or(photo);
            let next = replace_with_edit(&app, &rel, &path, &photo);
            let mut editing = EDITING.lock().unwrap();
            let files = &mut editing.get_or_insert_with(Default::default).files;
            let again = next.is_some() || files.get(&key).copied().unwrap_or(false);
            if let Some(next) = next {
                photo = next;
            }
            if again && round < EDIT_ROUNDS {
                files.insert(key.clone(), false);
                continue;
            }
            files.remove(&key);
            break;
        }
    });
}

/// What became of an edit sent up, as `replaceFromFileStatus` answers it.
#[derive(Debug, PartialEq)]
enum EditOutcome {
    /// It took the photo's place as the photo `new`.
    Replaced(String),
    /// It went up as a new photo beside the original, which stays.
    Copied,
    /// The photo was being replaced from elsewhere: nothing went up, and it may be sent again.
    Busy,
    /// The library refused it: nothing went up.
    NotTaken,
    /// Nothing went up and it may not go up now (a hidden photo's copy could not be kept hidden): tried again later.
    Retry,
}

fn edit_outcome(answer: &serde_json::Value) -> EditOutcome {
    let result = answer.get("result");
    let field = |name: &str| result.and_then(|r| r.get(name)).and_then(|v| v.as_str()).unwrap_or_default();
    match field("status") {
        "replaced" if !field("uid").is_empty() => EditOutcome::Replaced(field("uid").to_string()),
        "kept" => EditOutcome::Copied,
        "refused" if field("reason") == "busy" => EditOutcome::Busy,
        "refused" if field("reason") == "hidden" => EditOutcome::Retry,
        _ => EditOutcome::NotTaken,
    }
}

/// Some(photo) when the file was written to again and is now that photo's edit, for the next round.
fn replace_with_edit(app: &tauri::AppHandle, rel: &str, path: &Path, photo: &str) -> Option<String> {
    if !settled_as(path, true) || !takes_file(path) || !crate::cloud_mount::may_be_edited(path, photo) {
        return None;
    }
    if !edit_of_record(app, path, photo) {
        crate::note(app, "[explorer] a changed copy with no record of being in sync since edits are taken stays the user's");
        return None;
    }
    let pinned = crate::cloud_mount::is_pinned(path) || take_pinned(rel);
    let keep_pin = |path: &Path| {
        if pinned && !crate::cloud_mount::is_pinned(path) && !crate::cloud_mount::pin_copy(path) {
            crate::note(app, "[explorer] could not mark an edited photo's copy to keep");
        }
    };
    let sha1 = match crate::cloud_mount::edited_copy(app, path, photo) {
        crate::cloud_mount::EditedCopy::Changed(sha1) => sha1,
        crate::cloud_mount::EditedCopy::SameAsCloud(sha1) => {
            let _fill = crate::cloud_mount::populate_lock();
            expect_own(rel);
            if crate::cloud_mount::adopt_edit(path, photo, photo, &sha1) == Some(true) {
                keep_pin(path);
                crate::note(app, "[explorer] a file saved over a photo holds the photo as it is, taken as its copy");
            }
            return None;
        }
        crate::cloud_mount::EditedCopy::NotChanged => return None,
    };
    // Never uploaded as a new photo at the next start, whatever becomes of it.
    note_seen(app, &[rel.to_string()]);
    let key = edit_key(photo, &sha1);
    if !edit_due(app, &key, unix_ms(std::time::SystemTime::now()).unwrap_or(0)) {
        return None;
    }
    crate::note(app, "[explorer] replace a photo with its edit");
    let Some(staged) = stage(path) else {
        crate::note(app, "[explorer] could not stage an edit to upload");
        edit_failed(app, &key, rel, photo);
        return None;
    };
    let whole = crate::cloud_mount::sha1_of_file(&staged).as_ref() == Some(&sha1);
    let outcome = if whole { Some(send_edit(app, photo, &staged)) } else { None };
    if let Some(folder) = staged.parent() {
        let _ = std::fs::remove_dir_all(folder);
    }
    let Some(outcome) = outcome else {
        crate::note(app, "[explorer] an edit changed while it was copied, taken up again");
        return Some(photo.to_string());
    };
    match outcome {
        Ok(EditOutcome::Replaced(new)) => {
            note_sent(app, &key);
            let adopted = {
                let _fill = crate::cloud_mount::populate_lock();
                expect_own(rel);
                let adopted = crate::cloud_mount::adopt_edit(path, photo, &new, &sha1);
                if adopted.is_some() {
                    keep_pin(path);
                }
                adopted
            };
            crate::cloud_mount::photo_replaced(app, photo, &new);
            crate::notices::tell(app, Notice::Replaced);
            request_refresh(app);
            match adopted {
                Some(true) => crate::note(app, "[explorer] a photo was replaced with its edit, the file is its copy"),
                Some(false) => {
                    crate::note(app, "[explorer] a photo was replaced with its edit, the file changed again since");
                    return Some(new);
                }
                None => crate::note(app, "[explorer] a photo was replaced with its edit, the file stays as it was"),
            }
        }
        Ok(EditOutcome::Copied) => {
            note_sent(app, &key);
            crate::note(app, "[explorer] an edit went up as a copy beside its photo");
            crate::notices::tell(app, Notice::EditCopied);
            request_refresh(app);
        }
        Ok(EditOutcome::NotTaken) => {
            note_sent(app, &key);
            crate::note(app, "[explorer] an edit was not taken, the photo is unchanged");
            crate::notices::tell(app, Notice::EditNotTaken);
        }
        Ok(EditOutcome::Busy) => crate::note(app, "[explorer] an edit waits: its photo is being replaced already"),
        Ok(EditOutcome::Retry) => {
            crate::note(app, "[explorer] an edit of a hidden photo could not stay hidden, tried again later");
            edit_failed(app, &key, rel, photo);
        }
        Err(e) => {
            crate::note(app, &format!("[explorer] an edit was not uploaded: {e}"));
            edit_failed(app, &key, rel, photo);
        }
    }
    None
}

/// Sends the staged edit up in the photo's place and waits for the answer.
fn send_edit(app: &tauri::AppHandle, photo: &str, staged: &Path) -> Result<EditOutcome, String> {
    let key = staged.to_string_lossy().into_owned();
    let prep = crate::upload_frame::prepare(app, std::slice::from_ref(&key));
    let mut params = serde_json::to_value(&prep).unwrap_or_else(|_| serde_json::json!({}));
    params["uid"] = serde_json::json!(photo);
    params["path"] = serde_json::json!(key);
    let started = crate::sidecar_rpc(app, "replaceFromFile", params)?;
    let job = started.get("job").and_then(|v| v.as_u64()).ok_or("no job came back")?;
    loop {
        std::thread::sleep(REPLACE_POLL);
        let answer = crate::sidecar_rpc(app, "replaceFromFileStatus", serde_json::json!({ "job": job }))?;
        if answer.get("done").and_then(|v| v.as_bool()) != Some(true) {
            continue;
        }
        // Its words may name the file: the log says only that it failed.
        if answer.get("error").is_some_and(|e| !e.is_null()) {
            return Err("the upload failed".into());
        }
        return Ok(edit_outcome(&answer));
    }
}

/// First line: unix ms since when edits are taken; then a uid a line of copies already changed by then. Sealed, removed at sign-out.
pub const EDITS_BASE_FILE: &str = "explorer-edits-base.enc";

/// The copies in sync at the last whole fill, `uid rel` a line: tells what a file saved over one while the app was closed was.
pub const COPIES_FILE: &str = "explorer-copies.enc";

/// Since when edits are taken, and the photos whose copies were changed before that.
#[derive(Debug, Default, PartialEq)]
struct Baseline {
    since_ms: i64,
    stale: std::collections::HashSet<String>,
}

fn parse_baseline(text: &str) -> Option<Baseline> {
    let mut lines = text.lines();
    let since_ms = lines.next()?.trim().parse().ok()?;
    Some(Baseline { since_ms, stale: lines.map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect() })
}

fn join_baseline(base: &Baseline) -> String {
    let mut stale: Vec<&String> = base.stale.iter().collect();
    stale.sort();
    std::iter::once(base.since_ms.to_string()).chain(stale.into_iter().cloned()).collect::<Vec<_>>().join("\n")
}

/// Only bytes written since edits are taken count, never for a copy changed before; without that record it is the user's own file.
fn edit_counts(base: Option<&Baseline>, uid: &str, written_ms: Option<i64>) -> bool {
    base.is_some_and(|b| !b.stale.contains(uid) && written_ms.is_some_and(|w| w > b.since_ms))
}

fn parse_copies(text: &str) -> HashMap<String, String> {
    text.lines()
        .filter_map(|l| l.split_once('\t'))
        .map(|(uid, rel)| (rel.to_lowercase(), uid.to_string()))
        .collect()
}

fn join_copies(copies: &HashMap<String, String>) -> String {
    let mut lines: Vec<String> = copies.iter().map(|(rel, uid)| format!("{uid}\t{rel}")).collect();
    lines.sort();
    lines.join("\n")
}

/// The photo whose in-sync copy held `rel` at the last whole fill, while the library still has it; None means a new file.
fn closed_edit_of(copies: &HashMap<String, String>, rel: &str, known: impl Fn(&str) -> bool) -> Option<String> {
    copies.get(&rel.to_lowercase()).filter(|uid| known(uid)).cloned()
}

/// The baseline (None before it is read), the copies the last session left, and what the running fill met.
#[derive(Default)]
struct EditRecords {
    base: Option<Option<Baseline>>,
    copies_before: Option<HashMap<String, String>>,
    copies_written: Option<String>,
    fill_copies: HashMap<String, String>,
    fill_changed: std::collections::HashSet<String>,
    fill_clean: std::collections::HashSet<String>,
}

static RECORDS: Mutex<Option<EditRecords>> = Mutex::new(None);

fn with_records<T>(app: &tauri::AppHandle, f: impl FnOnce(&mut EditRecords) -> T) -> T {
    let mut held = RECORDS.lock().unwrap_or_else(|p| p.into_inner());
    let records = held.get_or_insert_with(Default::default);
    if records.base.is_none() {
        let text = crate::secure_store::read_sealed(app, EDITS_BASE_FILE).ok().flatten();
        records.base = Some(text.as_deref().and_then(parse_baseline));
    }
    if records.copies_before.is_none() {
        let text = crate::secure_store::read_sealed(app, COPIES_FILE).ok().flatten().unwrap_or_default();
        records.copies_before = Some(parse_copies(&text));
        records.copies_written = Some(text);
    }
    f(records)
}

/// A fill starts: what it meets is noted afresh.
pub fn fill_begins(app: &tauri::AppHandle) {
    with_records(app, |r| {
        r.fill_copies.clear();
        r.fill_changed.clear();
        r.fill_clean.clear();
    });
}

/// `in_sync`: Some(true) in sync, Some(false) changed here, None cloud-only.
pub fn fill_met(app: &tauri::AppHandle, uid: &str, rel: &str, in_sync: Option<bool>) {
    with_records(app, |r| match in_sync {
        Some(true) => {
            r.fill_copies.insert(rel.to_lowercase(), uid.to_string());
            r.fill_clean.insert(uid.to_string());
        }
        Some(false) => {
            r.fill_changed.insert(uid.to_string());
        }
        None => {
            r.fill_clean.insert(uid.to_string());
        }
    });
}

/// Whether the ordinary file at `rel` holds the photo `uid` saved over while the app was closed.
pub fn saved_over_while_closed(app: &tauri::AppHandle, rel: &str, uid: &str) -> bool {
    crate::cloud_mount::explorer_edits_enabled()
        && with_records(app, |r| {
            r.copies_before.as_ref().and_then(|c| closed_edit_of(c, rel, |u| u == uid)).is_some()
        })
}

/// The first whole fill sets since when edits are taken; later ones forget copies found in sync again.
pub fn fill_done(app: &tauri::AppHandle) {
    let (base_text, copies_text, stale) = with_records(app, |r| {
        let mut base_text = None;
        let mut stale = None;
        let (clean, changed) = (std::mem::take(&mut r.fill_clean), std::mem::take(&mut r.fill_changed));
        match r.base.as_mut().and_then(Option::as_mut) {
            None => {
                let base = Baseline { since_ms: unix_ms(std::time::SystemTime::now()).unwrap_or(0), stale: changed };
                stale = Some(base.stale.len());
                base_text = Some(join_baseline(&base));
                r.base = Some(Some(base));
            }
            Some(base) => {
                let before = base.stale.len();
                base.stale.retain(|uid| !clean.contains(uid) || changed.contains(uid));
                if base.stale.len() != before {
                    base_text = Some(join_baseline(base));
                }
            }
        }
        let copies = join_copies(&std::mem::take(&mut r.fill_copies));
        let copies_text = (r.copies_written.as_deref() != Some(copies.as_str())).then(|| {
            r.copies_written = Some(copies.clone());
            copies
        });
        (base_text, copies_text, stale)
    });
    if let Some(text) = base_text {
        let _ = crate::secure_store::write_sealed(app, EDITS_BASE_FILE, &text);
    }
    if let Some(text) = copies_text {
        let _ = crate::secure_store::write_sealed(app, COPIES_FILE, &text);
    }
    if let Some(stale) = stale {
        crate::note(app, &format!("[explorer] edits are taken from now on; {stale} copies changed before stay the user's"));
    }
}

/// Only a photo the library still lists, and only with edits on.
fn closed_edit(app: &tauri::AppHandle, rel: &str) -> Option<String> {
    if !crate::cloud_mount::explorer_edits_enabled() {
        return None;
    }
    // Asked once: from here the replacement holds the name (`edit_pending`), or the photo shows beside the file.
    with_records(app, |r| {
        let copies = r.copies_before.as_mut()?;
        let photo = closed_edit_of(copies, rel, |uid| crate::cloud_mount::cloud_size_of(uid).is_some());
        copies.remove(&rel.to_lowercase());
        photo
    })
}

pub fn forget_edits() {
    *RECORDS.lock().unwrap_or_else(|p| p.into_inner()) = None;
}

fn unix_ms(time: std::time::SystemTime) -> Option<i64> {
    time.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

/// Whether the changed copy of `uid` at `path` is an edit made since edits are taken (`edit_counts`).
fn edit_of_record(app: &tauri::AppHandle, path: &Path, uid: &str) -> bool {
    let written = std::fs::metadata(path).ok().and_then(|m| m.modified().ok()).and_then(unix_ms);
    with_records(app, |r| edit_counts(r.base.as_ref().and_then(Option::as_ref), uid, written))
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
    let mut closed_edits = 0usize;
    for rel in new_since(&present, seen.as_ref()) {
        if let Some(photo) = closed_edit(app, &rel) {
            closed_edits += 1;
            if let Action::Replace { rel, photo } = rules::action_for(&Change::Edited { rel }, &Carrying(&photo)) {
                start_replace(app, rel, photo);
            }
            continue;
        }
        let change = Change::Added { rel, dir: false, placeholder: false };
        if let action @ Action::Upload { .. } = rules::action_for(&change, &index) {
            run(app, &action, "");
        }
    }
    if closed_edits > 0 {
        crate::note(app, &format!("[explorer] {closed_edits} photos were saved over while the app was closed"));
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

    #[test]
    fn an_edit_is_sent_once_and_the_oldest_are_forgotten_past_the_cap() {
        let first = with_edit("", "p~a 01").unwrap();
        assert_eq!(first, "p~a 01");
        assert_eq!(with_edit(&first, "p~a 01"), None);
        assert_eq!(with_edit(&first, "p~a 02").unwrap(), "p~a 01\np~a 02");
        let full: Vec<String> = (0..EDITS_KEPT).map(|i| format!("p~{i} 00")).collect();
        let next = with_edit(&full.join("\n"), "p~new 00").unwrap();
        assert_eq!(next.lines().count(), EDITS_KEPT);
        assert_eq!(next.lines().next(), Some("p~1 00"));
        assert_eq!(next.lines().last(), Some("p~new 00"));
    }

    #[test]
    fn a_copy_marked_to_keep_that_was_written_over_hands_its_mark_on_once() {
        note_pinned("Photos\\Pinned-Test.jpg");
        assert!(take_pinned("photos\\pinned-test.jpg"));
        assert!(!take_pinned("photos\\pinned-test.jpg"));
        assert!(!take_pinned("photos\\never-pinned.jpg"));
        assert!(PINNED_FOR >= Duration::from_secs(10 * 60));
    }

    #[test]
    fn a_failed_edit_is_tried_again_later_each_wait_longer() {
        let (text, first) = with_failed_try("", "p~a 01", 1_000);
        assert_eq!(first, FailedTry::First(EDIT_RETRY_WAITS[0]));
        assert_eq!(edit_state(&text, "p~a 01"), EditState::Waiting { tries: 1, next_ms: 61_000 });
        let (text, again) = with_failed_try(&text, "p~a 01", 61_000);
        assert_eq!(again, FailedTry::Again(EDIT_RETRY_WAITS[1]));
        assert_eq!(edit_state(&text, "p~a 01"), EditState::Waiting { tries: 2, next_ms: 361_000 });
        assert_eq!(text.lines().count(), 1);
    }

    #[test]
    fn a_failed_edit_is_given_up_after_its_last_try() {
        let mut text = String::new();
        for _ in 0..EDIT_RETRY_WAITS.len() {
            text = with_failed_try(&text, "p~a 01", 0).0;
        }
        let (text, last) = with_failed_try(&text, "p~a 01", 0);
        assert_eq!(last, FailedTry::GaveUp);
        assert_eq!(edit_state(&text, "p~a 01"), EditState::Done);
        assert_eq!(text, "p~a 01");
    }

    #[test]
    fn a_failed_edit_that_later_went_up_is_done_with() {
        let (text, _) = with_failed_try("p~b 02", "p~a 01", 0);
        let done = with_edit(&text, "p~a 01").unwrap();
        assert_eq!(done, "p~b 02\np~a 01");
        assert_eq!(edit_state("p~b 02", "p~a 01"), EditState::New);
    }

    #[test]
    fn an_edit_is_known_by_its_photo_and_its_bytes() {
        let mut sha1 = [0u8; 20];
        sha1[0] = 0xab;
        sha1[19] = 0x01;
        assert_eq!(edit_key("v~l", &sha1), "v~l ab00000000000000000000000000000000000001");
    }

    #[test]
    fn a_replacement_answer_reads_as_what_became_of_the_edit() {
        use serde_json::json;
        let done = |result: serde_json::Value| edit_outcome(&json!({ "done": true, "result": result }));
        assert_eq!(done(json!({ "status": "replaced", "uid": "v~new" })), EditOutcome::Replaced("v~new".into()));
        assert_eq!(done(json!({ "status": "kept", "uid": "v~copy", "reason": "album" })), EditOutcome::Copied);
        assert_eq!(done(json!({ "status": "refused", "reason": "live" })), EditOutcome::NotTaken);
        assert_eq!(done(json!({ "status": "refused", "reason": "busy" })), EditOutcome::Busy);
        assert_eq!(done(json!({ "status": "replaced" })), EditOutcome::NotTaken);
        assert_eq!(edit_outcome(&json!({ "done": true })), EditOutcome::NotTaken);
    }

    #[test]
    fn a_changed_copy_takes_the_photos_place_only_where_the_folder_takes_edits() {
        let at = |rel: &str| rules::action_for(&Change::Edited { rel: rel.into() }, &Carrying("v~a"));
        assert_eq!(at("Photos\\a.jpg"), Action::Replace { rel: "Photos\\a.jpg".into(), photo: "v~a".into() });
        assert_eq!(at("Albums\\Trip\\a.jpg"), Action::Replace { rel: "Albums\\Trip\\a.jpg".into(), photo: "v~a".into() });
        assert_eq!(at("Trash\\a.jpg"), Action::Nothing);
        assert_eq!(at("Shared\\Trip\\a.jpg"), Action::Nothing);
    }

    fn baseline(since_ms: i64, stale: &[&str]) -> Baseline {
        Baseline { since_ms, stale: stale.iter().map(|s| s.to_string()).collect() }
    }

    #[test]
    fn before_the_first_whole_fill_no_changed_copy_is_an_edit() {
        assert!(!edit_counts(None, "v~a", Some(2_000)));
    }

    #[test]
    fn a_copy_changed_before_edits_were_taken_is_never_an_edit() {
        let base = baseline(1_000, &["v~stale"]);
        assert!(!edit_counts(Some(&base), "v~stale", Some(2_000)));
    }

    #[test]
    fn only_bytes_written_after_edits_were_taken_are_an_edit() {
        let base = baseline(1_000, &[]);
        assert!(edit_counts(Some(&base), "v~a", Some(1_001)));
        assert!(!edit_counts(Some(&base), "v~a", Some(1_000)));
        assert!(!edit_counts(Some(&base), "v~a", Some(500)));
        assert!(!edit_counts(Some(&base), "v~a", None));
    }

    #[test]
    fn the_baseline_reads_back_as_written() {
        let base = baseline(1_234, &["v~b", "v~a"]);
        assert_eq!(join_baseline(&base), "1234\nv~a\nv~b");
        assert_eq!(parse_baseline(&join_baseline(&base)), Some(base));
        assert_eq!(parse_baseline("1234"), Some(baseline(1_234, &[])));
        assert_eq!(parse_baseline(""), None);
        assert_eq!(parse_baseline("not a time\nv~a"), None);
    }

    #[test]
    fn a_file_saved_over_while_closed_is_the_photo_whose_copy_held_its_path() {
        let copies = parse_copies("v~a\tPhotos\\IMG.jpg\nv~b\tAlbums\\Trip\\b.jpg");
        let listed = |uid: &str| uid == "v~a" || uid == "v~b";
        assert_eq!(closed_edit_of(&copies, "photos\\img.JPG", listed), Some("v~a".to_string()));
        assert_eq!(closed_edit_of(&copies, "Albums\\Trip\\b.jpg", listed), Some("v~b".to_string()));
    }

    #[test]
    fn a_new_file_at_a_path_no_copy_held_or_of_a_photo_gone_is_a_new_photo() {
        let copies = parse_copies("v~a\tPhotos\\IMG.jpg\nv~gone\tPhotos\\old.jpg");
        let listed = |uid: &str| uid == "v~a";
        assert_eq!(closed_edit_of(&copies, "Photos\\other.jpg", listed), None);
        assert_eq!(closed_edit_of(&copies, "Photos\\old.jpg", listed), None);
        assert_eq!(closed_edit_of(&parse_copies(""), "Photos\\IMG.jpg", listed), None);
    }

    #[test]
    fn the_copies_read_back_as_written() {
        let copies = parse_copies("v~b\tPhotos\\b.jpg\nv~a\tPhotos\\a.jpg\nnot a line");
        assert_eq!(copies.len(), 2);
        assert_eq!(join_copies(&copies), "v~a\tphotos\\a.jpg\nv~b\tphotos\\b.jpg");
    }
}
