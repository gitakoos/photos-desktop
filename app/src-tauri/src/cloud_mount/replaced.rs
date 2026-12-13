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

// A photo replaced by a copy (new uid, same name) keeps what this PC kept of it in the folder.

use std::collections::{HashMap, HashSet};
use std::sync::{Condvar, Mutex, OnceLock};

use super::{
    downloaded_copies_of, file_attributes, filled, identity, let_go_of_copy, load_seen, mark_hydrated, mount_index,
    placeholder_state, populate_lock, rescan_hydrated, save_seen, show_in_explorer_enabled, sync_root_available,
    sync_root_path, timeline_rel, try_populate, BusyGuard,
};

const FILE: &str = "mount_replaced.txt";
const RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
const FILE_ATTRIBUTE_PINNED: u32 = 0x0008_0000;
/// Seconds a copy's placeholder is waited for.
const MAX_AGE: u64 = 14 * 24 * 60 * 60;
/// Quiet after the last replacement of a run before the folder is filled.
const QUIET: std::time::Duration = std::time::Duration::from_secs(5);

/// A folder where a replaced photo was kept, waiting for its copy's placeholder.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub(super) struct Carried {
    pub uid: String,
    /// Lowercased, under the root (`photos`, `albums\trip`).
    pub folder: String,
    pub pinned: bool,
    /// Unix seconds.
    pub at: u64,
}

/// What a copy of the original carries over.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Carry {
    pub pinned: bool,
    /// It holds the original's bytes, which have to leave the name for the copy.
    pub let_go: bool,
}

pub(super) fn folder_of(rel: &str) -> String {
    rel.rsplit_once('\\').map(|(folder, _)| folder.to_lowercase()).unwrap_or_default()
}

pub(super) fn parse(text: &str) -> Vec<Carried> {
    serde_json::from_str(text).unwrap_or_default()
}

pub(super) fn join(list: &[Carried]) -> String {
    serde_json::to_string(list).unwrap_or_else(|_| "[]".into())
}

/// A copy changed on this PC (out of sync) stays as the user's own and carries nothing.
pub(super) fn carry_of(attrs: u32, same_photo: bool, in_sync: bool) -> Option<Carry> {
    let pinned = attrs & FILE_ATTRIBUTE_PINNED != 0;
    if !same_photo {
        return None;
    }
    if attrs & RECALL_ON_DATA_ACCESS != 0 {
        return pinned.then_some(Carry { pinned, let_go: false });
    }
    in_sync.then_some(Carry { pinned, let_go: true })
}

pub(super) fn awaits_in(rel: &str) -> bool {
    folder_of(rel) != "trash"
}

pub(super) fn add(list: &mut Vec<Carried>, entry: Carried) {
    list.retain(|c| !(c.uid == entry.uid && c.folder == entry.folder));
    list.push(entry);
}

/// A copy still awaited was replaced in turn: its own copy is awaited instead.
pub(super) fn rekey(list: &mut [Carried], old: &str, new: &str, now: u64) -> bool {
    let mut moved = false;
    for c in list.iter_mut().filter(|c| c.uid == old) {
        c.uid = new.to_string();
        c.at = now;
        moved = true;
    }
    moved
}

/// One fill's work: (path under the root, record) to mark or to download, and what still waits.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Due {
    pub pin: Vec<(String, Carried)>,
    pub fetch: Vec<(String, String)>,
    /// A copy to download stays here until its download went through.
    pub rest: Vec<Carried>,
}

pub(super) fn due(list: Vec<Carried>, rels_of: impl Fn(&str) -> Vec<String>, now: u64) -> Due {
    let mut out = Due::default();
    for c in list {
        if now.saturating_sub(c.at) > MAX_AGE {
            continue;
        }
        let Some(rel) = rels_of(&c.uid).into_iter().find(|rel| folder_of(rel) == c.folder) else {
            out.rest.push(c);
            continue;
        };
        if c.pinned {
            out.pin.push((rel, c));
        } else {
            out.fetch.push((rel, c.uid.clone()));
            out.rest.push(c);
        }
    }
    out
}

pub(super) fn settled(list: &mut Vec<Carried>, uid: &str, rel: &str) -> bool {
    let folder = folder_of(rel);
    let before = list.len();
    list.retain(|c| !(c.uid == uid && c.folder == folder));
    list.len() != before
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Held for each read and write of the waiting list.
static LIST: Mutex<()> = Mutex::new(());

fn read_list(app: &tauri::AppHandle) -> Vec<Carried> {
    crate::secure_store::read_sealed(app, FILE).ok().flatten().map(|t| parse(&t)).unwrap_or_default()
}

fn write_list(app: &tauri::AppHandle, list: &[Carried]) {
    let _ = crate::secure_store::write_sealed(app, FILE, &join(list));
}

/// Replacements as (original, copy), waiting for the worker.
type Queue = (Mutex<Vec<(String, String)>>, Condvar);

fn queue() -> &'static Queue {
    static Q: OnceLock<Queue> = OnceLock::new();
    Q.get_or_init(Default::default)
}

/// Copies being downloaded, so a fill meanwhile does not start them again.
fn fetching() -> &'static Mutex<HashSet<String>> {
    static F: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    F.get_or_init(Default::default)
}

/// Both the sidecar and the folder's own edit report a replacement made from the folder.
const TOLD_FOR: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Whether the replacement of `old` by `new` is told for the first time within TOLD_FOR, noting it.
fn first_told(
    told: &mut HashMap<(String, String), std::time::Instant>,
    old: &str,
    new: &str,
    now: std::time::Instant,
) -> bool {
    told.retain(|_, at| now.duration_since(*at) < TOLD_FOR);
    told.insert((old.to_string(), new.to_string()), now).is_none()
}

/// Runs on the thread that reads the sidecar, which a fill waits on: the work goes to the worker.
/// Each replacement once, however many tell of it.
pub(crate) fn photo_replaced(app: &tauri::AppHandle, old: &str, new: &str) {
    if old.is_empty() || new.is_empty() || old == new || !show_in_explorer_enabled() {
        return;
    }
    static TOLD: OnceLock<Mutex<HashMap<(String, String), std::time::Instant>>> = OnceLock::new();
    if !first_told(&mut TOLD.get_or_init(Default::default).lock().unwrap(), old, new, std::time::Instant::now()) {
        return;
    }
    let (pairs, wake) = queue();
    pairs.lock().unwrap().push((old.to_string(), new.to_string()));
    wake.notify_one();
    start_worker(app);
}

pub(super) fn forget() {
    queue().0.lock().unwrap().clear();
    fetching().lock().unwrap().clear();
}

fn start_worker(app: &tauri::AppHandle) {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        let app = app.clone();
        std::thread::spawn(move || loop {
            let (pairs, wake) = queue();
            let mut batch = std::mem::take(&mut *wake.wait_while(pairs.lock().unwrap(), |p| p.is_empty()).unwrap());
            let mut waiting = 0usize;
            loop {
                waiting += carry_over(&app, &batch);
                let (mut more, _) = wake.wait_timeout_while(pairs.lock().unwrap(), QUIET, |p| p.is_empty()).unwrap();
                if more.is_empty() {
                    break;
                }
                batch = std::mem::take(&mut *more);
            }
            if waiting > 0 {
                fill(&app);
            }
        });
    });
}

fn fill(app: &tauri::AppHandle) {
    let _busy = BusyGuard::new(app);
    match try_populate(app) {
        Ok(()) => filled(),
        Err(e) => crate::note(app, &format!("[keep] fill after a replacement failed: {e}")),
    }
}

/// Frees the names the originals' kept copies hold and records them for the copies. Returns how
/// many copies now wait.
fn carry_over(app: &tauri::AppHandle, pairs: &[(String, String)]) -> usize {
    if crate::cloud_mount::detaching() || !show_in_explorer_enabled() || !sync_root_available() {
        return 0;
    }
    let base = sync_root_path();
    let mut released: Vec<String> = Vec::new();
    let mut waiting = 0usize;
    {
        let _fill = populate_lock();
        let _list = LIST.lock().unwrap();
        let mut list = read_list(app);
        let unlisted: Vec<String> =
            pairs.iter().map(|(old, _)| old.clone()).filter(|old| timeline_rel(old).is_none()).collect();
        let mut found: HashMap<String, Vec<String>> = HashMap::new();
        if !unlisted.is_empty() {
            for (uid, _, rel) in downloaded_copies_of(&unlisted) {
                found.entry(uid).or_default().push(rel);
            }
        }
        for (old, new) in pairs {
            rekey(&mut list, old, new, now());
            let mut rels = mount_index().lock().unwrap().get(old).cloned().unwrap_or_default();
            rels.extend(found.remove(old).unwrap_or_default());
            let mut looked: HashSet<String> = HashSet::new();
            for rel in rels {
                if !awaits_in(&rel) || !looked.insert(rel.to_lowercase()) {
                    continue;
                }
                let path = base.join(&rel);
                let Some(attrs) = file_attributes(&path) else { continue };
                let (in_sync, same_photo) = placeholder_state(&path, old);
                let Some(carry) = carry_of(attrs, same_photo, in_sync) else { continue };
                if carry.let_go {
                    if !let_go_of_copy(&path, &rel) {
                        continue;
                    }
                    if !released.contains(old) {
                        released.push(old.clone());
                    }
                }
                add(&mut list, Carried { uid: new.clone(), folder: folder_of(&rel), pinned: carry.pinned, at: now() });
                waiting += 1;
            }
            crate::keep_all::carry_over(app, old, new);
        }
        write_list(app, &list);
        note_seen(app, pairs);
    }
    for old in &released {
        mark_hydrated(old, false);
    }
    crate::note(app, &format!("[keep] {} photos replaced by a copy: {waiting} kept copies wait for theirs", pairs.len()));
    waiting
}

/// A copy is no arrival, so "New photos only" does not download it.
fn note_seen(app: &tauri::AppHandle, pairs: &[(String, String)]) {
    let Some(mut seen) = load_seen(app) else { return };
    let before = seen.len();
    seen.extend(pairs.iter().map(|(_, new)| new.clone()));
    if seen.len() != before {
        let uids: Vec<String> = seen.into_iter().collect();
        save_seen(app, &uids);
    }
}

/// Called by the fill once its index is in place, before it wakes the pin worker, which
/// downloads the copies marked here.
pub(super) fn apply(app: &tauri::AppHandle) {
    let fetch = {
        let _list = LIST.lock().unwrap();
        let list = read_list(app);
        if list.is_empty() {
            return;
        }
        let before = list.clone();
        let mut due = due(list, |uid| mount_index().lock().unwrap().get(uid).cloned().unwrap_or_default(), now());
        let base = sync_root_path();
        for (rel, c) in std::mem::take(&mut due.pin) {
            let path = base.join(&rel);
            if identity::read(&path).is_some_and(|info| info.is(&c.uid)) && set_pin_mark(&path) {
                crate::note(app, "[keep] a replaced photo's copy is marked to keep");
            } else {
                crate::note(app, "[keep] could not mark a replaced photo's copy to keep, tried again at the next fill");
                due.rest.push(c);
            }
        }
        if due.rest != before {
            write_list(app, &due.rest);
        }
        let mut busy = fetching().lock().unwrap();
        due.fetch.into_iter().filter(|(rel, _)| busy.insert(rel.to_lowercase())).collect::<Vec<_>>()
    };
    if fetch.is_empty() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // The calling fill holds the lock: downloads start once it is done.
        drop(populate_lock());
        let base = sync_root_path();
        let mut got = 0usize;
        for (rel, uid) in &fetch {
            if download_copy(&base.join(rel), uid) {
                mark_hydrated(uid, true);
                let _list = LIST.lock().unwrap();
                let mut list = read_list(&app);
                if settled(&mut list, uid, rel) {
                    write_list(&app, &list);
                }
                got += 1;
            }
            fetching().lock().unwrap().remove(&rel.to_lowercase());
        }
        crate::note(&app, &format!("[keep] downloaded {got} of {} replaced photos' copies", fetch.len()));
        rescan_hydrated();
    });
}

/// Only this photo's own placeholder is downloaded; one already local counts as done.
fn download_copy(path: &std::path::Path, uid: &str) -> bool {
    use cloud_filter::placeholder::OpenOptions;
    if !identity::read(path).is_some_and(|info| info.is(uid)) {
        return false;
    }
    let Some(attrs) = file_attributes(path) else { return false };
    if attrs & RECALL_ON_DATA_ACCESS == 0 {
        return true;
    }
    let Ok(mut ph) = OpenOptions::new().write_access().open(path) else { return false };
    ph.hydrate(..).is_ok()
}

/// "Always keep on this device", set through a no-recall handle so the mark itself downloads nothing.
pub(super) fn set_pin_mark(path: &std::path::Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::CloudFilters::{CfSetPinState, CF_PIN_STATE_PINNED, CF_SET_PIN_FLAG_NONE};
    const FILE_FLAG_OPEN_NO_RECALL: u32 = 0x0010_0000;
    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_NO_RECALL)
        .open(path)
        .is_ok_and(|file| {
            unsafe { CfSetPinState(HANDLE(file.as_raw_handle() as _), CF_PIN_STATE_PINNED, CF_SET_PIN_FLAG_NONE, None) }
                .is_ok()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARCHIVE: u32 = 0x20;

    fn carried(uid: &str, folder: &str, pinned: bool, at: u64) -> Carried {
        Carried { uid: uid.into(), folder: folder.into(), pinned, at }
    }

    #[test]
    fn a_replacement_told_twice_is_acted_on_once() {
        let mut told = HashMap::new();
        let now = std::time::Instant::now();
        assert!(first_told(&mut told, "v~a", "v~b", now));
        assert!(!first_told(&mut told, "v~a", "v~b", now + std::time::Duration::from_secs(1)));
        assert!(first_told(&mut told, "v~b", "v~c", now));
    }

    #[test]
    fn a_replacement_told_again_long_after_is_acted_on_again() {
        let mut told = HashMap::new();
        let now = std::time::Instant::now();
        assert!(first_told(&mut told, "v~a", "v~b", now));
        assert!(first_told(&mut told, "v~a", "v~b", now + TOLD_FOR));
    }

    #[test]
    fn the_folder_of_a_copy_is_read_without_its_case() {
        assert_eq!(folder_of("Photos\\IMG_1.jpg"), "photos");
        assert_eq!(folder_of("Albums\\Trip Home\\IMG_1.jpg"), "albums\\trip home");
        assert_eq!(folder_of("IMG_1.jpg"), "");
    }

    #[test]
    fn a_marked_downloaded_copy_is_let_go_of_and_carries_its_mark() {
        assert_eq!(carry_of(ARCHIVE | FILE_ATTRIBUTE_PINNED, true, true), Some(Carry { pinned: true, let_go: true }));
    }

    #[test]
    fn an_unmarked_downloaded_copy_is_let_go_of_and_downloaded_again() {
        assert_eq!(carry_of(ARCHIVE, true, true), Some(Carry { pinned: false, let_go: true }));
    }

    #[test]
    fn a_marked_copy_not_downloaded_yet_carries_its_mark_and_stays() {
        assert_eq!(
            carry_of(RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_PINNED, true, true),
            Some(Carry { pinned: true, let_go: false })
        );
    }

    #[test]
    fn an_unmarked_cloud_only_copy_has_nothing_to_carry() {
        assert_eq!(carry_of(RECALL_ON_DATA_ACCESS, true, true), None);
    }

    #[test]
    fn a_copy_changed_on_this_pc_stays_as_the_users_own() {
        assert_eq!(carry_of(FILE_ATTRIBUTE_PINNED, true, false), None);
    }

    #[test]
    fn a_file_of_another_photo_at_the_name_is_not_carried() {
        assert_eq!(carry_of(FILE_ATTRIBUTE_PINNED, false, true), None);
        assert_eq!(carry_of(RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_PINNED, false, true), None);
    }

    #[test]
    fn a_copy_in_the_trash_has_no_copy_to_wait_for() {
        assert!(!awaits_in("Trash\\IMG_1.jpg"));
        assert!(awaits_in("Photos\\IMG_1.jpg"));
        assert!(awaits_in("Photos\\Favorites\\IMG_1.jpg"));
        assert!(awaits_in("Albums\\Trash\\IMG_1.jpg"));
    }

    #[test]
    fn the_list_reads_back_as_it_was_written() {
        let list = vec![carried("v~new", "photos", true, 100), carried("v~new", "albums\\trip", false, 100)];
        assert_eq!(parse(&join(&list)), list);
    }

    #[test]
    fn an_unreadable_list_reads_as_nothing_waiting() {
        assert_eq!(parse("not json"), Vec::<Carried>::new());
        assert_eq!(parse(""), Vec::<Carried>::new());
    }

    #[test]
    fn a_second_record_for_the_same_folder_takes_the_place_of_the_first() {
        let mut list = vec![carried("v~new", "photos", false, 100)];
        add(&mut list, carried("v~new", "photos", true, 200));
        assert_eq!(list, vec![carried("v~new", "photos", true, 200)]);
    }

    #[test]
    fn a_copy_replaced_again_before_it_showed_is_awaited_as_its_own_copy() {
        let mut list = vec![carried("v~a", "photos", true, 100), carried("v~b", "photos", false, 100)];
        assert!(rekey(&mut list, "v~a", "v~a2", 500));
        assert_eq!(list, vec![carried("v~a2", "photos", true, 500), carried("v~b", "photos", false, 100)]);
    }

    #[test]
    fn rekeying_a_photo_nothing_waits_for_changes_nothing() {
        let mut list = vec![carried("v~b", "photos", false, 100)];
        assert!(!rekey(&mut list, "v~a", "v~a2", 500));
        assert_eq!(list, vec![carried("v~b", "photos", false, 100)]);
    }

    #[test]
    fn a_marked_copy_that_showed_is_marked_and_leaves_the_list() {
        let list = vec![carried("v~new", "photos", true, 100)];
        let due = due(list, |_| vec!["Photos\\IMG_1.jpg".into()], 200);
        assert_eq!(due.pin, vec![("Photos\\IMG_1.jpg".to_string(), carried("v~new", "photos", true, 100))]);
        assert_eq!(due.fetch, Vec::<(String, String)>::new());
        assert_eq!(due.rest, Vec::<Carried>::new());
    }

    #[test]
    fn an_unmarked_copy_that_showed_is_downloaded_and_stays_until_it_is() {
        let list = vec![carried("v~new", "photos", false, 100)];
        let due = due(list, |_| vec!["Photos\\IMG_1.jpg".into()], 200);
        assert_eq!(due.fetch, vec![("Photos\\IMG_1.jpg".to_string(), "v~new".to_string())]);
        assert_eq!(due.rest, vec![carried("v~new", "photos", false, 100)]);
    }

    #[test]
    fn a_copy_under_a_new_name_in_the_same_folder_is_found() {
        let list = vec![carried("v~new", "photos", true, 100)];
        let due = due(list, |_| vec!["Photos\\IMG_1 (2).jpg".into()], 200);
        assert_eq!(due.pin, vec![("Photos\\IMG_1 (2).jpg".to_string(), carried("v~new", "photos", true, 100))]);
    }

    #[test]
    fn only_the_copy_in_the_folder_the_original_was_kept_in_is_taken() {
        let list = vec![carried("v~new", "albums\\trip", true, 100)];
        let due = due(list, |_| vec!["Photos\\IMG_1.jpg".into(), "Albums\\Trip\\IMG_1.jpg".into()], 200);
        assert_eq!(due.pin, vec![("Albums\\Trip\\IMG_1.jpg".to_string(), carried("v~new", "albums\\trip", true, 100))]);
    }

    #[test]
    fn a_copy_not_in_the_folder_yet_keeps_waiting() {
        let list = vec![carried("v~new", "photos", true, 100)];
        let due = due(list, |_| Vec::new(), 200);
        assert_eq!(due.pin, Vec::<(String, Carried)>::new());
        assert_eq!(due.rest, vec![carried("v~new", "photos", true, 100)]);
    }

    #[test]
    fn a_copy_that_never_showed_is_dropped_after_two_weeks() {
        let list = vec![carried("v~new", "photos", true, 100)];
        let due = due(list, |_| Vec::new(), 100 + MAX_AGE + 1);
        assert_eq!(due, Due::default());
    }

    #[test]
    fn a_copy_still_inside_two_weeks_keeps_waiting() {
        let list = vec![carried("v~new", "photos", true, 100)];
        let due = due(list, |_| Vec::new(), 100 + MAX_AGE);
        assert_eq!(due.rest, vec![carried("v~new", "photos", true, 100)]);
    }

    #[test]
    fn a_downloaded_copy_leaves_the_list_and_only_that_one() {
        let mut list = vec![carried("v~new", "photos", false, 100), carried("v~new", "albums\\trip", false, 100)];
        assert!(settled(&mut list, "v~new", "Photos\\IMG_1.jpg"));
        assert_eq!(list, vec![carried("v~new", "albums\\trip", false, 100)]);
        assert!(!settled(&mut list, "v~other", "Albums\\Trip\\IMG_1.jpg"));
    }
}
