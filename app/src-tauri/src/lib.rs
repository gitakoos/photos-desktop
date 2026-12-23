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

// Tauri host: owns the encrypted app store, spawns the Node sidecar (which runs
// the official Proton Drive SDK), and relays newline-delimited JSON-RPC to it,
// one request at a time.

// Public for the same reason as the two below: the installer compiles this file too,
// so that uninstalling takes the Run entry with it.
pub mod autostart;
mod cloud_mount;
mod device_pick;
mod explorer_rules;
mod file_types;
#[cfg(windows)]
mod explorer_sync;
mod keep_all;
// Public because the installer compiles this same file (see its header), and a
// module the app itself never reads would otherwise read as dead code.
pub mod data_format;
// Public for the same reason: the installer compiles this one too, and the identity
// constants in it are the installer's to read, not the app's.
pub mod file_assoc;
// Public for the same reason: the installer holds its own executable with it.
#[cfg(windows)]
pub mod file_hold;
#[cfg(target_os = "linux")]
mod files_drive;
mod hello;
mod notices;
mod local_file;
mod local_folder;
mod photo_edit;
mod raw_still;
mod video_play;
mod video_tracks;
mod resource_log;
mod secure_store;
#[cfg(windows)]
mod sync_location;
#[cfg(test)]
mod test_path;
mod update_sig;
mod upload_frame;
mod video_compress;
mod video_edit;
mod window_place;

use std::collections::BinaryHeap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// The response router, shared with the reader thread. Each in-flight request registers
/// a one-shot sender under its id; the reader delivers each response line to the matching
/// sender and drops the entry. A response whose waiter is gone — timed out, or on a
/// sidecar since replaced — finds no entry and is discarded. This is what lets more than
/// one request be in flight: the reader matches each answer to its asker by id rather than
/// assuming the next line answers the one call that could have been outstanding.
type Router =
    std::sync::Arc<std::sync::Mutex<std::collections::HashMap<u64, std::sync::mpsc::SyncSender<serde_json::Value>>>>;

struct Sidecar {
    child: Child,
    /// Held (through the sidecar mutex) only for the brief write of one request line; the
    /// wait for a response takes no lock, so requests on the two lanes overlap.
    stdin: ChildStdin,
    next_id: u64,
    /// Where the reader thread `spawn_sidecar` starts delivers each response, keyed by id.
    /// Reading through a channel rather than straight off the pipe is also what makes a
    /// deadline possible: a blocking `read_line` cannot be given one.
    router: Router,
    /// Which spawn this is. A response wait that fails re-locks and drops the sidecar only
    /// when this still matches, so a slow failure never kills a fresh sidecar a concurrent
    /// caller has already put in its place.
    generation: u64,
}

/// Dropping a sidecar means it is finished with, so the process goes too. Nothing
/// else ends it: `Child`'s own drop leaves it running, and for the case this exists
/// for, a sidecar that stopped answering, that would strand a wedged process holding
/// the unlocked session for as long as the app runs.
impl Drop for Sidecar {
    fn drop(&mut self) {
        // Deliberately not waited on: a wedged process must not be able to block
        // whoever is dropping it.
        let _ = self.child.kill();
    }
}

// ---- The sidecar admission gate ----
//
// Every sidecar RPC is serialized through a single channel: exactly one request may
// be in flight, because `do_io` writes one line and reads until the first JSON line
// without matching on a request id, so a second concurrent request would read the
// first's response. That invariant is absolute and this gate never relaxes it.
//
// What the gate adds is ORDER. When the channel is busy and several callers are
// waiting, `std::sync::Mutex` on Windows (an unfair SRWLOCK) would hand the channel
// to an arbitrary waiter next, so an interactive click could sit behind a queued
// background thumbnail batch. The gate instead admits the highest-priority waiter,
// and the oldest within that priority, so a click never waits on a warm.

/// How urgently one RPC should be admitted to the single sidecar channel. The derived
/// `Ord` follows declaration order, so `Interactive` is the greatest and wins the
/// waiter max-heap.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Priority {
    /// Whole-library name/size enumeration for the Explorer mount and the search
    /// index. Below `Background` on purpose, so thumbnail warming always beats it: on
    /// a cold first run every new photo still costs one node decrypt, and putting that
    /// sweep here lets the grid fill from cached thumbnails while the mount enumerates
    /// behind it. Later runs read the enumeration from cache and finish in a blink.
    Enumerate,
    /// Whole-library warming and mount bookkeeping: yields to everything above it.
    Background,
    /// The default for any request not named in `priority_for` (user-driven
    /// mutations, and any newly added method), so nothing is ever accidentally
    /// starved at the bottom.
    UserAction,
    /// The user is blocked on this exact result: opening a photo/video or its
    /// details, Explorer opening a placeholder, and session lifecycle.
    Interactive,
}

/// The method -> priority map. Every sidecar method is named in `classified`, which a
/// test holds to the sidecar's own list, so a new method's lane is decided when it is
/// added rather than left to a default; one not named there still falls to `UserAction`
/// (never `Background`), so it is never buried under the warmer.
fn priority_for(method: &str) -> Priority {
    classified(method).unwrap_or(Priority::UserAction)
}

/// The lane and rank of every method the sidecar answers, or `None` for a name it does not.
fn classified(method: &str) -> Option<Priority> {
    Some(match method {
        // The user is waiting on the answer.
        "getPreview" | "getVideo" | "getMotionClip" | "localMotionClip" | "getNodeDetails" | "cachedNames" | "hydrateFile"
        | "startHydrate" | "videoNotStreamable"
        // A video's sound and subtitle tracks and its length for its player, and the subtitles it reads while it plays.
        | "videoTracks" | "videoLength" | "videoSubtitleStart" | "videoSubtitleRead" | "videoSubtitleStop"
        // Session lifecycle: must never sit behind a warm.
        | "__init" | "ping" | "lock" | "unlock" | "signOut" | "unlockDevice"
        | "localLockState" | "localLockCheck" | "localLockSet" | "localLockClear"
        | "startBrowserLogin" | "browserLoginStatus" | "cancelBrowserLogin"
        | "protectSession" | "signInChoice" | "keepSignIn" | "retryResume" | "cachedAlbumPhotoUids" | "semanticModelStatus"
        // A quit waiting for the shared backup's last change to reach Drive, asked in steps of a second.
        | "sharedBackupFlush"
        // A sign-out waiting for what it would delete to reach Drive, asked in the same steps.
        | "signOutSave"
        | "semanticSearch" | "faceModelStatus" | "faceModelDownload" | "detectFaces"
        // The quoted phrases of a search looked up in the words kept for each photo, in memory.
        | "searchPhotoText"
        // A local TIFF the OS cannot decode, drawn for the viewer that is waiting on it.
        | "__localTiffJpeg"
        // A My files folder opened, a name searched for (answered within a second or so with
        // what it has), what a Copy or Move to Photos would take, a file's preview or video opened,
        // and one level of folders the Move or Copy picker opens.
        | "myFilesBrowse" | "myFilesKept" | "myFilesSearch" | "myFilesPlan" | "myFilesPreview" | "myFilesVideo"
        | "myFilesFolderTree" => Priority::Interactive,

        // A file of My files read whole for the viewer (a text, a PDF, a Word file, up to 16 MiB),
        // a zip's directory read for its listing, a text saved back as its next revision, and
        // where Proton Docs opens a file of its own.
        // A tier below the previews, as `getOriginal`: what the window draws is never queued behind them.
        "myFilesContent" | "myFilesZip" | "myFilesSaveText" | "myFilesSaveEditedPhoto" | "myFilesSaveEditedPhotoCopy" | "myFilesWebUrl" => Priority::UserAction,

        // The revision a file is at now, asked after kept bytes were shown, and a picture the
        // window drew of a file (a PDF's first page) handed over to be kept.
        "myFilesRevision" => Priority::UserAction,

        // The versions Drive keeps of a file of My files: the list, one read for the viewer
        // (polled as `myFilesContent`), a restore, and a copy or download of one, polled too.
        "myFilesVersions" | "myFilesVersionContent" | "myFilesRestoreVersion" | "myFilesCopyVersion" | "myFilesDownloadVersion" => {
            Priority::UserAction
        }

        // A file of a zip in My files unpacked for the viewer, that read let go of, and one or every file saved out; polled.
        "myFilesZipEntry" | "myFilesZipCancel" | "myFilesZipSave" => Priority::UserAction,

        // A photo, video or sound of a zip let in to play from the thumbnail server, and let go of.
        "myFilesZipMedia" | "myFilesZipMediaDone" => Priority::UserAction,

        // What Drive proves about one item for the details panels, and those facts saved as JSON
        // into a folder the user picked.
        "myFilesDetails" | "myFilesDetailsSave" | "photoDetailsSave" => Priority::UserAction,

        // The edits made with no network waiting to upload: listed, given up, tried again; and files
        // kept offline copied out of this computer's copies, polled as a download of a version.
        "myFilesPendingList" | "myFilesPendingDiscard" | "myFilesPendingRetry" | "myFilesOfflineExport" => Priority::UserAction,

        // The viewer's full-resolution upgrade. Deliberately a tier BELOW the preview,
        // even though the user is looking at that photo: the transfer itself runs inside
        // the sidecar and never touches this channel, so these two calls only start it
        // and read its progress, and both return in microseconds. Keeping them here means
        // the preview of a photo the user just stepped to is always admitted first — the
        // preview is what makes the viewer feel instant, the upgrade is the luxury on top.
        // Interactive bursts are finite, so neither call can be starved for long.
        //
        // `readOriginalBytes` is the one call in this group that carries real weight: it
        // hands a whole photo over the channel. It sits in the same tier for the same
        // reason, and it must never be raised — a preview the user is waiting on would
        // then queue behind a multi-megabyte transfer. The sidecar caps what may take
        // this route so the hold stays under the gate's perceptual budget; anything
        // larger is staged as a file and never appears here at all.
        // A photo of My files opened in full takes the same slot and tier.
        "getOriginal" | "myFilesOriginal" | "releaseOriginal" | "originalDecoded" | "readOriginalBytes" => Priority::UserAction,

        // Whole-library name/size enumeration: the slowest sweeps, and the only ones
        // that decrypt a node per photo on a cold run. Below warming so a cold first
        // run fills the grid from thumbnails while these enumerate the mount behind it.
        "listForMount" | "getMetadata" | "getLocations" => Priority::Enumerate,

        // Warming and mount bookkeeping: whole-library sweeps that must yield.
        "warmThumbnails" | "listAlbumsForMount" | "listExtrasForMount"
        | "getAlbumPhotoUids" | "heapStats"
        | "whoami" | "getAccountInfo" | "listInvitations"
        | "checkUpdate" | "downloadUpdate" | "getDriveCollections" | "sharedBackupLoad"
        // The My files picker looking ahead through sub-folders for photos: a sweep, so it
        // never holds up what the window is drawing.
        | "myFilesCheck"
        // The hidden albums' photos read again: a walk over each album.
        | "hiddenRefresh"
        // Keeping every photo on this PC: a whole-library download that yields to the window,
        // and the lookups that decide what it keeps.
        | "hydrateFileBg" | "mountFates" | "keepReady" | "mountHidden"
        // The digests the folder checks downloaded copies against, a batch at a time.
        | "mountDigests"
        // Which photos took the place of trashed ones the folder kept copies of.
        | "mountReplacements"
        // What a file saved over a photo, staged by a replacement that did not finish, does next.
        | "stagedReplaceNext"
        // The photo an earlier drive drop went up as, for a save over it that waited on it.
        | "stagedDropPhoto"
        // The trash read ahead for a view not yet open. It lists and decrypts every
        // trashed photo, which on a large trash takes seconds and on the foreground lane
        // held up every call the window made behind it. Opening Trash reads it as
        // `listTrashed`, in the foreground, and the sidecar shares the one read.
        | "listTrashedAhead" => Priority::Background,

        // What a page on screen is drawing: its thumbnails and its lists. These fall
        // through to `UserAction` below, named here so no one moves them back under the
        // warmer, behind which a page stayed empty for as long as a cold batch took.
        "getThumbnails" | "getAlbums" | "getAlbumPhotos" | "getShared" => Priority::UserAction,

        // The share dialog reading who has access: it shows a skeleton until this answers.
        "getSharingInfo" => Priority::UserAction,

        // What the window asks for a screenful at a time, or waits on as it opens a view:
        // short, and wanted now.
        "getDurations" | "getMediaTypes" | "getTimeline" | "startTimeline" | "timelinePage"
        | "listTrashed" | "trashCount" | "lockStatus" | "thumbServer" | "cloudEditorSource" | "myFilesEditorSource" | "facesOnPhoto"
        | "facePeople" | "facePersonCandidates" | "labelsList" | "labelsOf" | "myFilesList"
        | "myFilesThumbs" | "cameraFacts" | "filePlace" | "getImportReview" | "getImportChecks" | "importThumbnails" | "diagReport"
        | "duplicatesGroups" | "themes" | "scanMissList" => Priority::UserAction,

        // The Trash view's part of My files and the Drive invitations of its Shared place, both on screen now.
        "myFilesTrashed" | "myFilesInvitations" => Priority::UserAction,

        // The Computers page: the computers syncing to Drive, this one among them with its synced folders.
        "myFilesDevices" | "computerSyncOverview" => Priority::UserAction,

        // A folder of this computer looked into for the dialog that adds it: one level of it, how much it holds, its rules.
        "computerSyncList" | "computerSyncInspect" => Priority::UserAction,

        // This computer added to them, a folder added to sync, paused, resumed or let go, a conflict
        // settled, deletes held back let through or put back, or a folder's real path noted.
        "computerSyncAddDevice" | "computerSyncAddFolder" | "computerSyncSetRules" | "computerSyncPause" | "computerSyncResume"
        | "computerSyncRemove" | "computerSyncAddForeign" | "computerSyncResolve" | "computerSyncHeld" | "computerSyncSetHostPath"
        // A computer taken as this one, renamed, removed, or copied into My files (which runs on as a My files copy).
        | "computerSyncUseDevice" | "computerSyncRenameDevice" | "computerSyncRemoveDevice" | "computerCopyToMyFiles" | "computerSyncAddOwn" => {
            Priority::UserAction
        }

        // The window's status polls: tiny answers.
        "uploadStatus" | "dropReplaced" | "dropUploadState" | "withdrawDrop" | "replaceFromFileStatus" | "dateEditStatus" | "cloudCompressStatus" | "offlineStatus" | "offlineAlbums" | "saveStatus" | "saveZipStatus" | "hydrateProgress" | "updateStatus"
        | "faceScanStatus" | "faceSweepStatus" | "labelsVersion" | "sharedBackupStatus" | "settingsSyncPull"
        | "duplicatesStatus" | "ocrModelStatus" | "ocrResult" | "hiddenState" | "faceWipeSeen" | "albumOrderGet"
        // The window, come back, asking the shared backup to look at Drive: it answers at once.
        | "sharedBackupCheck"
        // A refresh of the library asking the same, after a waiting change goes out: it answers at once.
        | "sharedBackupRefresh"
        // The window going to the tray or coming back, for the shared backup's quick look.
        | "sharedBackupShown"
        // The window, come back into focus, asking the photos feed to look: it answers at once.
        | "checkPhotoEvents"
        // The video editor following the download it started.
        | "videoEditProgress"
        // An upload into or a download from My files, followed.
        | "myFilesUploadStatus" | "myFilesDownloadStatus" | "myFilesOfflineStatus" | "myFilesMoveStatus"
        // The synced folders of this computer, followed while one syncs.
        | "computerSyncStatus"
        // A read for the viewer let go of, and how long the viewer took to draw one: they answer at once.
        | "myFilesContentCancel" | "myFilesOpened" => Priority::UserAction,

        // The backups on Drive the backup settings list, a folder listing each, and the trash of one.
        "driveBackups" | "driveBackupTrash" => Priority::UserAction,

        // The upload compression settings, handed over as they change.
        "uploadCompressionSet" => Priority::UserAction,

        // What the user did: changes, and the starts of longer work that runs on by itself
        // and answers at once.
        "renamePhoto" | "trashPhotos" | "restorePhotos"
        | "deletePhotosForever" | "emptyTrash" | "setFavorite" | "createAlbum" | "renameAlbum"
        | "deleteAlbum" | "setAlbumCover" | "addPhotosToAlbum" | "removePhotosFromAlbum"
        | "acceptInvitation" | "declineInvitation" | "invitePeople" | "removePerson"
        | "setPersonRole" | "resendInvitation" | "setEditorsCanShare"
        | "setPublicLink" | "removePublicLink" | "stopSharing" | "pinOffline" | "unpinOffline" | "offlineAlbumSet"
        | "unpinAllOffline" | "startSaveOriginals" | "startSaveZip" | "cancelSaveZip" | "cancelHydrate" | "saveCloudEdit"
        | "startUpload" | "startDropUpload" | "replaceFromFile" | "cancelUpload" | "clearUploads" | "startImport"
        | "dateEditInfo" | "metaInfo" | "startDateEdit" | "stopDateEdit" | "startCloudCompress" | "stopCloudCompress"
        | "gifBegin" | "gifFrame" | "gifCancel" | "gifFinish"
        | "videoEditSource" | "videoEditStage" | "videoEditCancel" | "saveEditedMedia"
        | "myFilesVideoEditSource" | "myFilesSaveEditedVideo"
        | "prepareImport" | "confirmImport" | "discardImport" | "startMyFilesImport"
        | "startUpdateDownload" | "semanticModelDownload" | "semanticModelRemove"
        | "faceScanSetEnabled" | "faceScanSetPaused" | "faceScanRescan" | "faceScanClear"
        | "faceClearHere" | "faceClearEverywhere" | "scanMissSkip" | "scanMissRetry"
        | "faceSearchClear" | "faceNameFaces" | "faceRejectFaces" | "faceNotThisPerson" | "facePersonRename"
        | "facePersonMerge" | "facePersonReject" | "facePersonDecline" | "facePersonCover"
        | "facePersonHide" | "facePersonShow"
        | "facePersonAddFaces" | "facePersonRemovePhotos" | "faceSuggestionDismiss"
        | "faceSweepStart" | "faceSweepStop" | "labelsAdd" | "labelsRemove" | "labelsSet"
        | "labelCreate" | "labelRename" | "labelDelete" | "sharedBackupSet" | "sharedBackupNow"
        | "settingsSyncReport"
        | "diagSave" | "diagSetDetailed" | "duplicatesStart" | "duplicatesTrash"
        | "duplicatesIgnore" | "ocrModelDownload" | "ocrModelRemove" | "ocrStart" | "hiddenSet"
        | "albumOrderSetMode" | "albumOrderSave" | "albumOrderSeed"
        // Changes in My files, and the starts of its uploads and downloads, which run on by themselves.
        | "myFilesRename" | "myFilesCreateFolder" | "myFilesTrash" | "myFilesUpload" | "myFilesUploadCancel"
        | "myFilesUploadRetry" | "myFilesUploadClear"
        | "myFilesDownload" | "myFilesDownloadCancel" | "myFilesOfflinePin" | "myFilesOfflineUnpin" | "myFilesOfflineCancel"
        // A move or copy inside My files started or stopped; it runs on by itself and is followed.
        | "myFilesMove" | "myFilesCopy" | "myFilesMoveCancel"
        // An invitation to a file or folder taken up or turned down.
        | "myFilesInvitationAnswer" => Priority::UserAction,

        _ => return None,
    })
}

/// One waiter's place in line: its priority, then its arrival order. `Ord` makes a
/// higher priority greater and, within one priority, an EARLIER arrival greater, so
/// the max-heap's peek is always the highest-priority, longest-waiting caller (FIFO
/// within a priority).
#[derive(Clone, Copy, PartialEq, Eq)]
struct Ticket {
    prio: Priority,
    seq: u64,
}

impl Ord for Ticket {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        // Higher priority first; ties broken by the SMALLER seq (earlier arrival),
        // which must compare as greater so it sits at the top of the max-heap.
        self.prio
            .cmp(&other.prio)
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

impl PartialOrd for Ticket {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

/// The id a cancellable call is known by, minted by the frontend.
///
/// Only a call the frontend explicitly marks this way can ever be dropped: everything
/// else, every mutation included, reaches the sidecar exactly as before.
type CallId = u64;

/// What a call the frontend let go of answers with. It is not a failure and no caller
/// reports it: the one thing that asks for a cancellable call already treats a missing
/// answer the same as a failed one.
const CANCELLED: &str = "rpc cancelled";

/// Which lane a priority runs on. The whole-library sweeps and warming (`Enumerate`,
/// `Background`) share the one background lane; everything the user is waiting on runs on
/// the foreground lane. That split is what stops a viewer's full-resolution upgrade from
/// queueing behind a search-index sweep or a thumbnail warm: they are never in the same
/// line.
fn is_background(prio: Priority) -> bool {
    matches!(prio, Priority::Background | Priority::Enumerate)
}

/// The waiter queues, guarded by the gate's own mutex. That mutex is held only for the
/// brief moments of joining a queue, checking the head, and releasing — never across the
/// RPC itself, so callers can keep queueing while requests are in flight.
struct GateState {
    /// One in-flight slot per lane. At most one foreground and one background call run
    /// at a time, so never more than two overlap. The two lanes only ever touch disjoint
    /// sidecar state (the foreground viewer path holds the `viewing` original and the HD
    /// preview cache; the background sweeps read metadata and fill the grid-thumbnail
    /// cache), so the overlap introduces no race that a single channel would prevent.
    fg_busy: bool,
    bg_busy: bool,
    /// Monotonic arrival counter, for FIFO ordering within a priority.
    next_seq: u64,
    fg_waiters: BinaryHeap<Ticket>,
    bg_waiters: BinaryHeap<Ticket>,
}

/// A two-lane priority admission gate in front of the sidecar channel.
///
/// The invariant: at most one RPC per lane is ever in flight, so at most two overlap.
/// Within a lane the gate decides WHICH queued caller goes next when that lane frees up
/// (the highest priority, oldest within it); it never lets two callers share a lane.
///
/// Starvation within a lane is intentional and bounded: a `Background` waiter yields to
/// every other background caller ahead of it and runs once they drain. Across lanes there
/// is no starvation at all: the foreground lane is entirely independent of the background
/// one, which is the whole reason the split exists.
struct Gate {
    state: Mutex<GateState>,
    admit: Condvar,
    /// The same wake as `admit`, for a caller that waits as a task rather than on a
    /// thread: the window's calls, which would otherwise each park a blocking-pool
    /// thread for as long as they queue.
    admit_task: tokio::sync::Notify,
}

/// Proof of admission from `acquire`. Releasing the lane is tied to dropping this, so
/// every exit path — an early `?`, an error, a panic — frees it for the next waiter.
struct GatePermit<'a> {
    gate: &'a Gate,
    /// Which lane this permit holds, so its release clears the right one.
    background: bool,
}

impl Drop for GatePermit<'_> {
    fn drop(&mut self) {
        self.gate.release(self.background);
    }
}

impl GatePermit<'_> {
    /// Hand the lane on to an owner that is not tied to the gate's lifetime (a call that
    /// is admitted on a task and run on a blocking thread). The lane stays held: it is
    /// released when the `OwnedPermit` is dropped instead of this.
    fn into_owned(self, shared: SharedSidecar) -> OwnedPermit {
        let background = self.background;
        std::mem::forget(self);
        OwnedPermit { shared, background }
    }
}

/// A `GatePermit` that owns its gate, so it can move to the thread that runs the call.
struct OwnedPermit {
    shared: SharedSidecar,
    background: bool,
}

impl Drop for OwnedPermit {
    fn drop(&mut self) {
        self.shared.gate.release(self.background);
    }
}

/// A task's place in a lane's queue, taken out again if the task stops waiting (its
/// future dropped, or the call let go of): a ticket left behind would sit at the head of
/// its lane for ever and hold up everyone after it.
struct QueuedTicket<'a> {
    gate: &'a Gate,
    me: Ticket,
    background: bool,
    armed: bool,
}

impl Drop for QueuedTicket<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut st = self.gate.state.lock().unwrap();
        if self.background {
            st.bg_waiters.retain(|t| *t != self.me);
        } else {
            st.fg_waiters.retain(|t| *t != self.me);
        }
        drop(st);
        self.gate.wake();
    }
}

impl Gate {
    fn new() -> Self {
        Gate {
            state: Mutex::new(GateState {
                fg_busy: false,
                bg_busy: false,
                next_seq: 0,
                fg_waiters: BinaryHeap::new(),
                bg_waiters: BinaryHeap::new(),
            }),
            admit: Condvar::new(),
            admit_task: tokio::sync::Notify::new(),
        }
    }

    /// Free a lane and let its next waiter in.
    fn release(&self, background: bool) {
        let mut st = self.state.lock().unwrap();
        if background {
            st.bg_busy = false;
        } else {
            st.fg_busy = false;
        }
        drop(st);
        self.wake();
    }

    /// Every waiter re-checks whether it is now the head of a free lane: threads on the
    /// condvar and tasks on the notify alike.
    ///
    /// notify_all, not notify_one: a single wake could land on a waiter that is not the
    /// head of its lane, which would then re-check, see it is not first in line, and go
    /// back to sleep while the true head keeps sleeping — a stall. Waking all lets each
    /// lane's head win and the rest re-queue. For a task a wake is a poll of a future,
    /// not a thread switch, so waking all of them stays cheap.
    fn wake(&self) {
        self.admit.notify_all();
        self.admit_task.notify_waiters();
    }

    /// `acquire_unless`, waited for as a task: a queued call holds no thread.
    ///
    /// The wait is the same predicate loop. The notification is registered before the
    /// predicate is read, under the gate's mutex, so a release between the read and the
    /// await still wakes this task: `notify_waiters` reaches every `Notified` that was
    /// enabled before it was called.
    async fn acquire_unless_async(
        &self,
        prio: Priority,
        abandoned: &(dyn Fn() -> bool + Sync),
    ) -> Option<GatePermit<'_>> {
        let background = is_background(prio);
        let mut queued = {
            let mut st = self.state.lock().unwrap();
            let seq = st.next_seq;
            st.next_seq = st.next_seq.wrapping_add(1);
            let me = Ticket { prio, seq };
            if background {
                st.bg_waiters.push(me);
            } else {
                st.fg_waiters.push(me);
            }
            QueuedTicket { gate: self, me, background, armed: true }
        };
        loop {
            let notified = self.admit_task.notified();
            let mut notified = std::pin::pin!(notified);
            notified.as_mut().enable();
            {
                let mut st = self.state.lock().unwrap();
                let me = queued.me;
                let ready = if background {
                    !st.bg_busy && st.bg_waiters.peek() == Some(&me)
                } else {
                    !st.fg_busy && st.fg_waiters.peek() == Some(&me)
                };
                if ready {
                    if background {
                        st.bg_waiters.pop();
                        st.bg_busy = true;
                    } else {
                        st.fg_waiters.pop();
                        st.fg_busy = true;
                    }
                    queued.armed = false;
                    return Some(GatePermit { gate: self, background });
                }
                if abandoned() {
                    // `queued` takes the ticket out as it drops, after this lock is let go.
                    drop(st);
                    return None;
                }
            }
            notified.await;
        }
    }

    /// Take a place in line at `prio` and block until this caller's lane is free AND this
    /// caller is the head of that lane. The wait is a predicate loop, as it must be:
    /// `notify_all` wakes every waiter and the OS may wake one spuriously, so a wake is
    /// only a hint to re-check, never permission to proceed. Checking the predicate under
    /// the same mutex that guards the lane is what makes a lost wakeup impossible.
    fn acquire(&self, prio: Priority) -> GatePermit<'_> {
        // A caller with nothing to abandon it can only leave this loop by being
        // admitted, so the `None` arm below is unreachable for it.
        self.acquire_unless(prio, &|| false)
            .expect("a caller that cannot be abandoned is always admitted")
    }

    /// The same, for a caller that may be given up on while it queues.
    ///
    /// `abandoned` is re-read on every wake, under the gate's own mutex, so a caller
    /// that has been let go of leaves the queue at the next wake rather than waiting to
    /// reach the head. `None` means it left: nothing was written to the sidecar and no
    /// lane was ever held, which is the whole point of this. A superseded call costs a
    /// heap pop, not a round trip.
    fn acquire_unless(&self, prio: Priority, abandoned: &dyn Fn() -> bool) -> Option<GatePermit<'_>> {
        let background = is_background(prio);
        let mut st = self.state.lock().unwrap();
        let seq = st.next_seq;
        st.next_seq = st.next_seq.wrapping_add(1);
        let me = Ticket { prio, seq };
        if background {
            st.bg_waiters.push(me);
        } else {
            st.fg_waiters.push(me);
        }
        loop {
            let ready = if background {
                !st.bg_busy && st.bg_waiters.peek() == Some(&me)
            } else {
                !st.fg_busy && st.fg_waiters.peek() == Some(&me)
            };
            if ready {
                break;
            }
            if abandoned() {
                // The seq is unique, so this takes out exactly this caller's ticket.
                if background {
                    st.bg_waiters.retain(|t| *t != me);
                } else {
                    st.fg_waiters.retain(|t| *t != me);
                }
                drop(st);
                // Leaving cannot promote anyone who was not already admissible, so this
                // is belt-and-braces rather than load-bearing.
                self.wake();
                return None;
            }
            st = self.admit.wait(st).unwrap();
        }
        if background {
            st.bg_waiters.pop();
            st.bg_busy = true;
        } else {
            st.fg_waiters.pop();
            st.fg_busy = true;
        }
        Some(GatePermit { gate: self, background })
    }

    /// Re-check every waiter's predicate now. Taking the same mutex the wait is
    /// predicated on is what makes the wake impossible to miss: a waiter can only be
    /// between reading its predicate and sleeping on it while it holds that mutex.
    fn wake_all(&self) {
        let _held = self.state.lock().unwrap();
        self.wake();
    }

    /// The number of callers currently queued, across both lanes. Test-only: lets a test
    /// line callers up in a known order before releasing the holder.
    #[cfg(test)]
    fn queued(&self) -> usize {
        let st = self.state.lock().unwrap();
        st.fg_waiters.len() + st.bg_waiters.len()
    }
}

/// The sidecar channel behind its two-lane gate. The `Sidecar` itself stays an `Option`
/// (spawned lazily, dropped and respawned after a transport error). It is now reached by
/// more than one caller at once: the write of each request is serialised by its mutex,
/// but the wait for each response holds no lock, so a foreground and a background call
/// overlap. Answers are matched to their askers by id through the sidecar's router.
struct SidecarGate {
    gate: Gate,
    sidecar: Mutex<Option<Sidecar>>,
    /// Bumped on every spawn, so a response wait that fails drops only the sidecar it
    /// actually used, never a fresh one put in place after a shared failure.
    generation: std::sync::atomic::AtomicU64,
    /// Every cancellable call that is queued or in flight, against whether the frontend
    /// has since let go of it.
    ///
    /// An entry exists only between a call arriving and it answering, and a cancel that
    /// names anything else is dropped rather than remembered. That is what bounds this:
    /// it can never hold more than the calls actually outstanding, however many cancels
    /// arrive late.
    pending: Mutex<std::collections::HashMap<CallId, bool>>,
    /// Every cancellable call written to the sidecar and not yet answered: the spawn it went
    /// to and its request id there, so a cancel still reaches the work itself.
    sent: Mutex<std::collections::HashMap<CallId, (u64, u64)>>,
    /// Where cancels for calls already sent go: one long-lived thread writes them as
    /// `{"cancel": id}` lines, so a cancel never waits on the sidecar's stdin itself.
    cancels: std::sync::OnceLock<std::sync::mpsc::Sender<(u64, u64)>>,
    /// Every call from arriving to answering, for the watchdog: see `Flights`.
    flights: Flights,
}

/// How long a call may wait or run before the watchdog names it.
const STUCK_RPC_MS: u128 = 5_000;
/// How often the watchdog looks.
const WATCHDOG_EVERY: Duration = Duration::from_secs(5);
/// The longest a stuck call goes unnamed again. It is named at 5 s, then each time its age
/// has doubled, then at most this often: a long legitimate walk is named a handful of times,
/// not every 5 s, so it cannot push earlier lines out of the size-capped log.
const WATCHDOG_RENAME_MAX_MS: u128 = 60_000;
/// Longest method name logged. The window names the method, so it is capped.
const WATCHDOG_NAME_MAX: usize = 64;
/// The most calls the watchdog names in one look; the rest are counted.
const WATCHDOG_NAMES: usize = 8;

/// One call between arriving and answering.
struct Flight {
    method: String,
    background: bool,
    since: Instant,
    /// When it was let onto its lane, if it has been.
    admitted: Option<Instant>,
    /// The age at which the watchdog names it next.
    next_note_ms: u128,
}

/// Every call from arriving to answering.
///
/// The slow-call log names a call only once it answers, so a call that never answers, and
/// every call queued behind it on its lane, left no line at all. This is what lets the
/// watchdog name them while they are stuck.
struct Flights {
    next: std::sync::atomic::AtomicU64,
    open: Mutex<std::collections::HashMap<u64, Flight>>,
}

/// Keeps one call in `Flights` for exactly as long as it is outstanding, however it ends.
struct FlightGuard<'a> {
    flights: &'a Flights,
    id: u64,
}

impl Flights {
    fn new() -> Self {
        Flights {
            next: std::sync::atomic::AtomicU64::new(0),
            open: Mutex::new(std::collections::HashMap::new()),
        }
    }

    fn start(&self, method: &str) -> FlightGuard<'_> {
        let id = self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let flight = Flight {
            method: method.chars().take(WATCHDOG_NAME_MAX).collect(),
            background: is_background(priority_for(method)),
            since: Instant::now(),
            admitted: None,
            next_note_ms: STUCK_RPC_MS,
        };
        self.lock().insert(id, flight);
        FlightGuard { flights: self, id }
    }

    /// The registry, whatever became of a thread that held it before: it holds only
    /// bookkeeping, and a guard dropped while a panic unwinds must not abort the app.
    fn lock(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<u64, Flight>> {
        self.open.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The watchdog's lines at `now`: the calls due to be named (outstanding at least
    /// `min_ms`, and named last at half their present age or a minute ago), the oldest
    /// first, `WATCHDOG_NAMES` of them by name, and one line counting every call by lane
    /// whenever any is named. Only the method name is logged, never params: it is not user
    /// data.
    fn stuck_report(&self, now: Instant, min_ms: u128) -> Vec<String> {
        let mut open = self.lock();
        let mut due: Vec<u64> = Vec::new();
        let mut stuck = 0;
        for (id, f) in open.iter() {
            let age = now.saturating_duration_since(f.since).as_millis();
            if age < min_ms {
                continue;
            }
            stuck += 1;
            if age >= f.next_note_ms.max(min_ms) {
                due.push(*id);
            }
        }
        if due.is_empty() {
            return Vec::new();
        }
        for id in &due {
            if let Some(f) = open.get_mut(id) {
                let age = now.saturating_duration_since(f.since).as_millis();
                f.next_note_ms = (age * 2).min(age + WATCHDOG_RENAME_MAX_MS);
            }
        }
        let mut named: Vec<&Flight> = due.iter().filter_map(|id| open.get(id)).collect();
        named.sort_by_key(|f| f.since);
        let mut lines: Vec<String> = named
            .iter()
            .take(WATCHDOG_NAMES)
            .map(|f| {
                let lane = if f.background { "bg" } else { "fg" };
                let age = now.saturating_duration_since(f.since).as_millis();
                match f.admitted {
                    None => format!("[rpc] {} stuck lane={lane} waiting={age}", f.method),
                    Some(at) => {
                        let waited = at.saturating_duration_since(f.since).as_millis();
                        let running = now.saturating_duration_since(at).as_millis();
                        format!("[rpc] {} stuck lane={lane} running={running} waited={waited}", f.method)
                    }
                }
            })
            .collect();
        let count = |bg: bool, admitted: bool| {
            open.values().filter(|f| f.background == bg && f.admitted.is_some() == admitted).count()
        };
        lines.push(format!(
            "[rpc] queue stuck={} fg_running={} fg_waiting={} bg_running={} bg_waiting={}",
            stuck,
            count(false, true),
            count(false, false),
            count(true, true),
            count(true, false),
        ));
        lines
    }
}

impl FlightGuard<'_> {
    /// The call has been let onto its lane.
    fn admitted(&self) {
        if let Some(f) = self.flights.lock().get_mut(&self.id) {
            f.admitted = Some(Instant::now());
        }
    }
}

impl Drop for FlightGuard<'_> {
    fn drop(&mut self) {
        self.flights.lock().remove(&self.id);
    }
}

/// Names every call stuck past `STUCK_RPC_MS`, every `WATCHDOG_EVERY`, in the app's log,
/// for as long as the app runs.
fn start_rpc_watchdog(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(WATCHDOG_EVERY);
        let shared = app.state::<SharedSidecar>().inner().clone();
        for line in shared.flights.stuck_report(Instant::now(), STUCK_RPC_MS) {
            note(&app, &line);
        }
    });
}

/// Keeps one call in `pending` for exactly as long as it is outstanding. Tied to a drop
/// so that every exit path takes its entry with it: an early return, an error, a panic.
struct Tracked<'a> {
    shared: &'a SidecarGate,
    id: CallId,
}

impl Drop for Tracked<'_> {
    fn drop(&mut self) {
        self.shared.pending.lock().unwrap().remove(&self.id);
    }
}

impl SidecarGate {
    fn new() -> Self {
        SidecarGate {
            gate: Gate::new(),
            sidecar: Mutex::new(None),
            generation: std::sync::atomic::AtomicU64::new(0),
            pending: Mutex::new(std::collections::HashMap::new()),
            sent: Mutex::new(std::collections::HashMap::new()),
            cancels: std::sync::OnceLock::new(),
            flights: Flights::new(),
        }
    }

    /// Whether a sidecar runs now. A call starts one when none does, which a quit must not.
    fn running(&self) -> bool {
        self.sidecar.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    /// A fresh spawn id. Only the failure paths compare it, so `Relaxed` ordering is
    /// enough: it orders nothing but itself.
    fn next_generation(&self) -> u64 {
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    /// Start following a cancellable call. Idempotent, and deliberately so: registering a
    /// call twice must never wipe a cancel that landed in between.
    fn track(&self, id: CallId) {
        self.pending.lock().unwrap().entry(id).or_insert(false);
    }

    /// Let go of a call. Ignored unless it is still outstanding, which is what keeps a
    /// cancel that lost the race to its own answer from leaving anything behind.
    fn abandon(&self, id: CallId) {
        let found = {
            let mut pending = self.pending.lock().unwrap();
            match pending.get_mut(&id) {
                Some(flag) => {
                    *flag = true;
                    true
                }
                None => false,
            }
        };
        // The `pending` lock is released first, on purpose: the queue's own predicate
        // reads `pending` while holding the gate's mutex, so taking them in that order
        // here too is what keeps the two from ever being taken in opposite orders.
        if found {
            self.gate.wake_all();
            self.cancel_sent(id);
        }
    }

    /// Starts the thread that writes cancels for calls already sent. Once, at start-up.
    fn start_cancel_writer(self: &Arc<Self>) {
        let (tx, rx) = std::sync::mpsc::channel::<(u64, u64)>();
        if self.cancels.set(tx).is_err() {
            return;
        }
        let gate = self.clone();
        std::thread::spawn(move || {
            // A sidecar replaced since the call was sent is not written to: `post` checks.
            for (generation, request) in rx {
                gate.post(generation, &format!("{{\"cancel\":{request}}}\n"));
            }
        });
    }

    /// Remembers that cancellable call `id` went to the sidecar of `generation` as
    /// `request`; one let go of before this is cancelled there at once.
    fn sent_to(&self, id: CallId, generation: u64, request: u64) {
        self.sent.lock().unwrap().insert(id, (generation, request));
        if self.is_abandoned(id) {
            self.cancel_sent(id);
        }
    }

    /// Asks the sidecar to stop call `id`, if it was sent and has not answered.
    fn cancel_sent(&self, id: CallId) {
        let Some(&target) = self.sent.lock().unwrap().get(&id) else { return };
        if let Some(tx) = self.cancels.get() {
            let _ = tx.send(target);
        }
    }

    /// Writes one line to the sidecar of `generation`, if it is still the one running: an answer
    /// to a call it made of the host (`video_compress`), which no request of ours waits on.
    fn post(&self, generation: u64, line: &str) -> bool {
        let Ok(mut guard) = self.sidecar.lock() else { return false };
        let Some(sc) = guard.as_mut().filter(|sc| sc.generation == generation) else { return false };
        sc.stdin.write_all(line.as_bytes()).and_then(|_| sc.stdin.flush()).is_ok()
    }

    fn is_abandoned(&self, id: CallId) -> bool {
        self.pending.lock().unwrap().get(&id).copied().unwrap_or(false)
    }

    /// How many calls are being followed. Test-only: what makes "a late cancel leaves
    /// nothing behind" something a test can actually assert.
    #[cfg(test)]
    fn tracked(&self) -> usize {
        self.pending.lock().unwrap().len()
    }

    /// Queue for the channel, or `None` for a call the frontend has let go of.
    ///
    /// Checked on the way in, throughout the wait, and once more on admission. The last
    /// of those is what covers a call given up on while it queued: the channel is free
    /// either way at that point, so there is nothing to gain by spending it on an
    /// answer nobody is waiting for.
    fn admit(&self, method: &str, call_id: Option<CallId>) -> Option<GatePermit<'_>> {
        let prio = priority_for(method);
        let Some(id) = call_id else {
            return Some(self.gate.acquire(prio));
        };
        if self.is_abandoned(id) {
            return None;
        }
        let permit = self.gate.acquire_unless(prio, &|| self.is_abandoned(id))?;
        if self.is_abandoned(id) {
            return None; // dropping the permit hands the channel straight on
        }
        Some(permit)
    }

    /// `admit`, waited for as a task. The same checks in the same places: on the way in,
    /// throughout the wait, and once more on admission.
    async fn admit_async(&self, method: &str, call_id: Option<CallId>) -> Option<GatePermit<'_>> {
        let prio = priority_for(method);
        let Some(id) = call_id else {
            return self.gate.acquire_unless_async(prio, &|| false).await;
        };
        if self.is_abandoned(id) {
            return None;
        }
        let permit = self.gate.acquire_unless_async(prio, &|| self.is_abandoned(id)).await?;
        if self.is_abandoned(id) {
            return None; // dropping the permit hands the channel straight on
        }
        Some(permit)
    }

    /// Run one RPC end to end: queue by the method's priority and, once admitted, hold
    /// the channel exclusively while writing the request and reading its response.
    /// A call that waited to be admitted or held the channel long enough to be felt
    /// records both figures, so the cost of the queue stays measurable where it
    /// matters. Only the method name is logged (never params or ids): it is not user
    /// data.
    ///
    /// `call_id` marks a call the frontend may abandon while it queues. Without one the
    /// call is uncancellable and runs exactly as it always has, which is what keeps
    /// every mutation out of reach of this.
    fn rpc(
        &self,
        app: &AppHandle,
        method: String,
        params: serde_json::Value,
        call_id: Option<CallId>,
    ) -> Result<serde_json::Value, String> {
        let _tracked = call_id.map(|id| {
            self.track(id);
            Tracked { shared: self, id }
        });

        // Followed from here until it answers, so the watchdog can name it while it is stuck.
        let flight = self.flights.start(&method);
        let wait_start = Instant::now();
        let permit = self.admit(&method, call_id);
        let wait_ms = wait_start.elapsed().as_millis();
        if permit.is_some() {
            flight.admitted();
        }
        self.run_admitted(app, method, params, call_id, wait_ms, permit)
    }

    /// The rest of a call once its wait is over: answer a call given up on while it
    /// queued, or hold the lane (`permit`, whichever kind) for the request and its answer.
    fn run_admitted<P>(
        &self,
        app: &AppHandle,
        method: String,
        params: serde_json::Value,
        call_id: Option<CallId>,
        wait_ms: u128,
        permit: Option<P>,
    ) -> Result<serde_json::Value, String> {
        let Some(permit) = permit else {
            // Nothing was written and the channel was never held, so there is no hold to
            // report: the wait is the whole of what this call cost.
            if wait_ms >= SLOW_RPC_MS {
                note(app, &format!("[rpc] {method} wait={wait_ms} dropped"));
            }
            return Err(CANCELLED.to_string());
        };

        let hold_start = Instant::now();
        let result = self.io(app, &method, params, call_id);
        let hold_ms = hold_start.elapsed().as_millis();

        // Release the channel BEFORE logging, so the log write never extends the hold
        // and makes the next waiter wait on this call's file I/O.
        drop(permit);
        if wait_ms >= SLOW_RPC_MS || hold_ms >= SLOW_RPC_MS {
            note(app, &format!("[rpc] {method} wait={wait_ms} hold={hold_ms}"));
        }
        result
    }

    /// Send one request and wait for its answer. The write is done under the sidecar
    /// mutex — brief, and it serialises the one shared resource, stdin — but the wait for
    /// the response is not, so a foreground call and a background call genuinely overlap.
    /// Spawns the sidecar lazily, and drops it after a transport error so the next call
    /// respawns; on the wait's own failure it drops only the sidecar this call used, never
    /// a fresh one a concurrent caller has since put in place.
    fn io(
        &self,
        app: &AppHandle,
        method: &str,
        params: serde_json::Value,
        call_id: Option<CallId>,
    ) -> Result<serde_json::Value, String> {
        // Send, under the lock: spawn if needed, register the waiter, write the line.
        let (generation, request, rx) = {
            let mut guard = self
                .sidecar
                .lock()
                .map_err(|_| "sidecar lock poisoned".to_string())?;
            if guard.is_none() {
                let generation = self.next_generation();
                *guard = Some(spawn_sidecar(app, generation)?);
                // Any spawn after the first replaces one that held the signed-in session,
                // which went with it. The window is told, so it can unlock again or show
                // the lock screen instead of failing every call as if still signed in.
                if generation > 0 {
                    use tauri::Emitter;
                    note(app, "[host] sidecar replaced, session lost");
                    wake_to_restore(app);
                    let _ = app.emit("sidecar-restarted", generation);
                }
            }
            let sc = guard.as_mut().unwrap();
            let generation = sc.generation;
            match send_request(sc, method, params) {
                Ok((request, rx)) => (generation, request, rx),
                Err(e) => {
                    // The write failed, so this sidecar is suspect: drop it while the lock
                    // is already held and let the next call spawn a fresh one.
                    if let Some(old) = guard.take() {
                        let_go_of_sidecar(app, old, method, &e);
                    }
                    return Err(e);
                }
            }
        };

        if let Some(id) = call_id {
            self.sent_to(id, generation, request);
        }
        // Wait, with no lock held, so the other lane's call is free to run alongside this.
        let deadline = Instant::now() + deadline_for(method);
        let answer = recv_response(&rx, deadline, method);
        if let Some(id) = call_id {
            self.sent.lock().unwrap().remove(&id);
        }
        match answer {
            Ok(value) => Ok(value),
            Err(e) => {
                // A stuck or dead sidecar: drop it so the next call respawns, but only when
                // it is still the one this call used. A slow timeout must not take out a
                // healthy sidecar a concurrent caller spawned after a shared failure.
                let mut guard = self
                    .sidecar
                    .lock()
                    .map_err(|_| "sidecar lock poisoned".to_string())?;
                if guard.as_ref().map(|s| s.generation) == Some(generation) {
                    if let Some(old) = guard.take() {
                        let_go_of_sidecar(app, old, method, &e);
                    }
                }
                Err(e)
            }
        }
    }
}

type SharedSidecar = Arc<SidecarGate>;

/// Lets go of a sidecar after a failed call, with a line saying why and how its process ended: a
/// sidecar that died leaves its exit status (a native crash's code, a kill's) where it otherwise
/// leaves nothing. Read off the caller's thread, so a wedged process never holds anyone up.
fn let_go_of_sidecar(app: &AppHandle, mut sc: Sidecar, method: &str, why: &str) {
    let app = app.clone();
    let method = method.to_string();
    let why = why.to_string();
    std::thread::spawn(move || {
        let mut status = None;
        for _ in 0..10 {
            match sc.child.try_wait() {
                Ok(Some(s)) => {
                    status = Some(s);
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                Err(_) => break,
            }
        }
        let ended = match status {
            Some(s) => match s.code() {
                Some(code) => format!("exit status {code:#x}"),
                None => format!("exit status {s}"),
            },
            None => "still running, ended now".to_string(),
        };
        note(&app, &format!("[host] sidecar gen={} let go after {method}: {why}; {ended}", sc.generation));
        drop(sc);
    });
}

fn sidecar_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../sidecar")
}

/// Windows APIs hand back verbatim paths (`\\?\C:\...`). Rust opens them fine,
/// but Node cannot: its main-module resolver walks such a path down to a bare
/// `C:` and dies with `EISDIR`. Strip the prefix before handing a path over.
pub(crate) fn strip_verbatim(path: std::path::PathBuf) -> std::path::PathBuf {
    match path.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) => std::path::PathBuf::from(rest),
        None => path,
    }
}

/// In a packaged build the sidecar ships as two pieces: a Node runtime copied
/// next to the app executable as `sidecar.exe`, and the bundled script beside it
/// under `sidecar/`, with sharp's native addon in `sidecar/node_modules`.
fn packaged_command(app: &AppHandle) -> Result<Command, String> {
    let result = locate_packaged_sidecar(app);
    if let Err(message) = &result {
        // A packaged build has no console and the frontend swallows this error,
        // so leave a trace on disk or a failure is invisible.
        note(app, message);
    }
    let (runtime, script) = result?;

    let mut command = Command::new(runtime);
    command.arg(script);
    // Tell the sidecar this is the packaged build, so it keeps library console
    // output out of the on-disk log (only our own scrubbed lines are persisted).
    command.env("SIDECAR_RELEASE", "1");
    // This app's version, so the updater can take the update installer made for it.
    command.env("PFP_APP_VERSION", app.package_info().version.to_string());
    // The folder the updater stages the installer in, which `run_updater` launches from.
    // Named here rather than left to each side: Node reads TEMP first and Rust reads TMP
    // first, so where the two differ the installer would land where it is never looked for.
    command.env("PFP_UPDATE_DIR", std::env::temp_dir());
    // The process that holds the unlocked session reads none of these from whatever
    // environment the app was started in: each would let something else run code in
    // it (`NODE_OPTIONS=--require`, a module path) or turn its TLS checks off. A
    // corporate CA added through NODE_EXTRA_CA_CERTS still applies, except to Proton's pinned hosts.
    for var in [
        "NODE_OPTIONS",
        "NODE_PATH",
        "NODE_TLS_REJECT_UNAUTHORIZED",
        "NODE_REPL_EXTERNAL_MODULE",
        "NODE_V8_COVERAGE",
        "NODE_DEBUG",
    ] {
        command.env_remove(var);
    }
    Ok(command)
}

fn locate_packaged_sidecar(app: &AppHandle) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let exe_dir = strip_verbatim(
        std::env::current_exe()
            .map_err(|e| format!("cannot locate the app executable: {e}"))?
            .parent()
            .ok_or("the app executable has no parent directory")?
            .to_path_buf(),
    );

    // The installer keeps the runtime under a `resources\` subfolder so the
    // install folder's top level stays tidy: <install>\resources\sidecar.exe and
    // <install>\resources\sidecar\server.mjs.
    //
    // A macOS bundle keeps its resources in `Contents/Resources`, one level up from the
    // executable's `Contents/MacOS`.
    #[cfg(not(target_os = "macos"))]
    let res = exe_dir.join("resources");
    #[cfg(target_os = "macos")]
    let res = exe_dir.join("..").join("Resources");
    // The node runtime binary. On non-Windows it cannot be named `sidecar`, because
    // `sidecar/` is the directory holding server.mjs and its node_modules right next to
    // it, and a name is either a file or a directory. Windows sidesteps this with the
    // `.exe` suffix, so it keeps `sidecar.exe` beside `sidecar/`.
    let runtime = res.join(if cfg!(windows) { "sidecar.exe" } else { "sidecar-runtime" });

    let beside = res.join("sidecar").join("server.mjs");
    let script = if beside.exists() {
        beside
    } else {
        strip_verbatim(
            app.path()
                .resource_dir()
                .map_err(|e| format!("cannot locate app resources: {e}"))?
                .join("sidecar")
                .join("server.mjs"),
        )
    };

    if !runtime.exists() || !script.exists() {
        return Err(format!(
            "sidecar missing: runtime {} (exists: {}), script {} (exists: {})",
            runtime.display(),
            runtime.exists(),
            script.display(),
            script.exists()
        ));
    }
    Ok((runtime, script))
}

// ---- The on-disk log ----
//
// One file, written from two places: the host appends through `note`, and the
// sidecar's stderr is redirected straight into it at spawn. It is also the one
// artefact a user is likely to hand over when something goes wrong, so everything
// that reaches it is scrubbed first and the file itself stays bounded.

/// Roll over past roughly a megabyte, keeping one previous file. Large enough to
/// hold a long session of the lines that survive `SLOW_RPC_MS`, small enough to
/// send on.
const LOG_MAX_BYTES: u64 = 1_000_000;

/// Below this a call is simply working. The per-RPC line exists to catch one that
/// queued or held the channel long enough for someone to feel it, and that is the
/// only version of it worth reading back later: at a quarter of a second per
/// thumbnail, logging every call made the file 98 percent scroll noise.
const SLOW_RPC_MS: u128 = 1_000;

/// Serializes rotation against the appends around it, so one thread cannot empty the
/// file between another's size check and its write.
static LOG_LOCK: Mutex<()> = Mutex::new(());

/// The shared log, and the single previous file kept beside it.
fn log_paths(app: &AppHandle) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let dir = secure_store::app_dir(app).ok()?;
    Some((dir.join("sidecar.log"), dir.join("sidecar.log.1")))
}

/// Roll the log over once it passes `LOG_MAX_BYTES`.
///
/// Copied then TRUNCATED in place, never renamed: the sidecar's stderr handle was
/// opened on this file at spawn and follows the file itself rather than its name, so
/// a rename would leave the sidecar writing into the archive, which would then grow
/// without limit and defeat the rotation entirely. Truncating is safe for that same
/// handle because it is in append mode, so its next write lands at the start of the
/// emptied file instead of at a stale offset.
fn rotate_log(live: &std::path::Path, previous: &std::path::Path) {
    let full = std::fs::metadata(live).map(|m| m.len() >= LOG_MAX_BYTES).unwrap_or(false);
    if !full {
        return;
    }
    let _ = std::fs::copy(live, previous);
    let _ = std::fs::OpenOptions::new()
        .write(true)
        .open(live)
        .and_then(|f| f.set_len(0));
}

/// Append a host-side line to the same log the sidecar's stderr goes to.
///
/// Scrubbed here rather than at the call sites, so a line is safe whatever it was
/// handed. Several callers pass an error string straight through from the SDK, and
/// what one of those contains cannot be predicted from here.
/// Wall-clock time of day, UTC, for the front of a log line.
///
/// A log with no clock in it cannot answer "did these two things happen together",
/// which is the question every startup fault turns into. The date is left off: the
/// file is small and rotates, and the time of day is what lines up with a report.
fn stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let t = secs % 86_400;
    format!("[{:02}:{:02}:{:02}]", t / 3600, (t % 3600) / 60, t % 60)
}

pub(crate) fn note(app: &AppHandle, message: &str) {
    let Some((live, previous)) = log_paths(app) else {
        return;
    };
    // Built whole and written once. `writeln!` on an unbuffered file emits each
    // fragment of the format as its own append, so two threads logging at the same
    // moment interleave and both lines come out mangled.
    let mut line = String::with_capacity(message.len() + 32);
    line.push_str(&stamp());
    line.push(' ');
    line.push_str("[host] ");
    line.push_str(&scrub(message));
    line.push('\n');
    // Poisoning is not a reason to stop logging, so the guard is taken either way.
    let _guard = LOG_LOCK.lock();
    rotate_log(&live, &previous);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&live) {
        let _ = file.write_all(line.as_bytes());
    }
}

/// Redact anything shaped like key material or personal data before it can reach the
/// log. The sidecar scrubs its own lines the same way before writing them; this is
/// the host's half of the same job.
///
/// The order is what makes it work: a URL or a Windows path is taken whole first, so
/// the long-run rule cannot chew a hole in the middle of one and leave the rest
/// standing.
fn scrub(message: &str) -> String {
    let s = scrub_pgp(message);
    let s = scrub_urls(&s);
    let s = scrub_emails(&s);
    let s = scrub_user(&s);
    // Control characters, but for the newline and tab a stack trace is made of: a
    // carriage return or an escape sequence in a message would otherwise forge a line
    // of its own, or repaint the terminal someone reads the log in.
    scrub_runs(&s)
        .chars()
        .map(|c| if c.is_control() && c != '\n' && c != '\t' { '?' } else { c })
        .collect()
}

/// A PGP armor block, whatever it turns out to hold.
fn scrub_pgp(s: &str) -> String {
    const BEGIN: &str = "-----BEGIN ";
    const END: &str = "-----END";
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(start) = rest.find(BEGIN) {
        // Only a block that closes is a block; a line that merely starts like one is
        // left alone rather than swallowing everything after it.
        let after = &rest[start + BEGIN.len()..];
        let Some(end) = after.find(END) else { break };
        let tail = &after[end + END.len()..];
        let Some(close) = tail.find("-----") else { break };
        out.push_str(&rest[..start]);
        out.push_str("[redacted PGP block]");
        rest = &tail[close + 5..];
    }
    out.push_str(rest);
    out
}

/// A URL, from its scheme to the next space. The host of a Proton endpoint is
/// harmless, but the path and query behind it carry node ids and share tokens.
fn scrub_urls(s: &str) -> String {
    const SCHEMES: [&str; 5] = ["https://", "http://", "wss://", "ws://", "file://"];
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    loop {
        // The earliest scheme left in the string, so a later one cannot hide an
        // earlier one of a different kind.
        let Some(start) = SCHEMES.iter().filter_map(|p| rest.find(*p)).min() else {
            break;
        };
        let end = rest[start..]
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>'))
            .map(|i| start + i)
            .unwrap_or(rest.len());
        out.push_str(&rest[..start]);
        out.push_str("[redacted url]");
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// An email address, local part and domain both: an SDK failure can name the account
/// it failed for.
fn scrub_emails(s: &str) -> String {
    fn local(c: u8) -> bool {
        c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'%' | b'+' | b'-')
    }
    fn domain(c: u8) -> bool {
        c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-')
    }
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut copied = 0;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'@' {
            i += 1;
            continue;
        }
        let mut start = i;
        while start > copied && local(bytes[start - 1]) {
            start -= 1;
        }
        let mut end = i + 1;
        while end < bytes.len() && domain(bytes[end]) {
            end += 1;
        }
        // Both halves have to be there, and a domain needs a dot inside it to be one,
        // so a bare "@" or a "12@34" version string is left as it is.
        let host = s[i + 1..end].trim_end_matches('.');
        if start == i || !host.contains('.') {
            i += 1;
            continue;
        }
        out.push_str(&s[copied..start]);
        out.push_str("[redacted email]");
        copied = end;
        i = end;
    }
    out.push_str(&s[copied..]);
    out
}

/// The Windows account name, the one piece of personal data every absolute path
/// carries. Only the name goes: what is left names an install rather than a person,
/// and it is what makes a path in an error worth logging at all.
fn scrub_user(s: &str) -> String {
    // ASCII-only lowering, so every index into it addresses the same byte in `s`.
    let lower = s.to_ascii_lowercase();
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut copied = 0;
    let mut i = 0;
    while let Some(rel) = lower[i..].find("users") {
        let at = i + rel;
        i = at + 5;
        // Anchored on a drive, with either separator on either side, which covers
        // both shapes a Windows error hands over.
        let anchored = at >= 3
            && (bytes[at - 3] as char).is_ascii_alphabetic()
            && bytes[at - 2] == b':'
            && matches!(bytes[at - 1], b'\\' | b'/');
        if !anchored || !matches!(bytes.get(at + 5), Some(b'\\' | b'/')) {
            continue;
        }
        let name = at + 6;
        let mut end = name;
        while end < bytes.len()
            && !matches!(bytes[end], b'\\' | b'/' | b' ' | b'\t' | b'"' | b'\'' | b'<' | b'>' | b'|')
        {
            end += 1;
        }
        if end == name {
            continue;
        }
        out.push_str(&s[copied..name]);
        out.push_str("[user]");
        copied = end;
        i = end;
    }
    out.push_str(&s[copied..]);
    out
}

/// Long base64, base64url and hex runs: armored key bodies, session keys, tokens, and
/// the node uids that name a photo (each half of one is 86 characters, so a whole uid
/// goes). Hex falls inside the same character class and needs no pass of its own.
fn scrub_runs(s: &str) -> String {
    const MIN_RUN: usize = 40;
    fn part(c: u8) -> bool {
        c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/' | b'_' | b'-')
    }
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut copied = 0;
    let mut i = 0;
    while i < bytes.len() {
        if !part(bytes[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && part(bytes[i]) {
            i += 1;
        }
        if i - start < MIN_RUN {
            continue;
        }
        // Base64 padding belongs to the run it closes.
        let mut end = i;
        while end < bytes.len() && bytes[end] == b'=' && end - i < 2 {
            end += 1;
        }
        out.push_str(&s[copied..start]);
        out.push_str("[redacted]");
        copied = end;
        i = end;
    }
    out.push_str(&s[copied..]);
    out
}

/// Dev runs the TypeScript straight from the source tree, so editing the sidecar
/// needs no rebuild. The packaged bundle aliases `openpgp/lightweight` to
/// openpgp's Node build, but tsx resolves the real subpath, which only exports a
/// `browser` condition, hence the extra flag here and not in the shipped app.
fn dev_command() -> Command {
    let mut command = Command::new("cmd");
    command
        .args(["/C", "npx", "tsx", "server.ts"])
        .env("NODE_OPTIONS", "--conditions=browser")
        .current_dir(sidecar_dir());
    command
}

/// A packaged build has no console, so the sidecar's stderr would be discarded.
/// Send it to a file in the app directory instead: without it, a failure on a
/// user's machine leaves nothing to look at.
fn sidecar_log(app: &AppHandle) -> Stdio {
    let Some((live, previous)) = log_paths(app) else {
        return Stdio::null();
    };
    // Rotate before the handle exists. The sidecar then holds it for its whole life,
    // and `note` is the only thing left that can roll the file over under it.
    let _guard = LOG_LOCK.lock();
    rotate_log(&live, &previous);
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&live)
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::null())
}

/// Windows' own id for this installation of Windows, which stays through reinstalls of the app.
#[cfg(windows)]
fn machine_guid() -> Option<String> {
    winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Cryptography",
            winreg::enums::KEY_READ | winreg::enums::KEY_WOW64_64KEY,
        )
        .and_then(|k| k.get_value::<String, _>("MachineGuid"))
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// The folder imports are unpacked in: the temp folder on Windows, the app's cache folder elsewhere.
fn import_staging_root(app: &AppHandle) -> std::path::PathBuf {
    #[cfg(not(windows))]
    {
        use tauri::Manager;
        if let Ok(cache) = app.path().app_cache_dir() {
            return cache.join("pfp-import");
        }
    }
    let _ = app;
    std::env::temp_dir().join("pfp-import")
}

fn spawn_sidecar(app: &AppHandle, generation: u64) -> Result<Sidecar, String> {
    let mut command = if cfg!(debug_assertions) {
        dev_command()
    } else {
        packaged_command(app)?
    };

    let stderr = if cfg!(debug_assertions) {
        Stdio::inherit()
    } else {
        sidecar_log(app)
    };

    // One temp folder for both sides: Node reads TEMP first and Rust reads TMP first on Windows,
    // and Node falls back to TMP and TEMP where Rust reads only TMPDIR elsewhere, so where they
    // differ a file the sidecar stages would sit where the host never looks or sweeps.
    let temp = std::env::temp_dir();
    for var in ["TMPDIR", "TMP", "TEMP"] {
        command.env(var, &temp);
    }
    // The video editor's staging folder, which on Linux is on disk rather than in /tmp.
    command.env("PFP_VEDIT_DIR", video_edit::staging_root(app));
    // Where a Google Takeout or Ente zip is unpacked: on disk on Linux too, as /tmp there is
    // often a small RAM disk that such an export does not fit in.
    command.env("PFP_IMPORT_DIR", import_staging_root(app));
    // The app's own ffmpeg, which draws the frame the face and search scan reads of a video with no preview.
    command.env("PFP_FFMPEG", video_compress::ff::tool("ffmpeg"));

    // ONNX Runtime sends usage data to Microsoft from its native code unless this is set
    // before it loads; that traffic goes around the page's own network rules.
    command.env("ORT_DISABLE_TELEMETRY", "1");

    // The value the sidecar makes this install's id among the account's devices from, so a
    // reinstall on the same PC writes on in the files the earlier install saved to Drive.
    #[cfg(windows)]
    if let Some(guid) = machine_guid() {
        command.env("PFP_MACHINE_ID", guid);
    }

    // The Node runtime is a console-subsystem executable, so Windows would pop a
    // console window every time it is spawned. Suppress it in the packaged app;
    // dev keeps the console so the sidecar's inherited stderr stays visible.
    #[cfg(windows)]
    if !cfg!(debug_assertions) {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr)
        .spawn()
        .map_err(|e| format!("failed to spawn sidecar: {e}"))?;
    let stdin = child.stdin.take().ok_or("sidecar stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("sidecar stdout unavailable")?;

    // One reader thread per sidecar. It matches each response to its asker by id and
    // hands it over through that asker's own one-slot channel, so several requests can be
    // outstanding at once. A stray non-JSON line (an SDK/openpgp log that reached stdout)
    // and an answer whose asker has gone both fall through and are dropped.
    let router: Router = std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));
    let reader_router = std::sync::Arc::clone(&router);
    let reader_app = app.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            // Read as bytes: a line that is not UTF-8 (a native library writing to stdout) is
            // passed over like any other stray line, never taken for the end of the pipe.
            let read = reader.read_until(b'\n', &mut bytes);
            let line = String::from_utf8_lossy(&bytes);
            match read {
                // A closed pipe or a read error means the process is gone. Dropping every
                // registered sender wakes each waiting caller with a disconnect at once,
                // rather than leaving them to sit out their whole deadlines.
                Ok(0) | Err(_) => {
                    let how = match &read {
                        Err(e) => format!("read failed ({:?})", e.kind()),
                        _ => "closed".to_string(),
                    };
                    note(&reader_app, &format!("[host] sidecar gen={generation} output {how}"));
                    reader_router.lock().unwrap().clear();
                    return;
                }
                Ok(_) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    match serde_json::from_str::<serde_json::Value>(trimmed) {
                        Ok(value) => {
                            // Something the sidecar tells, with nothing to answer.
                            if let Some(notice) = value.get("notice").and_then(serde_json::Value::as_str) {
                                on_sidecar_notice(&reader_app, notice, &value);
                                continue;
                            }
                            // A call of the sidecar's for the host to do, not an answer.
                            if let (Some(call), Some(call_id)) = (
                                value.get("call").and_then(serde_json::Value::as_str),
                                value.get("callId").and_then(serde_json::Value::as_u64),
                            ) {
                                let params = value.get("params").cloned().unwrap_or(serde_json::Value::Null);
                                video_compress::dispatch(&reader_app, generation, call, call_id, params);
                                continue;
                            }
                            if let Some(id) = value.get("id").and_then(serde_json::Value::as_u64) {
                                let waiter = reader_router.lock().unwrap().remove(&id);
                                if let Some(tx) = waiter {
                                    // A one-slot channel the asker still holds; a send only
                                    // fails if it gave up first, which is fine — the answer
                                    // is simply no longer wanted.
                                    let _ = tx.send(value);
                                }
                                // No waiter: the asker timed out or its sidecar was
                                // replaced. Drop the answer.
                            }
                            // An id-less JSON line answers no one; drop it too.
                        }
                        // Not JSON: a stray log line on stdout. Ignore it.
                        Err(_) => {}
                    }
                }
            }
        }
    });

    let mut sc = Sidecar {
        child,
        stdin,
        next_id: 1,
        router,
        generation,
    };

    // Hand over the app directory before anything else, so the sidecar knows where to
    // keep its (vault-encrypted) caches and session. This one round trip is synchronous:
    // it runs before the sidecar is reachable by any other caller.
    let init = secure_store::sidecar_init_params(app)?;
    let (_, rx) = send_request(&mut sc, "__init", init)?;
    recv_response(&rx, Instant::now() + deadline_for("__init"), "__init")?;
    Ok(sc)
}

/// How long one call may go unanswered before the sidecar counts as wedged.
///
/// A single flat value cannot serve every method: `hydrateFile` and `getOriginal`
/// legitimately stream a whole file, and the `Enumerate` tier sweeps the entire
/// library on a cold run, while everything else answers in milliseconds. So patience
/// is its own question, separate from `priority_for`'s urgency, and the two are tied
/// together only where they genuinely coincide: the tier that exists BECAUSE it is
/// slow inherits the long deadline, so a method added there can never be handed one
/// it is bound to blow.
///
/// Both values sit far past anything a healthy call could reach, because being wrong
/// costs wildly different amounts in the two directions. Too long only delays
/// recovery from a hang, which without a deadline is permanent. Too short kills a working sidecar
/// mid-transfer and takes the unlocked session down with it, which the user sees as
/// being signed out at random.
fn deadline_for(method: &str) -> Duration {
    // A whole file over a slow link: a 2 GB video at 5 Mbit/s still fits.
    const TRANSFER: Duration = Duration::from_secs(60 * 60);
    // Everything else, where a cold, uncached batch is still a few seconds.
    const REPLY: Duration = Duration::from_secs(5 * 60);
    match method {
        // The calls that move whole files: one photo or video for the mount or the
        // viewer, or the installer for an update.
        "hydrateFile" | "getOriginal" | "getVideo" | "getMotionClip" | "localMotionClip" | "downloadUpdate" => TRANSFER,
        // A photo's file read whole for its description, and a big selection's nodes read one
        // by one: the window waits ten minutes for either, so the host must not give up first.
        "metaInfo" | "dateEditInfo" => TRANSFER,
        // A made GIF joined and uploaded, which can be tens of megabytes.
        "gifFinish" => TRANSFER,
        // An edited photo uploaded, then joined to the original's albums or put in its place.
        "saveCloudEdit" => TRANSFER,
        // An edited video uploaded as a new copy, or into My files as a new version or a file beside it.
        "saveEditedMedia" | "myFilesSaveEditedVideo" => TRANSFER,
        // The whole-library sweeps, named by their priority tier so the two lists
        // cannot drift apart.
        _ if priority_for(method) == Priority::Enumerate => TRANSFER,
        // Walks over the whole timeline, an album or the trash, which grow with the
        // library: on a large one over a slow link they outlast five minutes while
        // making steady progress. Each walk is stopped inside the sidecar as soon as
        // the SDK goes a minute without an answer, so a long ceiling here never lets a
        // stuck one hang; a short one would throw away the signed-in session mid-walk.
        "getTimeline" | "getAlbumPhotoUids" | "getAlbumPhotos" | "listTrashed" | "listTrashedAhead" | "trashCount" | "myFilesTrashed" => TRANSFER,
        // The people and labels the phone saved to Drive: whole files, read over the network.
        "getDriveCollections" | "sharedBackupLoad" => TRANSFER,
        // A walk under the folders chosen in My files, which grows with what they hold.
        "myFilesPlan" => TRANSFER,
        // A whole file downloaded for the viewer, a zip's directory (up to 16 MiB), or a text or an edited photo uploaded back.
        "myFilesContent" | "myFilesZip" | "myFilesSaveText" | "myFilesSaveEditedPhoto" | "myFilesSaveEditedPhotoCopy" | "myFilesRestoreVersion" => TRANSFER,
        _ => REPLY,
    }
}

/// Register a waiter under a fresh id, write the request line, and hand back the receiver
/// its response will arrive on. Only the write needs the sidecar — and so the sidecar
/// mutex the caller holds for it — while the receiver is waited on with no lock, so two
/// requests on the two lanes overlap. The waiter is registered BEFORE the write, so the
/// answer can never race in ahead of it. Hands back the request's id with it.
fn send_request(
    sc: &mut Sidecar,
    method: &str,
    params: serde_json::Value,
) -> Result<(u64, Receiver<serde_json::Value>), String> {
    let id = sc.next_id;
    sc.next_id += 1;
    // A one-slot channel: exactly one response ever arrives for an id.
    let (tx, rx) = std::sync::mpsc::sync_channel::<serde_json::Value>(1);
    sc.router.lock().unwrap().insert(id, tx);

    let req = serde_json::json!({ "id": id, "method": method, "params": params });
    let mut line = match serde_json::to_string(&req) {
        Ok(line) => line,
        Err(e) => {
            sc.router.lock().unwrap().remove(&id);
            return Err(e.to_string());
        }
    };
    line.push('\n');
    if let Err(e) = sc.stdin.write_all(line.as_bytes()) {
        // Nothing went out, so nothing will ever answer this id: take the waiter back out
        // rather than leave it to be swept only when the sidecar dies.
        sc.router.lock().unwrap().remove(&id);
        return Err(format!("write to sidecar failed: {e}"));
    }
    if let Err(e) = sc.stdin.flush() {
        sc.router.lock().unwrap().remove(&id);
        return Err(format!("flush to sidecar failed: {e}"));
    }
    Ok((id, rx))
}

/// Wait for one request's response, up to its deadline. The reader matches on id and drops
/// stray non-JSON stdout, so this is a single receive rather than a skip-until-JSON loop.
///
/// Silence past the deadline. A sidecar that is alive but stuck is indistinguishable from
/// a dead one for everyone queued behind it, so failing here lets the caller drop it
/// exactly as a transport error does, discarding the desynchronised stream rather than
/// resuming a half-read conversation.
fn recv_response(
    rx: &Receiver<serde_json::Value>,
    deadline: Instant,
    method: &str,
) -> Result<serde_json::Value, String> {
    let left = deadline.saturating_duration_since(Instant::now());
    match rx.recv_timeout(left) {
        Ok(value) => Ok(value),
        Err(RecvTimeoutError::Timeout) => Err(format!("sidecar did not answer {method} in time")),
        // The reader dropped the sender: the sidecar's stdout closed, so it is gone.
        Err(RecvTimeoutError::Disconnected) => Err("sidecar closed unexpectedly".to_string()),
    }
}

/// Bridge from the host's own callers (the mount, the viewer's byte protocol) into the
/// gate, waiting on the calling thread. The window's `rpc` waits as a task instead
/// (`admit_async`) and runs the same rest of the call: priority is derived from the
/// method name inside the gate either way, so no caller can get it wrong.
///
/// `call_id` is the frontend's alone. Everything reaching the sidecar from inside the
/// host (the mount's hydration, the viewer's byte protocol) passes `None` and is
/// therefore uncancellable, because nothing over here has anyone to give up on it.
fn rpc_blocking(
    app: &AppHandle,
    shared: &SharedSidecar,
    method: String,
    params: serde_json::Value,
    call_id: Option<CallId>,
) -> Result<serde_json::Value, String> {
    shared.rpc(app, method, params, call_id)
}

/// Call a sidecar method from Rust (e.g. the Cloud Filter mount's hydration and
/// populate paths, and the viewer's byte protocol), unwrapping the
/// `{ok,result,error}` envelope.
pub(crate) fn sidecar_rpc(
    app: &AppHandle,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let shared = app.state::<SharedSidecar>().inner().clone();
    let mut resp = rpc_blocking(app, &shared, method.to_string(), params, None)?;
    if resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(resp.get_mut("result").map(serde_json::Value::take).unwrap_or(serde_json::Value::Null))
    } else {
        Err(resp
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("sidecar error")
            .to_string())
    }
}

/// Download + decrypt one file through the sidecar to a temp file on disk, and
/// return its path and byte count. The host streams that file into the Explorer
/// placeholder in small chunks and deletes it, so neither process ever holds the
/// whole file (a large video otherwise needed several times its size resident at
/// once, which stalled the app). The caller owns the temp file and must remove it.
#[cfg(windows)]
pub(crate) fn hydrate_to_temp(app: &AppHandle, uid: &str) -> Result<(std::path::PathBuf, u64), String> {
    // The pass that keeps every photo on this PC downloads on the background lane, so a
    // photo the user opens is never queued behind a whole file of it.
    #[cfg(windows)]
    if !keep_all::in_pass(uid) {
        return hydrate_streamed(app, uid);
    }
    #[cfg(windows)]
    let method = "hydrateFileBg";
    #[cfg(not(windows))]
    let method = "hydrateFile";
    let result = sidecar_rpc(app, method, serde_json::json!({ "uid": uid }))?;
    let path = result
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("hydrateFile returned no path")?;
    let size = result.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    Ok((std::path::PathBuf::from(path), size))
}

/// A file the user opened, downloaded without holding the foreground lane for its whole
/// length: `hydrateFile` would keep every thumbnail and view of the window waiting
/// behind a large video. The download is started, then polled with short calls.
#[cfg(windows)]
fn hydrate_streamed(app: &AppHandle, uid: &str) -> Result<(std::path::PathBuf, u64), String> {
    use std::time::{Duration, Instant};
    let started = sidecar_rpc(app, "startHydrate", serde_json::json!({ "uid": uid }))?;
    let path = started
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("startHydrate returned no path")?
        .to_string();
    let deadline = Instant::now() + Duration::from_secs(60 * 60);
    let mut wait = Duration::from_millis(50);
    loop {
        std::thread::sleep(wait);
        wait = (wait * 2).min(Duration::from_millis(250));
        let failed = match sidecar_rpc(app, "hydrateProgress", serde_json::json!({ "path": path })) {
            Ok(v) if v.get("done").and_then(|d| d.as_bool()) == Some(true) => {
                let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
                return Ok((std::path::PathBuf::from(path), size));
            }
            Ok(v) => match v.get("error").and_then(|e| e.as_str()) {
                // The sidecar deletes a failed download itself.
                Some(e) => return Err(e.to_string()),
                None if Instant::now() < deadline => continue,
                None => "hydration timed out".to_string(),
            },
            Err(e) => e,
        };
        let _ = sidecar_rpc(app, "cancelHydrate", serde_json::json!({ "path": path }));
        return Err(failed);
    }
}

/// The sidecar methods only the host may call. Each one either takes a path or hands out
/// something the host alone should hold: the init keys, a decrypted file on disk, the
/// viewer's in-memory bytes, the drive's staged uploads (which the sidecar deletes when it
/// is done with them). A renderer that has been taken over reaches the sidecar only
/// through `rpc`, so this is the line that keeps it to what the interface itself uses.
fn host_only(method: &str) -> bool {
    method.starts_with("__")
        || matches!(
            method,
            "hydrateFile"
                | "hydrateFileBg"
                | "mountFates"
                | "mountDigests"
                | "keepReady"
                | "mountHidden"
                | "startHydrate"
                | "hydrateProgress"
                | "cancelHydrate"
                | "readOriginalBytes"
                | "listForMount"
                | "listAlbumsForMount"
                | "listExtrasForMount"
                | "startDropUpload"
                | "dropReplaced"
                | "dropUploadState"
                | "withdrawDrop"
                | "replaceFromFile"
                | "replaceFromFileStatus"
                | "mountReplacements"
                | "stagedReplaceNext"
                | "stagedDropPhoto"
        )
}

/// What the sidecar tells without being asked. `sessionEnded`: Proton refused the session while
/// the app was open, so the window goes to the sign-in and the keep-on-this-PC pass stops.
fn on_sidecar_notice(app: &AppHandle, notice: &str, value: &serde_json::Value) {
    if notice == "sessionEnded" {
        #[cfg(windows)]
        crate::keep_all::forget();
        let _ = app.emit("session-ended", ());
    }
    // A sign-in set the previous account's mount files aside or gave this account its own back.
    #[cfg(windows)]
    if notice == "accountStateChanged" {
        crate::keep_all::forget();
    }
    // A photo changed on Drive from another device: the window reads its timeline again.
    if notice == "timelineChanged" {
        let _ = app.emit("timeline-changed", ());
    }
    // A synced folder has new conflicts, or deletes it holds back for a yes: the window says so.
    if notice == "computerSyncAttention" {
        let _ = app.emit("computer-sync-attention", value.clone());
    }
    // Pictures made here for photos Drive keeps none of: the window asks for those again.
    if notice == "previewsKept" {
        let _ = app.emit("previews-kept", value.get("uids").cloned().unwrap_or(serde_json::Value::Null));
    }
    #[cfg(windows)]
    if notice == "photoReplaced" {
        let uid = |key: &str| value.get(key).and_then(serde_json::Value::as_str).unwrap_or_default();
        crate::cloud_mount::photo_replaced(app, uid("oldUid"), uid("newUid"));
    }
    #[cfg(target_os = "linux")]
    if notice == "photoReplaced" {
        let uid = |key: &str| value.get(key).and_then(serde_json::Value::as_str).unwrap_or_default();
        crate::files_drive::photo_replaced(uid("oldUid"), uid("newUid"));
    }
}

/// Whether a browser sign-in's answer says another account took the place of a lapsed one.
#[cfg_attr(not(windows), allow(dead_code))]
/// Whether a `signOut` answer says the account was signed out, not held for changes not on Drive.
fn sign_out_done(answer: &serde_json::Value) -> bool {
    answer.get("ok").and_then(|v| v.as_bool()) == Some(true)
        && answer.get("result").and_then(|r| r.get("ok")).and_then(|v| v.as_bool()) != Some(false)
}

fn account_switched(answer: &serde_json::Value) -> bool {
    answer.get("result").and_then(|r| r.get("switched")).and_then(|v| v.as_bool()) == Some(true)
}

/// Whether a call that went through may have unlocked, locked, signed in or signed out the
/// session. The tray menu reads the account once when the app starts, usually before the
/// session is back, so it is told to read it again at these moments rather than first when
/// it opens, by which time its question can wait behind the window's own long calls.
fn session_changed(method: &str, answer: &serde_json::Value) -> bool {
    if answer.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        return false;
    }
    match method {
        "unlock" | "unlockDevice" | "retryResume" | "protectSession" | "keepSignIn" | "lock" => true,
        "signOut" => sign_out_done(answer),
        "browserLoginStatus" => {
            answer.get("result").and_then(|r| r.get("status")).and_then(|v| v.as_str()) != Some("waiting")
        }
        _ => false,
    }
}

#[cfg(test)]
mod session_changed_tests {
    use super::session_changed;
    use serde_json::json;

    #[test]
    fn the_tray_reads_the_account_again_after_a_session_change_only() {
        let ok = json!({ "ok": true, "result": {} });
        for m in ["unlock", "unlockDevice", "retryResume", "protectSession", "keepSignIn", "lock", "signOut"] {
            assert!(session_changed(m, &ok), "{m}");
        }
        assert!(!session_changed("unlockDevice", &json!({ "ok": false, "error": "x" })));
        assert!(!session_changed("lockStatus", &ok));
        assert!(!session_changed("getTimeline", &ok));
        assert!(!session_changed("browserLoginStatus", &json!({ "ok": true, "result": { "status": "waiting" } })));
        assert!(session_changed("browserLoginStatus", &json!({ "ok": true, "result": { "status": "ok", "email": "a@x" } })));
    }

    #[test]
    fn a_sign_out_held_for_changes_not_on_drive_changes_nothing() {
        let held = json!({ "ok": true, "result": { "ok": false, "unsaved": ["labels"] } });
        assert!(!super::sign_out_done(&held));
        assert!(!session_changed("signOut", &held));
        assert!(super::sign_out_done(&json!({ "ok": true, "result": { "ok": true } })));
        assert!(!super::sign_out_done(&json!({ "ok": false, "error": "x" })));
    }
}

#[cfg(test)]
mod account_switch_tests {
    use super::account_switched;
    use serde_json::json;

    #[test]
    fn only_a_sign_in_that_says_so_empties_the_folder() {
        assert!(account_switched(&json!({ "ok": true, "result": { "status": "protect", "email": "b@x", "switched": true } })));
        assert!(!account_switched(&json!({ "ok": true, "result": { "status": "protect", "email": "a@x" } })));
        assert!(!account_switched(&json!({ "ok": true, "result": { "status": "ok", "email": "a@x" } })));
        assert!(!account_switched(&json!({ "ok": true, "result": { "status": "waiting" } })));
        assert!(!account_switched(&json!({ "ok": false, "error": "x" })));
    }
}

#[tauri::command]
async fn rpc(
    app: AppHandle,
    state: State<'_, SharedSidecar>,
    method: String,
    params: serde_json::Value,
    call_id: Option<CallId>,
) -> Result<serde_json::Value, String> {
    if host_only(&method) {
        return Err(format!("{method} is not available here"));
    }
    if method == "diagSave" && !diag_file_was_picked(&params) {
        return Err("choose the file to save to first".into());
    }
    if matches!(method.as_str(), "myFilesDetailsSave" | "photoDetailsSave") && !details_file_was_picked(&params) {
        return Err("choose the file to save to first".into());
    }
    if saves_into_unpicked_folder(&method, &params) {
        return Err("choose the folder to save to first".into());
    }
    // A picture file the window names is vetted as every other local path is, and the sidecar
    // is handed only the resolved one.
    let params = if method == "localMotionClip" { vetted_motion_still(&app, &params)? } else { params };
    // A lock or a sign-out closes the file-manager drive before the sidecar hears of it,
    // so it answers nothing from a library the user has just locked away.
    #[cfg(target_os = "linux")]
    if matches!(method.as_str(), "lock" | "signOut") {
        files_drive::session_ended();
    }
    let shared = state.inner().clone();
    // Followed from here until it answers, so a cancel finds the call whether it is still
    // queued or already running.
    let _tracked = call_id.map(|id| {
        shared.track(id);
        Tracked { shared: &shared, id }
    });
    let called = method.clone();
    let app_after = app.clone();
    // A sign-out the user let go of what is not on Drive yet does not wait for it again.
    // The save is sidecar calls of its own, so it runs before this call takes a lane.
    let discard = params.get("discard").and_then(serde_json::Value::as_bool) == Some(true);
    if method == "signOut" && !discard {
        let app = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || save_backup_before_sign_out(&app)).await;
    }
    // Followed from here until it answers, so the watchdog can name it while it is stuck.
    let flight = shared.flights.start(&method);
    // The wait for the channel is a task, not a thread: a burst of calls (a page of
    // covers, a run through the viewer) queues as futures. A blocking-pool thread is
    // taken only once the call is admitted, for the write and the wait for its answer,
    // so at most one per lane is ever held, however long the queue.
    let wait_start = Instant::now();
    let permit = shared
        .admit_async(&method, call_id)
        .await
        .map(|p| p.into_owned(shared.clone()));
    let wait_ms = wait_start.elapsed().as_millis();
    if permit.is_some() {
        flight.admitted();
    }
    let runner = shared.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        runner.run_admitted(&app, method, params, call_id, wait_ms, permit)
    })
    .await
    .map_err(|e| format!("sidecar task failed: {e}"))?;
    drop(flight);
    // The Explorer folder held the account that just signed out: its placeholders go.
    // A sign-out held for changes not on Drive yet left the account as it was.
    let signed_out = called == "signOut" && result.as_ref().is_ok_and(sign_out_done);
    #[cfg(windows)]
    if signed_out {
        let app = app_after.clone();
        std::thread::spawn(move || cloud_mount::clear_after_sign_out(&app));
    }
    // The account's own switches go with it, so the next account turns on only what it chooses.
    if signed_out
        || (called == "browserLoginStatus" && result.as_ref().is_ok_and(account_switched))
    {
        secure_store::turn_off_account_switches(&app_after);
        // The names the file-manager drive gave this account's photos go with it.
        #[cfg(target_os = "linux")]
        files_drive::forget_names(&app_after);
    }
    // Another account signed in where a lapsed session left the folder: the previous
    // account's placeholders and mount state go as at sign-out, before the answer reaches
    // the page, so its first fill already finds the folder emptied.
    #[cfg(windows)]
    if called == "browserLoginStatus" && result.as_ref().is_ok_and(account_switched) {
        let app = app_after.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || cloud_mount::clear_after_sign_out(&app)).await;
    }
    if result.as_ref().is_ok_and(|r| session_changed(&called, r)) {
        let _ = app_after.emit_to(TRAY_POPUP_WINDOW, "session-changed", ());
    }
    // A change made in the app shows in the Explorer folder too, quietly and soon.
    #[cfg(windows)]
    if result.as_ref().is_ok_and(|r| r.get("ok").and_then(|v| v.as_bool()) == Some(true))
        && matches!(
            called.as_str(),
            "trashPhotos" | "restorePhotos" | "deletePhotosForever" | "emptyTrash" | "renamePhoto"
                | "duplicatesTrash" | "hiddenSet" | "createAlbum" | "renameAlbum" | "deleteAlbum" | "addPhotosToAlbum"
                | "removePhotosFromAlbum" | "setFavorite" | "saveCloudEdit" | "saveEditedMedia"
        )
    {
        crate::explorer_sync::request_refresh(&app_after);
    }
    #[cfg(target_os = "linux")]
    if result.as_ref().is_ok_and(|r| r.get("ok").and_then(|v| v.as_bool()) == Some(true)) {
        match called.as_str() {
            // The timeline loads right after every unlock: the drive can list again.
            "getTimeline" | "startTimeline" => files_drive::session_started(),
            "startUpload" | "confirmImport" => files_drive::upload_started(),
            "trashPhotos" | "restorePhotos" | "deletePhotosForever" | "emptyTrash" | "renamePhoto"
            | "duplicatesTrash" | "hiddenSet" | "createAlbum" | "renameAlbum" | "deleteAlbum" | "addPhotosToAlbum"
            | "removePhotosFromAlbum" | "saveCloudEdit" | "saveEditedMedia" => files_drive::library_changed(),
            _ => {}
        }
    }
    result
}

/// Asks Windows Hello, or Touch ID on a Mac, to confirm it is this account's owner before the
/// Hidden page opens. Off the async runtime, since the prompt waits for the person.
#[tauri::command]
async fn hello_verify(window: tauri::WebviewWindow, message: String) -> Result<hello::Verification, String> {
    #[cfg(windows)]
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    #[cfg(not(windows))]
    let hwnd = {
        let _ = &window;
        0isize
    };
    tauri::async_runtime::spawn_blocking(move || hello::verify(hwnd, &message))
        .await
        .map_err(|e| e.to_string())
}

/// With a lock set, the main window shows the taskbar preview and Peek only as the app's icon:
/// Windows keeps the picture of what was on screen when the window went away, photos included,
/// and would show it to anyone pointing at the taskbar.
#[tauri::command]
fn set_private_preview(app: AppHandle, on: bool) {
    #[cfg(windows)]
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        if let Ok(hwnd) = window.hwnd() {
            use windows::Win32::Graphics::Dwm::{
                DwmSetWindowAttribute, DWMWA_DISALLOW_PEEK, DWMWA_FORCE_ICONIC_REPRESENTATION,
            };
            let value = windows::core::BOOL::from(on);
            let size = std::mem::size_of::<windows::core::BOOL>() as u32;
            for attribute in [DWMWA_FORCE_ICONIC_REPRESENTATION, DWMWA_DISALLOW_PEEK] {
                unsafe {
                    let _ = DwmSetWindowAttribute(
                        windows::Win32::Foundation::HWND(hwnd.0 as _),
                        attribute,
                        &value as *const _ as *const core::ffi::c_void,
                        size,
                    );
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (app, on);
}

/// Whether Windows Hello (Touch ID or the Mac's password on a Mac) is set up for this account,
/// asked without a prompt, for Settings to offer the app lock only where it can be answered.
#[tauri::command]
async fn hello_available() -> bool {
    tauri::async_runtime::spawn_blocking(hello::available).await.unwrap_or(false)
}

/// The encoders this PC has for a compressed video, for Settings to offer only the codecs it can write.
#[tauri::command]
async fn video_encoders() -> video_compress::Encoders {
    tauri::async_runtime::spawn_blocking(video_compress::encoders).await.unwrap_or_default()
}

/// The folders the user picked to save originals into, this session.
///
/// A save writes decrypted photos under names their uploader chose, so where it writes
/// has to be the user's choice and nobody else's. The folder is picked here, by the host,
/// and `rpc` refuses a save naming any other: a renderer that has been taken over cannot
/// aim one at a startup folder or anywhere else it would like files to appear.
static SAVE_FOLDERS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The folder picker for a save. Async, because the dialog waits on the main thread that
/// a synchronous command would be holding.
#[tauri::command]
async fn pick_save_folder(window: tauri::WebviewWindow) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        window.dialog().file().set_parent(&window).blocking_pick_folder()
    })
    .await
    .ok()
    .flatten()?;
    let path = picked.into_path().ok()?.to_string_lossy().into_owned();
    SAVE_FOLDERS.lock().unwrap().push(path.clone());
    Some(path)
}

/// The diagnostics files the user picked to save to, this session. `diagSave` writes only to
/// one of them, so a renderer that has been taken over cannot aim it at any other file.
static DIAG_FILES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The save dialog for the diagnostics report, named [default_name], `.txt` added when left off.
#[tauri::command]
async fn pick_diag_file(window: tauri::WebviewWindow, default_name: String, filter_name: String) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(&default_name)
            .add_filter(&filter_name, &["txt"])
            .blocking_save_file()
    })
    .await
    .ok()
    .flatten()?;
    let mut path = picked.into_path().ok()?.to_string_lossy().into_owned();
    if !path.to_lowercase().ends_with(".txt") {
        path.push_str(".txt");
    }
    DIAG_FILES.lock().unwrap().push(path.clone());
    Some(path)
}

/// The ZIP files the user picked to save photos into, this session; `startSaveZip` writes only to one of them.
static ZIP_FILES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The save dialog for photos saved as one ZIP file, named [default_name], `.zip` added when left off.
#[tauri::command]
async fn pick_zip_file(window: tauri::WebviewWindow, default_name: String, filter_name: String) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(&default_name)
            .add_filter(&filter_name, &["zip"])
            .blocking_save_file()
    })
    .await
    .ok()
    .flatten()?;
    let picked = picked.into_path().ok()?.to_string_lossy().into_owned();
    let path = zip_save_path(&picked, |p| std::path::Path::new(p).exists());
    ZIP_FILES.lock().unwrap().push(path.clone());
    Some(path)
}

/// The picked name with `.zip` added; a name the dialog never asked about gets a free " (n)" form instead of an existing file.
fn zip_save_path(picked: &str, exists: impl Fn(&str) -> bool) -> String {
    if picked.to_lowercase().ends_with(".zip") {
        return picked.to_string();
    }
    let first = format!("{picked}.zip");
    if !exists(&first) {
        return first;
    }
    (1..)
        .map(|n| format!("{picked} ({n}).zip"))
        .find(|p| !exists(p))
        .unwrap_or(first)
}

fn zip_file_was_picked(params: &serde_json::Value) -> bool {
    let path = params.get("destFile").and_then(|v| v.as_str()).unwrap_or_default();
    !path.is_empty() && ZIP_FILES.lock().unwrap().iter().any(|p| p == path)
}

/// The details files the user picked to save to, this session; the details saves write only to one of them.
static DETAILS_FILES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The save dialog for an item's details as JSON, named [default_name], `.json` added when left off.
#[tauri::command]
async fn pick_details_file(window: tauri::WebviewWindow, default_name: String, filter_name: String) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(&default_name)
            .add_filter(&filter_name, &["json"])
            .blocking_save_file()
    })
    .await
    .ok()
    .flatten()?;
    let mut path = picked.into_path().ok()?.to_string_lossy().into_owned();
    if !path.to_lowercase().ends_with(".json") {
        path.push_str(".json");
    }
    DETAILS_FILES.lock().unwrap().push(path.clone());
    Some(path)
}

fn details_file_was_picked(params: &serde_json::Value) -> bool {
    let path = params.get("path").and_then(|v| v.as_str()).unwrap_or_default();
    !path.is_empty() && DETAILS_FILES.lock().unwrap().iter().any(|p| p == path)
}

/// The still a Live Photo or a motion photo clip is looked for beside: a JPEG, HEIC/HEIF or AVIF file.
fn is_motion_still(path: &std::path::Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    matches!(ext.as_str(), "jpg" | "jpeg" | "heic" | "heif" | "hif" | "avif")
}

/// `localMotionClip`'s parameters with the path the window gave resolved and vetted by
/// `checked_media_path`, or the reason it is refused.
fn vetted_motion_still(app: &AppHandle, params: &serde_json::Value) -> Result<serde_json::Value, String> {
    let path = params.get("path").and_then(|v| v.as_str()).unwrap_or_default();
    let resolved = local_file::checked_media_path(app, path)?;
    if !is_motion_still(&resolved) {
        return Err("that file cannot have a clip".into());
    }
    Ok(serde_json::json!({ "path": strip_verbatim(resolved).to_string_lossy() }))
}

fn diag_file_was_picked(params: &serde_json::Value) -> bool {
    let path = params.get("path").and_then(|v| v.as_str()).unwrap_or_default();
    !path.is_empty() && DIAG_FILES.lock().unwrap().iter().any(|p| p == path)
}

/// A call that writes files into a folder or a ZIP file the window names, naming one the host did not see picked.
fn saves_into_unpicked_folder(method: &str, params: &serde_json::Value) -> bool {
    match method {
        "startSaveZip" => !zip_file_was_picked(params),
        "startSaveOriginals" | "myFilesDownload" | "myFilesDownloadVersion" | "myFilesOfflineExport" | "myFilesZipSave" => {
            !save_folder_was_picked(params)
        }
        _ => false,
    }
}

fn save_folder_was_picked(params: &serde_json::Value) -> bool {
    let dir = params.get("destDir").and_then(|v| v.as_str()).unwrap_or_default();
    !dir.is_empty() && SAVE_FOLDERS.lock().unwrap().iter().any(|p| p == dir)
}

/// Linux, the first time a close leaves the app running: say so once, since nothing on
/// screen shows it any more, and give the background-apps list its line again.
#[cfg(target_os = "linux")]
fn announce_background(app: &AppHandle) {
    static TOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let first = !TOLD.swap(true, std::sync::atomic::Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        let (title, body, status) = background_texts(&files_drive::app_language(&app));
        autostart::declare_background(status);
        if first {
            files_drive::send_notification(title, body);
        }
    });
}

/// The notice a first close gives, and the background-apps status line, per language.
#[cfg(target_os = "linux")]
fn background_texts(lang: &str) -> (&'static str, &'static str, &'static str) {
    match lang {
        "hu" => ("A Photos for Proton tovább fut", "A Proton Photos elérhető marad a Fájlokban. Az appot az alkalmazások közül nyithatod meg újra, kilépni a fiókmenüből vagy a Háttéralkalmazások közül tudsz.", "A Proton Photos elérhető a Fájlokban"),
        "de" => ("Photos for Proton läuft weiter", "Proton Photos bleibt in Dateien erreichbar. Über die Anwendungen wieder öffnen; beenden über das Kontomenü oder die Hintergrund-Apps.", "Proton Photos ist in Dateien erreichbar"),
        "es" => ("Photos for Proton sigue ejecutándose", "Proton Photos sigue disponible en Archivos. Vuelve a abrir la app desde tus aplicaciones; sal desde el menú de la cuenta o desde las aplicaciones en segundo plano.", "Proton Photos está disponible en Archivos"),
        "fr" => ("Photos for Proton continue de tourner", "Proton Photos reste accessible dans Fichiers. Rouvrez l'app depuis vos applications ; quittez-la depuis le menu du compte ou les applications en arrière-plan.", "Proton Photos est accessible dans Fichiers"),
        "it" => ("Photos for Proton resta attivo", "Proton Photos resta disponibile in File. Riapri l'app dalle applicazioni; esci dal menu dell'account o dalle app in background.", "Proton Photos è disponibile in File"),
        "nl" => ("Photos for Proton blijft draaien", "Proton Photos blijft beschikbaar in Bestanden. Open de app opnieuw via je apps; afsluiten via het accountmenu of de achtergrondapps.", "Proton Photos is beschikbaar in Bestanden"),
        "pl" => ("Photos for Proton działa dalej", "Proton Photos pozostaje dostępne w Plikach. Otwórz aplikację ponownie z listy aplikacji; zakończ ją z menu konta lub z aplikacji w tle.", "Proton Photos jest dostępne w Plikach"),
        "cs" => ("Photos for Proton běží dál", "Proton Photos zůstává dostupné v Souborech. Aplikaci znovu otevřete ze seznamu aplikací; ukončíte ji v nabídce účtu nebo v aplikacích na pozadí.", "Proton Photos je dostupné v Souborech"),
        "sk" => ("Photos for Proton beží ďalej", "Proton Photos zostáva dostupné v Súboroch. Aplikáciu znova otvoríte zo zoznamu aplikácií; ukončíte ju v ponuke účtu alebo v aplikáciách na pozadí.", "Proton Photos je dostupné v Súboroch"),
        "sl" => ("Photos for Proton deluje naprej", "Proton Photos ostane na voljo v Datotekah. Aplikacijo znova odprete med aplikacijami; zaprete jo v meniju računa ali med aplikacijami v ozadju.", "Proton Photos je na voljo v Datotekah"),
        _ => ("Photos for Proton keeps running", "Proton Photos stays available in Files. Open the app again from your apps; quit from its account menu or from Background Apps.", "Proton Photos is available in Files"),
    }
}

/// Whether the user asked for the app to lock when its window is hidden (to the tray, or
/// on Linux into the background), read from the same sealed settings the page keeps. Off
/// when they cannot be read, as the page itself treats it.
fn lock_on_hide(app: &AppHandle) -> bool {
    page_setting(app, "lockOnHide").and_then(|b| b.as_bool()).unwrap_or(false)
}

/// Whether the app locks at all: Windows Hello (Touch ID on a Mac), or the password of a vault
/// that has one.
#[cfg(any(windows, target_os = "macos"))]
fn app_lock_set(app: &AppHandle) -> bool {
    let on = |key: &str| page_setting(app, key).and_then(|b| b.as_bool()).unwrap_or(false);
    on("helloLock") || on("lockOnHide")
}

/// A close to the tray waiting for the page to cover itself, and whether it has.
#[cfg(any(windows, target_os = "macos"))]
static COVERING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static COVERED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The longest a close to the tray waits for that cover, so it never hangs on a page that is stuck.
#[cfg(any(windows, target_os = "macos"))]
const COVER_WAIT: Duration = Duration::from_millis(400);

/// The longest a quit, or a lock as the window goes to the tray, waits for the shared backup's
/// waiting change to reach Drive. A save the wait cuts short leaves the copy on Drive as it was
/// and the change waiting on this computer for the next start.
const BACKUP_FLUSH_WAIT: Duration = Duration::from_secs(12);
/// Each ask holds its lane at most this long, so the window's own calls never wait behind the save.
const BACKUP_FLUSH_STEP_MS: u64 = 1_000;
/// The longest a sign-out waits for the same save. A quit cut short keeps the change on this
/// computer; a sign-out deletes it, so it waits for a whole round: the read of every copy, then each
/// part's save, a face copy among them. The window's own ceiling for `signOut` is above this.
const SIGN_OUT_FLUSH_WAIT: Duration = Duration::from_secs(90);

/// One ask in `flush_shared_backup`'s steps: whether the save is done, or `None` when the sidecar
/// does not answer it.
fn flush_step(app: &AppHandle, wait_ms: u64) -> Option<bool> {
    sidecar_rpc(app, "sharedBackupFlush", serde_json::json!({ "waitMs": wait_ms }))
        .ok()
        .map(|v| v.get("done").and_then(|d| d.as_bool()) == Some(true))
}

/// Saves the shared backup's waiting change now rather than minutes later, and waits for it at
/// most `within`, whatever the sidecar does. Nothing to wait for when no sidecar runs (none is
/// started for it). True when the save finished in time.
fn flush_shared_backup(app: &AppHandle, within: Duration) -> bool {
    if !app.state::<SharedSidecar>().inner().running() {
        return true;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let asking = app.clone();
    std::thread::spawn(move || {
        let until = Instant::now() + within;
        let done = loop {
            let left = until.saturating_duration_since(Instant::now()).as_millis() as u64;
            if left == 0 {
                break false;
            }
            match flush_step(&asking, left.min(BACKUP_FLUSH_STEP_MS)) {
                Some(true) => break true,
                Some(false) => continue,
                None => break false,
            }
        };
        let _ = tx.send(done);
    });
    // A sidecar that stopped answering holds a call for minutes: the wait here does not.
    rx.recv_timeout(within + Duration::from_secs(1)).unwrap_or(false)
}

/// Sign-out deletes the hidden list, the labels and the synced settings on this computer: a change
/// to them still waiting for the shared backup goes to Drive first.
fn save_backup_before_sign_out(app: &AppHandle) {
    let started = Instant::now();
    let done = flush_shared_backup(app, SIGN_OUT_FLUSH_WAIT);
    note(app, &format!("[backup] save before sign-out done={done} ms={}", started.elapsed().as_millis()));
}

/// Starts the shared backup's waiting change on its way to Drive without waiting for it, as the
/// window goes to the tray: the app keeps running, and the save with it.
fn start_backup_flush(app: &AppHandle) {
    if !app.state::<SharedSidecar>().inner().running() {
        return;
    }
    let asking = app.clone();
    std::thread::spawn(move || {
        let _ = flush_step(&asking, 0);
    });
}

/// Tells the shared backup whether the main window is on screen: its quick look at the other
/// devices' copies runs only while it is, and looks once as the window comes back.
fn backup_window_shown(app: &AppHandle, shown: bool) {
    if !app.state::<SharedSidecar>().inner().running() {
        return;
    }
    let asking = app.clone();
    std::thread::spawn(move || {
        let _ = sidecar_rpc(&asking, "sharedBackupShown", serde_json::json!({ "shown": shown }));
    });
}

/// Where a quit stands with the shared backup's save: not asked yet, saving (every exit request
/// waits, also the one the last window closing makes), or done (the next one goes through).
static EXIT_FLUSH: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(EXIT_NOT_ASKED);
const EXIT_NOT_ASKED: u8 = 0;
const EXIT_SAVING: u8 = 1;
const EXIT_SAVED: u8 = 2;

/// Every quit comes through here once (the tray's, the account menu's, an update's, a second
/// launch's `--quit`): the windows go at once, the shared backup's waiting change is saved within
/// `BACKUP_FLUSH_WAIT`, and then the app ends.
fn quit_after_backup_flush(app: &AppHandle, code: i32) {
    for (_, w) in app.webview_windows() {
        let _ = w.hide();
    }
    let quitting = app.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        let done = flush_shared_backup(&quitting, BACKUP_FLUSH_WAIT);
        note(
            &quitting,
            &format!("[backup] save before quit done={done} ms={}", started.elapsed().as_millis()),
        );
        EXIT_FLUSH.store(EXIT_SAVED, std::sync::atomic::Ordering::SeqCst);
        quitting.exit(code);
    });
}

/// The page has covered what it shows; the window may go to the tray now.
#[tauri::command]
fn page_covered() {
    COVERED.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Hides the main window to the tray (the menu bar on a Mac): the key of a vault with a password
/// goes now or once its wait is up, the page hears of it, and on Windows the page is put to sleep.
#[cfg(any(windows, target_os = "macos"))]
fn hide_to_tray(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.hide();
    }
    backup_window_shown(app, false);
    // Locked from here rather than left to the page: the page is suspended a moment later and
    // would not act on the event until it is woken, which left the session open behind the tray.
    if lock_on_hide(app) {
        let locking = app.clone();
        let after = lock_after_secs(app);
        // With a wait before the lock, the waiting change goes now, while the session is still open,
        // rather than only when the lock comes; the lock still waits for what is left of the save.
        if after > 0 {
            start_backup_flush(app);
        }
        let hidden = HIDE_COUNT.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        std::thread::spawn(move || {
            // With a wait chosen, the key goes only once the window has stayed in the tray that
            // long, not shown or hidden again since.
            if after > 0 {
                std::thread::sleep(Duration::from_secs(after));
                let shown = locking
                    .get_webview_window(MAIN_WINDOW)
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(true);
                if shown || HIDE_COUNT.load(std::sync::atomic::Ordering::SeqCst) != hidden {
                    return;
                }
            }
            // The waiting change goes to Drive while the key that seals it is still here.
            flush_shared_backup(&locking, BACKUP_FLUSH_WAIT);
            let _ = sidecar_rpc(&locking, "lock", serde_json::json!({}));
        });
    } else {
        start_backup_flush(app);
    }
    let _ = app.emit("window-hidden", ());
    #[cfg(windows)]
    webview_power::suspend(app);
}

/// After how many seconds in the tray the app locks; 0 for as soon as it goes there.
#[cfg(any(windows, target_os = "macos"))]
fn lock_after_secs(app: &AppHandle) -> u64 {
    page_setting(app, "lockAfter").and_then(|v| v.as_u64()).unwrap_or(0)
}

/// Counts the window's trips to the tray, so a lock timed for one trip does not fire in the next.
#[cfg(any(windows, target_os = "macos"))]
static HIDE_COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// One of the settings the page keeps sealed, for the host to act on; `None` when they
/// cannot be read.
pub(crate) fn page_setting(app: &AppHandle, key: &str) -> Option<serde_json::Value> {
    secure_store::read_sealed(app, "settings.bin")
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.get(key).cloned())
}

/// The Linux file-manager drive's state, for Settings. Windows has its own Explorer
/// commands and never asks.
#[tauri::command]
fn files_drive_status(app: AppHandle) -> serde_json::Value {
    #[cfg(target_os = "linux")]
    return serde_json::to_value(files_drive::status(&app)).unwrap_or_default();
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        serde_json::json!({ "enabled": false, "address": null })
    }
}

/// Linux: whether closing the window leaves the app running. Windows keeps running in the
/// tray and macOS in the menu bar, so there it is simply true.
#[tauri::command]
fn keep_running() -> bool {
    #[cfg(target_os = "linux")]
    return autostart::keep_running();
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Async: turning it on asks the desktop's portal, which may ask the user.
#[tauri::command]
async fn set_keep_running(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || autostart::set_keep_running(enabled))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "linux"))]
    {
        let _ = enabled;
        Ok(())
    }
}

/// Where the drive listens: `localhost` or a 127.x address, and a port, or an empty one
/// for any free port. Async, since moving it restarts the server.
#[tauri::command]
async fn set_files_drive_address(app: AppHandle, host: String, port: String) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || {
        files_drive::set_address(&app, &host, &port).map(|s| serde_json::to_value(s).unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, host, port);
        Err("not available".into())
    }
}

/// Whether the drive's `Photos/` is split into year and month folders.
#[tauri::command]
fn set_files_drive_by_date(app: AppHandle, enabled: bool) -> serde_json::Value {
    #[cfg(target_os = "linux")]
    return serde_json::to_value(files_drive::set_by_date(&app, enabled)).unwrap_or_default();
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, enabled);
        serde_json::json!({ "enabled": false, "edits": false, "byDate": false, "address": null })
    }
}

/// Whether deleting and renaming in the file manager reach the library.
#[tauri::command]
fn set_files_drive_edits(app: AppHandle, enabled: bool) -> serde_json::Value {
    #[cfg(target_os = "linux")]
    return serde_json::to_value(files_drive::set_edits(&app, enabled)).unwrap_or_default();
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, enabled);
        serde_json::json!({ "enabled": false, "edits": false, "address": null })
    }
}

/// Turn the drive on or off; it applies at once. Async because turning it on asks the
/// sidecar whether it is unlocked, which must not hold the main thread.
#[tauri::command]
async fn set_files_drive(app: AppHandle, enabled: bool) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || {
        serde_json::to_value(files_drive::set_enabled(&app, enabled)).unwrap_or_default()
    })
    .await
    .map_err(|e| e.to_string());
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, enabled);
        Ok(serde_json::json!({ "enabled": false, "address": null }))
    }
}

/// Let go of a call the frontend no longer wants the answer to.
///
/// Deliberately not a sidecar call and deliberately not behind the gate: it sets one
/// flag, so it answers immediately even while the channel is busy with something long.
/// A call this reaches before it is admitted never touches the sidecar at all; one already
/// sent is handed to the cancel writer, and the sidecar stops its work.
#[tauri::command]
fn cancel_rpc(state: State<'_, SharedSidecar>, call_id: CallId) {
    state.inner().abandon(call_id);
}

// ---- The viewer's in-memory original ----
//
// The full-resolution photo the viewer is showing reaches the webview through this
// scheme instead of a file. The sidecar holds the decrypted bytes in memory and hands
// them over on the one request naming their token, so the ordinary case now writes no
// decrypted photo to disk at all. Only originals too large for the channel still stage
// a file (see MAX_INMEMORY_ORIGINAL in the sidecar's download module), and those keep
// the asset protocol and its one-folder scope exactly as they were.
//
// Why this is narrower than what it displaces, despite being a second origin on
// `img-src`: it reads no filesystem, it serves exactly one photo — the one the viewer
// is on — and only to a caller that already knows the random token the sidecar minted
// for it. Stepping to the next photo drops the bytes, so a URL kept from earlier
// resolves to nothing. Nothing else in the app is reachable through it.

/// The scheme's URL is `http://pfpview.localhost/<token>` on Windows and
/// `pfpview://localhost/<token>` elsewhere; the frontend builds it with Tauri's own
/// `convertFileSrc`, so it never has to know which.
const VIEW_SCHEME: &str = "pfpview";

/// Fetch and decode the bytes behind one token. `None` covers every miss the same
/// way — an unknown or stale token, a locked account, a sidecar that is not there —
/// because the viewer's answer to all of them is identical: keep the preview.
fn original_bytes(app: &AppHandle, token: &str) -> Option<(Vec<u8>, String)> {
    let result = sidecar_rpc(
        app,
        "readOriginalBytes",
        serde_json::json!({ "token": token }),
    )
    .ok()?;
    let b64 = result.get("base64")?.as_str()?;
    let mime = result
        .get("mime")
        .and_then(|v| v.as_str())
        .unwrap_or("image/jpeg")
        .to_string();
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64).ok()?;
    Some((bytes, mime))
}

fn serve_original(app: &AppHandle, token: &str) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, HeaderValue, Response, StatusCode};
    let build = |status: StatusCode, mime: &str, body: Vec<u8>| {
        let mut response = Response::new(body);
        *response.status_mut() = status;
        // The media type comes from the sidecar's own allowlist, so this only ever
        // falls back on a value that could not be a header at all.
        let value = HeaderValue::from_str(mime)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
        response.headers_mut().insert(header::CONTENT_TYPE, value);
        // A photo's bytes are the user's own and live for one view: never let the
        // webview keep a copy past the moment the sidecar drops it.
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        response
    };
    match original_bytes(app, token) {
        Some((bytes, mime)) => build(StatusCode::OK, &mime, bytes),
        None => build(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
    }
}

/// Reliable click-outside dismissal for the tray popup.
///
/// Focus-based dismissal is unreliable on Windows: the foreground lock keeps the
/// popup from taking focus on show, so no blur ever fires and the first outside
/// click is ignored. Instead, while the popup is open we install a low-level
/// mouse hook and hide it on the first button-down whose point is outside the
/// popup's rectangle. No focus required.
#[cfg(windows)]
mod tray_dismiss {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetWindowRect, SetWindowsHookExW, ShowWindow, UnhookWindowsHookEx, HHOOK,
        MSLLHOOKSTRUCT, SW_HIDE, WH_MOUSE_LL, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_RBUTTONDOWN,
    };

    static HOOK: AtomicIsize = AtomicIsize::new(0);
    static POPUP: AtomicIsize = AtomicIsize::new(0);

    unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let msg = wparam.0 as u32;
            if msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN {
                let raw = POPUP.load(Ordering::SeqCst);
                if raw != 0 {
                    let hwnd = HWND(raw as *mut c_void);
                    let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
                    let mut rect = RECT::default();
                    if GetWindowRect(hwnd, &mut rect).is_ok() {
                        let p = info.pt;
                        let inside =
                            p.x >= rect.left && p.x < rect.right && p.y >= rect.top && p.y < rect.bottom;
                        if !inside {
                            let _ = ShowWindow(hwnd, SW_HIDE);
                            uninstall();
                        }
                    }
                }
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    pub fn install(popup: HWND) {
        POPUP.store(popup.0 as isize, Ordering::SeqCst);
        if HOOK.load(Ordering::SeqCst) != 0 {
            return; // already armed
        }
        unsafe {
            if let Ok(h) = SetWindowsHookExW(WH_MOUSE_LL, Some(hook_proc), None, 0) {
                HOOK.store(h.0 as isize, Ordering::SeqCst);
            }
        }
    }

    pub fn uninstall() {
        let raw = HOOK.swap(0, Ordering::SeqCst);
        if raw != 0 {
            unsafe {
                let _ = UnhookWindowsHookEx(HHOOK(raw as *mut c_void));
            }
        }
    }
}

// ---- Windows ----
//
// Three, and the frontend routes on which one it is running in rather than on any
// state of its own. None is declared in tauri.conf.json: a launch that only has a file
// to show must not pay for the app's window, and a window declared in the config is
// created before a line of this runs.

/// The app itself: the library, the sign-in ladder, Settings.
const MAIN_WINDOW: &str = "main";
/// One file, opened from Explorer. Its own window, so a library being browsed in the
/// main one is not replaced by it.
const VIEWER_WINDOW: &str = "viewer";
/// The tray flyout.
const TRAY_POPUP_WINDOW: &str = "tray_popup";

const APP_TITLE: &str = "Photos for Proton";

/// Show a window the frontend has finished painting, and put it in front.
///
/// Both real windows ship hidden so an empty transparent frame is never seen, and this
/// is what ends that. It is a command rather than `show()` from the renderer for the
/// foreground: Windows refuses `SetForegroundWindow` to a process that is not the
/// active one, which is exactly the case for a double-click in Explorer reaching an
/// app that was already running, and only the host can lift that.
/// True while this launch is one nobody watched happen: started by Windows at login,
/// with the tray as the whole of its presence until the app is actually asked for.
static BACKGROUND_LAUNCH: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn background_launch() -> bool {
    BACKGROUND_LAUNCH.load(std::sync::atomic::Ordering::Relaxed)
}

/// Whether the main window's page has done what it does by itself at startup: put the
/// saved session back, or found it needs the user (a sign-in, the lock screen), and when
/// signed in, read the timeline and started the Explorer fill. Until then the page must
/// not be suspended: a suspended page runs nothing, so a start in the tray, or a window
/// closed while it was still restoring, left the session unrestored and the Explorer
/// folder empty until the window was opened again.
static PAGE_SETTLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// A suspend asked for before the page settled, carried out once it has.
#[cfg_attr(not(windows), allow(dead_code))]
static SUSPEND_WAITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// What a request to suspend the main window's page does.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
enum SuspendNow {
    /// On screen: never.
    No,
    /// Hidden and settled.
    Now,
    /// Hidden, still at its startup work: once it settles.
    Later,
}

#[cfg_attr(not(windows), allow(dead_code))]
fn suspend_decision(visible: bool, settled: bool) -> SuspendNow {
    match (visible, settled) {
        (true, _) => SuspendNow::No,
        (false, true) => SuspendNow::Now,
        (false, false) => SuspendNow::Later,
    }
}

/// The session went with a replaced sidecar, and only the page puts it back. A page
/// suspended in the tray would not hear of it, so it is woken, kept off screen, and
/// suspended again once it has settled.
fn wake_to_restore(app: &AppHandle) {
    PAGE_SETTLED.store(false, std::sync::atomic::Ordering::Relaxed);
    #[cfg(windows)]
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        if !w.is_visible().unwrap_or(false) {
            SUSPEND_WAITING.store(true, std::sync::atomic::Ordering::Relaxed);
            webview_power::resume(app);
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// The page has settled (see `PAGE_SETTLED`). A suspend that waited for it runs now.
#[tauri::command]
fn page_settled(app: AppHandle) {
    PAGE_SETTLED.store(true, std::sync::atomic::Ordering::Relaxed);
    #[cfg(windows)]
    if SUSPEND_WAITING.swap(false, std::sync::atomic::Ordering::Relaxed) {
        webview_power::suspend(&app);
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// A line from the page, which until now could not reach the log at all.
///
/// The frontend's only trace was accidental: an RPC that happened to take over a
/// second. So a startup that failed before its first call left the file saying
/// nothing, and an empty window and a healthy one looked identical in it.
///
/// Capped and scrubbed like every other line. This is the one input to the log that
/// comes from the page, and a page can be handed an error of any length.
#[tauri::command]
fn log_note(app: AppHandle, message: String) {
    let short: String = message.chars().take(400).collect();
    note(&app, &format!("[ui] {short}"));
}

/// Whether a screen's name may go into the log: a short word of lowercase letters, digits
/// and `_`, as the window names its screens. Nothing a photo, album or person is called fits.
fn screen_name_ok(screen: &str) -> bool {
    !screen.is_empty()
        && screen.len() <= 40
        && screen.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// The log line for the screen the window shows: only with Detailed logging on, and only a screen's name.
fn screen_line(detailed: bool, screen: &str) -> Option<String> {
    (detailed && screen_name_ok(screen)).then(|| format!("[screen] {screen}"))
}

/// Which screen the window shows, written into the log as it changes with Detailed logging
/// on, so a profile run (tools/pfp_profile.py) can say what the app was doing when it measured.
#[tauri::command]
fn screen_note(app: AppHandle, screen: String) {
    if let Some(line) = screen_line(resource_log::detailed(), &screen) {
        note(&app, &line);
    }
}

/// The Detailed logging setting, for what the host itself writes with it on.
#[tauri::command]
fn diag_set_detailed(app: AppHandle, on: bool) {
    resource_log::set_detailed(&app, on);
}

/// The current start-with-Windows preference, for the Settings toggle.
#[tauri::command]
fn launch_at_login() -> bool {
    autostart::enabled()
}

/// Set it. The one failure worth reporting is being unable to write the entry, since
/// a switch that flips back on its own is worse than one that says why it did not.
///
/// Async: on Linux the answer comes from the desktop's portal, which may first ask the
/// user, and the window must not freeze while it does.
#[tauri::command]
async fn set_launch_at_login(enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || autostart::set(enabled))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn reveal_window(window: tauri::WebviewWindow) {
    // The app's window builds and paints on a background launch exactly as it always
    // does, and asks to be shown at the end of it. Refusing here rather than skipping
    // the build is what makes opening it from the tray instant: the renderer is warm
    // and the first frame is already drawn, so there is nothing left to wait for.
    if window.label() == MAIN_WINDOW && background_launch() {
        // Painted, and staying off screen. Without this the renderer would hold its
        // couple of hundred megabytes from login until the window was first opened
        // and closed again, which is the opposite of what starting quietly is for.
        // Closing to the tray suspends for the same reason; this is the one way into
        // that state that never passes through a close.
        #[cfg(windows)]
        {
            let app = window.app_handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if background_launch() {
                    webview_power::suspend(&app);
                }
            });
        }
        return;
    }
    show_main_or_viewer(&window);
    let _ = window.unminimize();
    force_foreground(&window);
}

/// Put a window on screen, with its renderer awake.
///
/// The two halves belong together. The main window's renderer can be suspended while
/// the window is hidden, and a path that shows the window without resuming it puts a
/// live frame on screen over a renderer that was told it is invisible, which leaves
/// the app as an empty transparent pane. Every show goes through here, so the two
/// cannot come apart. Resuming something that was never suspended is a no-op.
fn show_main_or_viewer(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if window.label() == MAIN_WINDOW {
        SUSPEND_WAITING.store(false, std::sync::atomic::Ordering::Relaxed);
        webview_power::resume(window.app_handle());
    }
    let _ = window.show();
    if window.label() == MAIN_WINDOW {
        backup_window_shown(window.app_handle(), true);
    }
}

/// Show `window` if the frontend never got as far as asking.
///
/// A window that stays hidden because its renderer failed is indistinguishable from
/// the app not having started, and for the viewer it is worse: a double-click would
/// produce nothing at all, with no tray icon to explain it.
fn reveal_safety_net(window: tauri::WebviewWindow) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        // Hidden on purpose is not the failure this catches. Rechecked here rather
        // than skipped at the call, because the app can be asked for during the wait.
        if window.label() == MAIN_WINDOW && background_launch() {
            return;
        }
        if !window.is_visible().unwrap_or(false) {
            show_main_or_viewer(&window);
        }
    });
}

/// The frame of the app's own windows. On Windows they are opaque, and the system rounds
/// their corners and draws their shadow: a transparent window is left see-through for a
/// frame wherever a resize uncovers it, before the page catches up, which is the flicker
/// a drag on its edge showed. The colour fills that strip instead, the dark frame the page
/// paints (the page sets it to its theme's as soon as it runs). Elsewhere the page draws
/// the rounded window itself on a transparent one.
fn framed<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    #[cfg(windows)]
    {
        builder
            .transparent(false)
            .shadow(true)
            .background_color(tauri::window::Color(25, 25, 27, 255))
    }
    #[cfg(not(windows))]
    {
        builder.transparent(true)
    }
}

/// The app's own window. Built rather than declared so it exists only once the app
/// itself has been asked for.
fn build_main_window(app: &AppHandle) -> tauri::Result<()> {
    let builder = tauri::WebviewWindowBuilder::new(app, MAIN_WINDOW, tauri::WebviewUrl::default())
        .title(APP_TITLE)
        .inner_size(1100.0, 720.0)
        .min_inner_size(720.0, 500.0)
        .resizable(true)
        .general_autofill_enabled(false)
        .visible(false);
    #[cfg(not(target_os = "macos"))]
    let builder = framed(builder.decorations(false));
    // A Mac keeps its own window frame and traffic lights, drawn over the page's top strip
    // and centred on its 48 points. The page leaves them room and hides its own buttons.
    #[cfg(target_os = "macos")]
    let builder = builder
        .decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(18.0, 22.0))
        .transparent(false)
        .background_color(tauri::window::Color(25, 25, 27, 255));
    let main = builder.build()?;
    window_place::apply(app, &main, (1100.0, 720.0));
    // A stale Windows icon cache could otherwise leave the old taskbar icon.
    if let Some(icon) = app.default_window_icon().cloned() {
        let _ = main.set_icon(icon);
    }
    reveal_safety_net(main);
    Ok(())
}

/// The window one file is shown in, created on the first request for one and reused
/// for every request after it.
///
/// Reused rather than multiplied on purpose. A window here is a WebView2 renderer,
/// which is the same couple of hundred megabytes the app goes out of its way to
/// suspend while it sits in the tray, and a viewer per double-click would hand a user
/// browsing a folder a screen full of them. One window that follows the file being
/// asked for is also what the taskbar reads as "the photo viewer", rather than a
/// growing row of identical entries.
pub(crate) fn show_viewer_window(app: &AppHandle) {
    if let Some(existing) = app.get_webview_window(VIEWER_WINDOW) {
        let _ = existing.show();
        let _ = existing.unminimize();
        force_foreground(&existing);
        return;
    }
    let built = framed(
        tauri::WebviewWindowBuilder::new(app, VIEWER_WINDOW, tauri::WebviewUrl::default())
            .title(APP_TITLE)
            .inner_size(1000.0, 700.0)
            .min_inner_size(480.0, 360.0)
            .decorations(false)
            .resizable(true)
            .general_autofill_enabled(false)
            .visible(false)
            .center(),
    )
    .build();
    match built {
        Ok(viewer) => {
            if let Some(icon) = app.default_window_icon().cloned() {
                let _ = viewer.set_icon(icon);
            }
            reveal_safety_net(viewer);
        }
        // Deliberately no path in the message: the file is the user's business.
        Err(e) => note(app, &format!("[viewer] window creation failed: {e}")),
    }
}

/// Everything the app itself needs and a viewer does not: its window, the tray, and
/// the background services.
///
/// Once, whichever way it is reached. The mount registration and the sync-engine
/// connection are per-process, and a second window under the same label would fail
/// the build.
fn ensure_app_started(app: &AppHandle) {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        if let Err(e) = build_main_window(app) {
            note(app, &format!("[host] main window creation failed: {e}"));
        }
        // No dependable system tray on the Linux target: GNOME shows no legacy tray icon,
        // so the app runs as a plain window there and its close is a real quit (below),
        // rather than a hide to a tray that would not be there to bring it back. A Mac has
        // its menu bar for the same icon.
        #[cfg(any(windows, target_os = "macos"))]
        {
            if let Err(e) = build_tray(app) {
                note(app, &format!("[host] tray creation failed: {e}"));
            }
            if let Err(e) = build_tray_popup(app) {
                note(app, &format!("[host] tray popup creation failed: {e}"));
            }
        }
        start_background_services(app);
    });
}

/// Suspend / resume the main window's WebView2 so it does not hold its full renderer
/// memory (~200 MB) while the app is only in the tray. Suspending keeps all page
/// state; the view resumes instantly on show. Best-effort: any failure just leaves the
/// memory as-is. Windows-only (WebView2); a no-op elsewhere.
#[cfg(windows)]
mod webview_power {
    use tauri::{AppHandle, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2TrySuspendCompletedHandler, ICoreWebView2TrySuspendCompletedHandler_Impl,
        ICoreWebView2_3,
    };
    use windows_core::{implement, Interface, BOOL, HRESULT};

    // TrySuspend requires a completion handler; we do not need its result.
    #[implement(ICoreWebView2TrySuspendCompletedHandler)]
    struct SuspendDone;

    impl ICoreWebView2TrySuspendCompletedHandler_Impl for SuspendDone_Impl {
        fn Invoke(&self, _errorcode: HRESULT, _result: BOOL) -> windows_core::Result<()> {
            Ok(())
        }
    }

    pub fn suspend(app: &AppHandle) {
        let Some(w) = app.get_webview_window(super::MAIN_WINDOW) else {
            return;
        };
        // Never on a window that is on screen. Suspending hides the renderer inside a
        // frame that stays where it is, and this window is frameless and transparent,
        // so the result is not a blank page but an empty sheet of glass with no way
        // back: nothing that shows the window afterwards would resume it.
        //
        // The check lives here rather than at each caller because it has to hold for
        // all of them at once. Both callers decide to suspend on a timer, and the
        // window can be asked for in the moment between that decision and this call.
        let settled = super::PAGE_SETTLED.load(std::sync::atomic::Ordering::Relaxed);
        match super::suspend_decision(w.is_visible().unwrap_or(false), settled) {
            super::SuspendNow::No => return,
            super::SuspendNow::Later => {
                super::SUSPEND_WAITING.store(true, std::sync::atomic::Ordering::Relaxed);
                super::note(app, "[host] page suspend held until it settles");
                return;
            }
            super::SuspendNow::Now => super::note(app, "[host] page suspended in the tray"),
        }
        let _ = w.with_webview(|webview| unsafe {
            let controller = webview.controller();
            let _ = controller.SetIsVisible(false); // required before a suspend
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
                    let handler: ICoreWebView2TrySuspendCompletedHandler = SuspendDone.into();
                    let _ = core3.TrySuspend(&handler);
                }
            }
        });
    }

    pub fn resume(app: &AppHandle) {
        let Some(w) = app.get_webview_window(super::MAIN_WINDOW) else {
            return;
        };
        let _ = w.with_webview(|webview| unsafe {
            let controller = webview.controller();
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
                    let _ = core3.Resume();
                }
            }
            let _ = controller.SetIsVisible(true);
        });
    }
}

/// The app itself has been asked for: from the tray, from a second launch that named
/// no file, or from the viewer's offer to sign in.
///
/// One path for all three, because all three mean the same thing. A launch that only
/// had a file to show skipped the app's window, its tray and its services, so the
/// first of these has to build them before there is anything to bring back; the rest
/// find them already there and only raise the window.
fn show_main_window(app: &AppHandle) {
    local_file::app_taken_over(app);
    // The app has now been asked for, so a launch that began in the tray stops being
    // one. Cleared before anything else here: what follows may build the window, and
    // that window asks to be shown the moment it has painted.
    BACKGROUND_LAUNCH.store(false, std::sync::atomic::Ordering::Relaxed);
    // Read before, not after: whether the window was already there is what decides who
    // shows it, and `ensure_app_started` is what makes the answer stop being no.
    let existing = app.get_webview_window(MAIN_WINDOW);
    ensure_app_started(app);
    // One that had to be built reveals itself once its first frame is painted, exactly
    // as it does on an ordinary launch. Showing it from here would put the empty
    // transparent frame on screen that shipping it hidden exists to avoid.
    let Some(w) = existing else {
        return;
    };
    show_main_or_viewer(&w);
    let _ = w.unminimize();
    force_foreground(&w);
}

/// System-tray icon so the app keeps running in the background once its window
/// is closed. Either mouse button shows our own rounded popup (a real frameless
/// window, not the OS menu) near the cursor — with the account, live sync status,
/// a "Sync now" action, and Open / Sign out / Quit. On a Mac the icon sits in the
/// menu bar and the popup opens under it.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    // A Mac draws a template image in the menu bar's own colour, light or dark.
    #[cfg(target_os = "macos")]
    let icon = Some(tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png"))?);
    #[cfg(not(target_os = "macos"))]
    let icon = app.default_window_icon().cloned();
    let Some(icon) = icon else {
        return Ok(());
    };

    TrayIconBuilder::with_id("main")
        .icon(icon)
        .icon_as_template(cfg!(target_os = "macos"))
        .tooltip("Photos for Proton")
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                // Both buttons open our own rounded popup (account, sync status, and
                // Open / Sign out / Quit). "Open" in the popup brings the window back.
                TrayIconEvent::Click {
                    button: MouseButton::Left | MouseButton::Right,
                    button_state: MouseButtonState::Up,
                    rect,
                    ..
                } => show_tray_popup(app, rect),
                _ => {}
            }
        })
        .build(app)?;
    Ok(())
}

/// A frameless, transparent popup styled like the app (rounded corners). It
/// loads the frontend, which renders the tray menu when it sees this window's
/// label. Created hidden alongside the app's own window; shown on a tray click.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
fn build_tray_popup(app: &AppHandle) -> tauri::Result<()> {
    let popup =
        tauri::WebviewWindowBuilder::new(app, TRAY_POPUP_WINDOW, tauri::WebviewUrl::default())
            .title("")
            .inner_size(320.0, TRAY_POPUP_HEIGHT)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible(false)
            .build()?;

    // Dismiss on click-outside.
    let handle = app.clone();
    popup.on_window_event(move |event| {
        if let tauri::WindowEvent::Focused(false) = event {
            if tray_popup_just_shown() {
                return;
            }
            if let Some(w) = handle.get_webview_window(TRAY_POPUP_WINDOW) {
                let _ = w.hide();
            }
        }
    });
    Ok(())
}

/// Force a window to the foreground. Windows blocks `SetForegroundWindow` when the
/// calling app is not the active one, so `set_focus` alone leaves a window shown but
/// behind whatever the user was in: the tray popup would not dismiss on the first
/// click outside, and a viewer opened from Explorer would come up behind Explorer.
/// Briefly attaching this app's input thread to the current foreground thread lifts
/// that restriction, and the focus can then be taken.
#[cfg(windows)]
fn force_foreground(window: &tauri::WebviewWindow) {
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    unsafe {
        let fg_thread = GetWindowThreadProcessId(GetForegroundWindow(), None);
        let our_thread = GetCurrentThreadId();
        let attached = fg_thread != 0 && fg_thread != our_thread;
        if attached {
            let _ = AttachThreadInput(our_thread, fg_thread, true);
        }
        let _ = SetForegroundWindow(hwnd);
        let _ = SetFocus(Some(hwnd));
        if attached {
            let _ = AttachThreadInput(our_thread, fg_thread, false);
        }
    }
}

#[cfg(not(windows))]
fn force_foreground(window: &tauri::WebviewWindow) {
    let _ = window.set_focus();
}

/// Natively show the window. The dismiss hook hides it with `ShowWindow(SW_HIDE)`,
/// which bypasses Tauri, so Tauri still believes the window is visible and its own
/// `show()` becomes a no-op on the next open. A native `SW_SHOW` re-shows it
/// regardless of that stale state.
#[cfg(windows)]
fn native_show(window: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOW};
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOW);
        }
    }
}

#[cfg(not(windows))]
#[cfg_attr(not(windows), allow(dead_code))]
fn native_show(_window: &tauri::WebviewWindow) {}

/// The popup's height. The Mac's has no Explorer sync rows, so it is shorter.
#[cfg(not(target_os = "macos"))]
const TRAY_POPUP_HEIGHT: f64 = 436.0;
#[cfg(target_os = "macos")]
const TRAY_POPUP_HEIGHT: f64 = 372.0;

/// Anchor the popup bottom-right, above the taskbar, like a standard tray flyout (on a
/// Mac, under the menu bar icon), then tell it to refresh its account data (it was
/// created before sign-in).
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
fn show_tray_popup(app: &AppHandle, icon: tauri::Rect) {
    let Some(w) = app.get_webview_window(TRAY_POPUP_WINDOW) else {
        return;
    };
    TRAY_POPUP_SHOWN_AT.store(now_ms(), std::sync::atomic::Ordering::SeqCst);
    let size = w.outer_size().unwrap_or(tauri::PhysicalSize::new(320, TRAY_POPUP_HEIGHT as u32));
    #[cfg(target_os = "macos")]
    place_under_menu_bar_icon(&w, icon, size);
    #[cfg(not(target_os = "macos"))]
    let _ = icon;
    #[cfg(not(target_os = "macos"))]
    if let Ok(Some(monitor)) = w.primary_monitor() {
        let ms = monitor.size();
        let taskbar = (48.0 * monitor.scale_factor()) as i32;
        let margin = (10.0 * monitor.scale_factor()) as i32;
        let x = (ms.width as i32 - size.width as i32 - margin).max(margin);
        let y = (ms.height as i32 - size.height as i32 - taskbar - margin).max(margin);
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
    let _ = w.show();
    native_show(&w);
    force_foreground(&w);
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        tray_dismiss::install(hwnd);
    }
    let _ = w.emit("tray-shown", ());
}

static TRAY_POPUP_SHOWN_AT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The taskbar takes the focus back just after a tray click, so a blur this soon after showing is not the user leaving.
fn tray_popup_just_shown() -> bool {
    now_ms().saturating_sub(TRAY_POPUP_SHOWN_AT.load(std::sync::atomic::Ordering::SeqCst)) < 700
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Centres the popup under the menu bar icon, kept on the display the icon is on.
#[cfg(target_os = "macos")]
fn place_under_menu_bar_icon(w: &tauri::WebviewWindow, icon: tauri::Rect, size: tauri::PhysicalSize<u32>) {
    let scale = w.scale_factor().unwrap_or(1.0);
    let at = icon.position.to_physical::<f64>(scale);
    let icon_size = icon.size.to_physical::<f64>(scale);
    let mut x = at.x + icon_size.width / 2.0 - size.width as f64 / 2.0;
    let y = at.y + icon_size.height;
    let display = w.available_monitors().unwrap_or_default().into_iter().find(|m| {
        let (p, s) = (m.position(), m.size());
        let (left, top) = (p.x as f64, p.y as f64);
        at.x >= left && at.x < left + s.width as f64 && at.y >= top && at.y < top + s.height as f64
    });
    if let Some(m) = display {
        let left = m.position().x as f64;
        let right = left + m.size().width as f64 - size.width as f64;
        x = x.min(right).max(left);
    }
    let _ = w.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// The id of the Mac app menu's Quit, which asks before it cuts an upload short.
#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "quit";

/// Whether an upload or an import is under way, from the sidecar's `uploadStatus`: quitting
/// would cut it off. An import waiting for its owner (ready, or in review) is not.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn upload_busy(status: &serde_json::Value) -> bool {
    status.get("running").and_then(|v| v.as_bool()) == Some(true)
        || matches!(
            status.pointer("/importing/phase").and_then(|v| v.as_str()),
            Some("unpacking" | "downloading" | "planning")
        )
}

/// The Quit of the tray popup, the account menu and, on a Mac, the app menu and Cmd+Q. On a Mac
/// an upload or import still running is not cut off unasked: the window comes forward and asks
/// first. Elsewhere it quits at once.
#[tauri::command]
fn request_quit(app: AppHandle) {
    #[cfg(target_os = "macos")]
    std::thread::spawn(move || {
        let busy = sidecar_rpc(&app, "uploadStatus", serde_json::json!({})).is_ok_and(|s| upload_busy(&s));
        if !busy {
            app.exit(0);
            return;
        }
        let asking = app.clone();
        let _ = app.run_on_main_thread(move || {
            show_main_window(&asking);
            let _ = asking.emit_to(MAIN_WINDOW, "quit-requested", ());
        });
    });
    #[cfg(not(target_os = "macos"))]
    app.exit(0);
}

/// The Mac's standard app menu, with its Quit (and Cmd+Q) going through `request_quit`: the
/// system's own Quit ends the app at once, upload or not.
#[cfg(target_os = "macos")]
fn mac_app_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(own)) = menu.items()?.into_iter().next() {
        let items = own.items()?;
        if let Some(MenuItemKind::Predefined(quit)) = items.last() {
            let label = quit.text()?;
            own.remove_at(items.len() - 1)?;
            own.append(&MenuItem::with_id(app, QUIT_MENU_ID, label, true, Some("CmdOrCtrl+Q"))?)?;
        }
    }
    Ok(menu)
}

/// Relaunch the app (used to apply the "show in File Explorer" toggle, which mounts
/// or unmounts the sync root at startup).
#[tauri::command]
fn restart_app(app: AppHandle) {
    app.restart();
}

/// The Explorer "Proton Photos" mount: the nav-pane entry, and the cloud placeholders
/// that hydrate on open. Opt-in through the installer checkbox and the Settings toggle,
/// default on. Best-effort and non-blocking; any failure leaves an ordinary folder.
///
/// Reached only through `ensure_app_started`, which is what guarantees the once: the
/// registration and the sync engine connection are per-process, and connecting a second
/// time would leave two.
fn start_background_services(app: &AppHandle) {
    // Linux: the file-manager drive, on the same terms (see files_drive.rs).
    #[cfg(target_os = "linux")]
    files_drive::start(app);
    // Linux: tell the desktop from the start, not only at the first close, that the app
    // runs in the background, so it is listed among the background apps as soon as its
    // window goes, and with a line saying why.
    #[cfg(target_os = "linux")]
    if autostart::keep_running() {
        let app = app.clone();
        std::thread::spawn(move || {
            let (_, _, status) = background_texts(&files_drive::app_language(&app));
            autostart::declare_background(status);
        });
    }
    // An uninstall that stopped part way can leave its flag behind; a starting app is
    // never being uninstalled.
    cloud_mount::clear_detaching();
    // Copies taken off a camera for an upload in an earlier run are no longer in use.
    device_pick::clear_staging();
    if cloud_mount::show_in_explorer_enabled() {
        cloud_mount::ensure_folder();
        cloud_mount::mount(app.clone());
        cloud_mount::watch_drive(app.clone());
    } else {
        // Opted out: remove the registration so the nav-pane entry is gone.
        cloud_mount::unmount(app.clone());
    }
}

/// The app itself has been asked for from the viewer, which is where signing in to
/// upload the open file leads. Everything a viewer launch deliberately skipped happens
/// here, so that one path reaches a working app rather than a half-started one.
///
/// The viewer window is left alone. It is its own window now, the file in it is what
/// the sign-in was for, and closing it would take away the thing the user is signing in
/// about.
#[tauri::command]
fn enter_app(app: AppHandle) {
    show_main_window(&app);
}

/// Launch the freshly downloaded installer in update mode (it replaces this install
/// in place and relaunches the app), then quit so the running files unlock. The
/// installer runs from TEMP and breaks away from any job so it survives our exit.
#[tauri::command]
fn run_updater(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        // The one path the sidecar writes a hash-verified installer to, computed
        // here rather than taken as an argument: executing a path the renderer
        // chose would hand any injected script arbitrary code execution, and the
        // CSP that otherwise contains the renderer cannot reach this far.
        let path = std::env::temp_dir().join("pfp-update.exe");
        if !path.is_file() {
            note(&app, "[update] no verified installer staged, not launching");
            return Err("no installer staged".into());
        }
        // Held from before the check until the installer has been started, so the file
        // checked below is the file that runs: while this handle lives it cannot be
        // written, renamed or deleted, and the check reads it through this same handle.
        let held = match file_hold::hold(&path) {
            Ok(file) => file,
            Err(e) => {
                note(&app, &format!("[update] installer refused: {e}"));
                return Err(e);
            }
        };
        // Checked here, by the process that runs it, right before it runs: signed with
        // the update key and newer than this app, or it is deleted and not run.
        let signature = std::env::temp_dir().join("pfp-update.exe.minisig");
        if let Err(e) = update_sig::verify_installer(&held, &signature, &app.package_info().version) {
            note(&app, &format!("[update] installer refused: {e}"));
            // Let go first: the hold denies the delete.
            drop(held);
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::remove_file(&signature);
            return Err(e);
        }
        let spawn = |flags: u32| {
            std::process::Command::new(&path)
                .arg("--update")
                .current_dir(std::env::temp_dir())
                .creation_flags(flags)
                .spawn()
        };
        if let Err(e) = spawn(DETACHED_PROCESS | CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB)
            .or_else(|_| spawn(DETACHED_PROCESS | CREATE_NO_WINDOW))
        {
            // The Windows error number only: it tells a blocked file (an antivirus) from a
            // missing one, and carries no path.
            note(
                &app,
                &format!("[update] could not launch the installer (os error {})", e.raw_os_error().unwrap_or(-1)),
            );
            return Err("could not launch the installer".into());
        }
        // Released only once the process exists: by then its image is mapped from the file,
        // and a file mapped as a running image cannot be written either.
        drop(held);
    }
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn hide_tray_popup(app: AppHandle, blur: Option<bool>) {
    if blur == Some(true) && tray_popup_just_shown() {
        return;
    }
    #[cfg(windows)]
    tray_dismiss::uninstall();
    if let Some(w) = app.get_webview_window(TRAY_POPUP_WINDOW) {
        let _ = w.hide();
    }
}

#[tauri::command]
fn open_main_from_tray(app: AppHandle) {
    #[cfg(windows)]
    tray_dismiss::uninstall();
    if let Some(w) = app.get_webview_window(TRAY_POPUP_WINDOW) {
        let _ = w.hide();
    }
    show_main_window(&app);
}

/// True when Explorer offers this app for EVERY photo and video type it claims, false
/// otherwise, read out of the registry rather than remembered.
///
/// The one boolean stands for the whole registration, and it means all of it, not part
/// of it: a registration that lost some of its types reads false, which is the reading
/// the user can act on, since switching on rewrites the lot. The reasoning is in
/// `file_assoc::registration_is_complete`, and it is worth reading before this is
/// loosened, because false over a partial registration is a deliberate choice and not
/// an oversight.
#[tauri::command]
fn file_association_enabled() -> bool {
    file_assoc::is_registered()
}

/// Turn the "Open with" offer on or off.
///
/// Safe to call again in either direction, and switching on is a full repair rather
/// than a top-up: it writes every key and value the current list names whatever was
/// already there, so a registration left uneven by a failed write, by a hand-edited
/// registry, or by an older build that claimed fewer types comes out whole. Switching
/// off twice finds nothing left the second time. Explorer is told either way, so the
/// change reaches the context menu without a sign-out.
#[tauri::command]
fn set_file_association(enabled: bool) -> Result<(), String> {
    if enabled {
        // The app registers ITSELF. Reading an install location back out of the
        // registry would be a guess, and a wrong one for a copy that has been moved.
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        file_assoc::register(&exe)?;
    } else {
        file_assoc::unregister();
    }
    // The switch reports the registry, so the command owes the caller a registry that
    // agrees before it returns. Removal is best-effort key by key on purpose, since one
    // locked key belonging to another app must not abort the rest, which leaves this as
    // the only place a switch-off that did not take can be caught.
    if file_assoc::is_registered() != enabled {
        return Err("the file association did not change".into());
    }
    Ok(())
}

/// The Windows Settings page where a default handler is chosen, documented by Microsoft
/// as part of the `ms-settings:` URI scheme.
///
/// Windows 11 also accepts a `?registeredAppUser=` parameter that opens one app's own
/// page, which would be the better destination. It is deliberately not sent: the name
/// it resolves is a value under `HKCU\Software\RegisteredApplications`, a Default
/// Programs registration neither this app nor its installer writes. Windows answers a
/// name it cannot resolve with this same page, so the parameter would buy nothing while
/// claiming a registration that is not there.
#[cfg(windows)]
const DEFAULT_APPS_PAGE: &str = "ms-settings:defaultapps";

/// A NUL-terminated UTF-16 buffer for a Win32 string pointer. The terminator is the
/// point of it: the call receives a bare pointer and has nothing else to tell it where
/// the string ends.
#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Hand a URI to the shell, the way a double-click would. `ShellExecuteW` reports
/// success as an `HINSTANCE` above 32, which is the whole of what it says.
#[cfg(windows)]
fn shell_open(target: &str) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let target = wide(target);
    // A null verb is the default one, which for a URI scheme is what opens it.
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    result.0 as isize > 32
}

/// Take the user to where a default handler is chosen.
///
/// Being OFFERED for a type and being the one that OPENS it are different things, and
/// only the first is this app's to set. Windows seals the default behind a hash it
/// verifies and blocks a program from writing its own, by design and against malware,
/// so pointing the user at the surface where the choice is theirs is the whole of the
/// honest help available here.
#[tauri::command]
fn open_default_apps() -> Result<(), String> {
    #[cfg(windows)]
    {
        if shell_open(DEFAULT_APPS_PAGE) {
            return Ok(());
        }
        // Reached only where the `ms-settings:` scheme has no handler at all, which is
        // to say a Windows without the Settings app. The Control Panel page is the
        // older surface for the same choice and is what such a machine still has.
        if std::process::Command::new("control.exe")
            .args(["/name", "Microsoft.DefaultPrograms"])
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        Err("could not open the Windows default apps settings".into())
    }
    #[cfg(not(windows))]
    Err("choosing a default app is a Windows setting".into())
}

/// The start of every link a browser sign-in opens: Proton's own sign-in page.
const SIGN_IN_PREFIX: &str = "https://account.proton.me/desktop/login?app=drive&pv=3#payload=";

/// Whether `url` is a browser sign-in link and nothing else: Proton's page, with a
/// payload of the characters URL encoding leaves, so the shell is handed no other
/// address, scheme or argument whatever the renderer asks for.
fn is_sign_in_url(url: &str) -> bool {
    let Some(payload) = url.strip_prefix(SIGN_IN_PREFIX) else {
        return false;
    };
    !payload.is_empty()
        && payload.len() <= 512
        && payload.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'%' | b'-' | b'_' | b'.'))
}

/// Opens Proton's sign-in page in the default browser, for a sign-in through it.
#[tauri::command]
fn open_sign_in_page(url: String) -> Result<(), String> {
    if !is_sign_in_url(&url) {
        return Err("not a Proton sign-in link".into());
    }
    #[cfg(windows)]
    {
        if shell_open(&url) {
            return Ok(());
        }
        Err("could not open the browser".into())
    }
    // xdg-open, which inside the Flatpak sandbox is the desktop's open-URI portal.
    #[cfg(not(windows))]
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| "could not open the browser".into())
}

/// Whether `url` is a web page a file in the viewer may link to: http or https, a host of
/// plain name characters, and nothing a URL would carry escaped, so the shell is handed no
/// other scheme, no user name before the host and no quote or space to split an argument on.
fn is_web_link(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")) else {
        return false;
    };
    let host = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    url.len() <= 2048
        && !host.is_empty()
        && !host.starts_with(['.', '-', ':'])
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
        && url
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'\\' | b'<' | b'>' | b'`' | b'^' | b'{' | b'}' | b'|'))
}

/// Whether `url` is a bare `mailto:` with one plain address and nothing after it: a query
/// can ask some mail clients to attach a local file.
fn is_mail_link(url: &str) -> bool {
    let Some(address) = url.strip_prefix("mailto:") else {
        return false;
    };
    let Some((local, domain)) = address.split_once('@') else {
        return false;
    };
    let labels: Vec<&str> = domain.split('.').collect();
    address.len() <= 254
        && !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'+' | b'-'))
        && labels.len() >= 2
        && labels.iter().all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

/// Opens a link from a file in the viewer (a document's link, a Proton Docs file, a bare mail address) in its default app.
#[tauri::command]
fn open_web_link(url: String) -> Result<(), String> {
    if !is_web_link(&url) && !is_mail_link(&url) {
        return Err("not a web link".into());
    }
    #[cfg(windows)]
    {
        if shell_open(&url) {
            return Ok(());
        }
        Err("could not open the browser".into())
    }
    #[cfg(not(windows))]
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| "could not open the browser".into())
}

#[cfg(test)]
mod web_link_tests {
    use super::is_web_link;

    #[test]
    fn a_web_page_and_a_proton_docs_file_are_links() {
        assert!(is_web_link("https://example.com"));
        assert!(is_web_link("http://example.com/a/b?c=d&e=%20f#top"));
        assert!(is_web_link("https://docs.proton.me/doc?type=doc&mode=open&volumeId=abc-_=&linkId=xyz-_="));
        assert!(is_web_link("https://[::1]:8080/x"));
    }

    #[test]
    fn another_scheme_is_not() {
        for url in [
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ms-settings:",
            "mailto:a@b.c",
            "HTTPS://example.com",
            "//example.com",
            "example.com",
        ] {
            assert!(!is_web_link(url), "{url}");
        }
    }

    #[test]
    fn a_link_with_a_user_name_space_quote_or_no_host_is_not() {
        for url in [
            "https://user@example.com/",
            "https://example.com/a b",
            "https://example.com/\"x",
            "https://example.com/\\share",
            "https://",
            "https:///path",
            "https://-x.com",
            "https://example.com/\u{e9}",
        ] {
            assert!(!is_web_link(url), "{url}");
        }
        assert!(!is_web_link(&format!("https://example.com/{}", "a".repeat(2100))));
    }
}

#[cfg(test)]
mod mail_link_tests {
    use super::is_mail_link;

    #[test]
    fn a_bare_address_is_a_mail_link() {
        assert!(is_mail_link("mailto:support@photosforproton.eu"));
        assert!(is_mail_link("mailto:first.last+tag_x-y@mail.example-host.co.uk"));
    }

    #[test]
    fn a_query_more_addresses_or_odd_characters_are_not() {
        for url in [
            "mailto:a@b.c?attach=C:/Windows/win.ini",
            "mailto:a@b.c?subject=x",
            "mailto:a@b.c&attachment=x",
            "mailto:a@b.c,c@d.e",
            "mailto:a@b.c;c@d.e",
            "mailto:a@b.c#x",
            "mailto:a%40b@c.d",
            "mailto:\"a b\"@c.d",
            "mailto:a@b@c.d",
            "mailto:a@localhost",
            "mailto:a@[127.0.0.1]",
            "mailto:a@-b.c",
            "mailto:a@b..c",
            "mailto:.a@b.c",
            "mailto:a..b@c.d",
            "mailto:@b.c",
            "mailto:a@",
            "mailto:",
            "MAILTO:a@b.c",
            "mailto: a@b.c",
            "mailto:a@b.c ",
            "mailto:\u{e1}@b.c",
        ] {
            assert!(!is_mail_link(url), "{url}");
        }
        assert!(!is_mail_link(&format!("mailto:{}@b.c", "a".repeat(65))));
    }
}

#[cfg(test)]
mod sign_in_url_tests {
    use super::is_sign_in_url;

    #[test]
    fn a_sign_in_link_is_accepted() {
        assert!(is_sign_in_url(
            "https://account.proton.me/desktop/login?app=drive&pv=3#payload=0%3AABCD1234%3Aa2V5%2Bx%2Fy%3D%3D%3Aexternal-drive"
        ));
    }

    #[test]
    fn anything_else_is_refused() {
        for url in [
            "https://account.proton.me/desktop/login?app=drive&pv=3#payload=",
            "https://evil.example/desktop/login?app=drive&pv=3#payload=0%3AA",
            "https://account.proton.me.evil.example/desktop/login?app=drive&pv=3#payload=0",
            "http://account.proton.me/desktop/login?app=drive&pv=3#payload=0",
            "file:///C:/Windows/System32/calc.exe",
            "https://account.proton.me/desktop/login?app=drive&pv=3#payload=0 /c calc",
            "https://account.proton.me/desktop/login?app=drive&pv=3#payload=0\"&calc",
        ] {
            assert!(!is_sign_in_url(url), "{url}");
        }
    }
}

#[cfg(all(test, windows))]
mod default_apps_tests {
    use super::*;

    /// The buffer reaches Win32 as a bare pointer, so the terminator is the only thing
    /// that says where the string stops. Without it the call reads past the end.
    #[test]
    fn wide_strings_are_nul_terminated() {
        let encoded = wide(DEFAULT_APPS_PAGE);
        assert_eq!(encoded.last(), Some(&0), "no terminator");
        assert_eq!(
            String::from_utf16_lossy(&encoded[..encoded.len() - 1]),
            DEFAULT_APPS_PAGE
        );
        assert_eq!(encoded.iter().filter(|c| **c == 0).count(), 1, "terminated twice");
        // An empty string is still a string, and still has to stop somewhere.
        assert_eq!(wide(""), vec![0]);
    }

    /// The per-app deep link resolves a name under `RegisteredApplications`, and nothing
    /// here writes one. Carrying the parameter would name a registration that does not
    /// exist, and Windows would fall back to this same page anyway.
    #[test]
    fn the_settings_page_claims_no_app_registration() {
        assert!(DEFAULT_APPS_PAGE.starts_with("ms-settings:"), "{DEFAULT_APPS_PAGE}");
        assert!(!DEFAULT_APPS_PAGE.contains("registeredApp"), "{DEFAULT_APPS_PAGE}");
        assert!(!DEFAULT_APPS_PAGE.contains('?'), "{DEFAULT_APPS_PAGE}");
    }
}

#[cfg(test)]
mod capability_tests {
    use super::*;

    /// The capability file, read at compile time so it cannot go stale against the
    /// binary that carries it.
    const CAPABILITY: &str = include_str!("../capabilities/default.json");

    fn capability() -> serde_json::Value {
        serde_json::from_str(CAPABILITY).expect("the capability file is not valid JSON")
    }

    /// The report is written only to a file the host's own dialog handed out, and the page
    /// can no longer open a save dialog of its own to name one.
    #[test]
    fn a_my_files_download_goes_only_into_a_picked_folder() {
        let picked = "C:/Users/x/Downloads/pfp-my-files-test";
        let params = serde_json::json!({ "uids": ["a"], "destDir": picked });
        assert!(saves_into_unpicked_folder("myFilesDownload", &params));
        assert!(saves_into_unpicked_folder("startSaveOriginals", &params));
        assert!(saves_into_unpicked_folder("myFilesDownloadVersion", &params));
        assert!(saves_into_unpicked_folder("myFilesOfflineExport", &params));
        assert!(saves_into_unpicked_folder("myFilesZipSave", &params));
        SAVE_FOLDERS.lock().unwrap().push(picked.to_string());
        assert!(!saves_into_unpicked_folder("myFilesDownload", &params));
        assert!(!saves_into_unpicked_folder("myFilesDownloadVersion", &params));
        assert!(saves_into_unpicked_folder("myFilesDownload", &serde_json::json!({ "destDir": "C:/Windows" })));
        assert!(saves_into_unpicked_folder("myFilesDownloadVersion", &serde_json::json!({ "destDir": "C:/Windows" })));
        assert!(saves_into_unpicked_folder("myFilesOfflineExport", &serde_json::json!({ "destDir": "C:/Windows" })));
        assert!(!saves_into_unpicked_folder("myFilesZipSave", &params));
        assert!(saves_into_unpicked_folder("myFilesZipSave", &serde_json::json!({ "destDir": "C:/Windows" })));
        assert!(!saves_into_unpicked_folder("myFilesBrowse", &serde_json::json!({})));
    }

    #[test]
    fn a_zip_is_saved_only_to_a_file_the_host_picked() {
        let picked = "C:/Users/x/Downloads/pfp-zip-test.zip";
        let params = serde_json::json!({ "uids": ["a"], "destFile": picked });
        assert!(saves_into_unpicked_folder("startSaveZip", &params));
        assert!(saves_into_unpicked_folder("startSaveZip", &serde_json::json!({ "uids": ["a"], "destDir": picked })));
        ZIP_FILES.lock().unwrap().push(picked.to_string());
        assert!(!saves_into_unpicked_folder("startSaveZip", &params));
        assert!(saves_into_unpicked_folder("startSaveZip", &serde_json::json!({ "destFile": "C:/Windows/evil.zip" })));
        assert!(saves_into_unpicked_folder("startSaveOriginals", &serde_json::json!({ "destDir": picked })));
    }

    #[test]
    fn details_are_saved_only_to_a_file_the_host_picked() {
        let picked = "C:/Users/x/Downloads/pfp-details-test.json";
        assert!(!details_file_was_picked(&serde_json::json!({ "path": picked })));
        DETAILS_FILES.lock().unwrap().push(picked.to_string());
        assert!(details_file_was_picked(&serde_json::json!({ "path": picked })));
        assert!(!details_file_was_picked(&serde_json::json!({ "path": "C:/Windows/win.ini" })));
        assert!(!details_file_was_picked(&serde_json::json!({})));
    }

    #[test]
    fn diagnostics_are_saved_only_where_the_host_was_told_to() {
        let picked = "C:/Users/x/Desktop/pfp-diag-test.txt";
        assert!(!diag_file_was_picked(&serde_json::json!({ "path": picked })));
        DIAG_FILES.lock().unwrap().push(picked.to_string());
        assert!(diag_file_was_picked(&serde_json::json!({ "path": picked })));
        assert!(!diag_file_was_picked(&serde_json::json!({ "path": "C:/Windows/win.ini.txt" })));
        assert!(!diag_file_was_picked(&serde_json::json!({})));
        let perms = capability()["permissions"].to_string();
        assert!(!perms.contains("dialog:allow-save"));
    }

    /// A window whose label the capability does not list gets no IPC at all, and the
    /// failure is silent: every call from it is refused, so it comes up as a frame with
    /// a dead page in it rather than as an error anyone sees. Nothing else in the build
    /// ties the two together, so this is what does.
    #[test]
    fn every_window_the_host_builds_is_covered_by_the_capability() {
        let cap = capability();
        let listed: Vec<&str> = cap["windows"]
            .as_array()
            .expect("no windows array")
            .iter()
            .map(|w| w.as_str().expect("a window label is not a string"))
            .collect();
        for label in [MAIN_WINDOW, VIEWER_WINDOW, TRAY_POPUP_WINDOW] {
            assert!(listed.contains(&label), "{label} is not in the capability: {listed:?}");
        }
    }

    /// The renderer drives its own window through these, and `core:window:default`
    /// carries none of them: it is read-only, so each one has to be granted by name.
    /// Dropping any leaves a window that cannot be moved, closed, or named after the
    /// file in it.
    #[test]
    fn the_window_controls_the_renderer_uses_are_granted() {
        let cap = capability();
        let granted: Vec<&str> = cap["permissions"]
            .as_array()
            .expect("no permissions array")
            .iter()
            .filter_map(|p| p.as_str())
            .collect();
        for permission in [
            "core:window:allow-close",
            "core:window:allow-minimize",
            "core:window:allow-toggle-maximize",
            "core:window:allow-start-dragging",
            "core:window:allow-set-title",
        ] {
            assert!(granted.contains(&permission), "{permission} is not granted");
        }
    }

    /// Windows keeps the system frame, so only Linux and macOS may resize a window from the
    /// page's own edges, and only the windows that draw them.
    #[test]
    fn resizing_from_the_page_edges_is_granted_only_outside_windows() {
        let edges: serde_json::Value = serde_json::from_str(include_str!("../capabilities/resize-edges.json"))
            .expect("the resize capability is not valid JSON");
        assert_eq!(edges["platforms"], serde_json::json!(["linux", "macOS"]));
        assert_eq!(edges["windows"], serde_json::json!([MAIN_WINDOW, VIEWER_WINDOW]));
        assert_eq!(edges["permissions"], serde_json::json!(["core:window:allow-start-resize-dragging"]));
        assert!(!capability()["permissions"].to_string().contains("allow-start-resize-dragging"));
    }

    /// The renderer opens a few fixed pages in the browser and nothing else, so that is
    /// all it may open: `opener:default` would let a renderer that has been taken over
    /// open any web address, or reveal any path, on the user's desktop.
    #[test]
    fn the_browser_can_be_sent_only_to_the_apps_own_pages() {
        let cap = capability();
        let permissions = cap["permissions"].as_array().expect("no permissions array");
        assert!(
            !permissions.iter().any(|p| p.as_str().is_some_and(|s| s.starts_with("opener:"))),
            "an unscoped opener permission is granted"
        );
        let scoped = permissions
            .iter()
            .find(|p| p["identifier"] == "opener:allow-open-url")
            .expect("the scoped opener permission is missing");
        for entry in scoped["allow"].as_array().expect("no allow list") {
            let url = entry["url"].as_str().expect("an entry without a url");
            assert!(url.starts_with("https://") && !url.contains('*'), "{url} is not one fixed page");
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Deletes the files the installer set aside (`<name>.pfp-old`) in this install, best-effort: one still held
/// by another process stays for the next start.
fn sweep_update_leftovers() {
    let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())) else {
        return;
    };
    for path in update_leftovers(&dir) {
        let _ = std::fs::remove_file(path);
    }
}

/// The installer's set-aside files under `dir`, skipping the data folder, which holds none.
fn update_leftovers(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                if d == dir && entry.file_name() == "data" {
                    continue;
                }
                todo.push(path);
            } else if path.to_string_lossy().ends_with(".pfp-old") {
                out.push(path);
            }
        }
    }
    out
}

#[cfg(test)]
mod quit_tests {
    use super::upload_busy;
    use serde_json::json;

    #[test]
    fn a_running_upload_or_an_import_at_work_holds_the_quit() {
        assert!(upload_busy(&json!({ "running": true, "total": 3 })));
        for phase in ["unpacking", "downloading", "planning"] {
            assert!(upload_busy(&json!({ "running": false, "importing": { "phase": phase } })), "{phase}");
        }
        // An import waiting for its owner, a finished upload, or no answer at all does not.
        for phase in ["ready", "review"] {
            assert!(!upload_busy(&json!({ "running": false, "importing": { "phase": phase } })), "{phase}");
        }
        assert!(!upload_busy(&json!({ "running": false, "total": 3, "done": 3 })));
        assert!(!upload_busy(&json!(null)));
    }
}

#[cfg(test)]
mod update_leftover_tests {
    use super::update_leftovers;
    use crate::test_path::TestPath;

    #[test]
    fn only_set_aside_files_outside_the_data_folder_are_found() {
        let dir = TestPath::new(std::env::temp_dir().join(format!("pfp-leftovers-{}", std::process::id())));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("resources").join("sidecar")).unwrap();
        std::fs::create_dir_all(dir.join("data")).unwrap();
        for f in ["photosforproton.exe.pfp-old", "photosforproton.exe", "resources/sidecar/x.node.pfp-old", "data/keep.pfp-old"] {
            std::fs::write(dir.join(f), "x").unwrap();
        }
        let mut found: Vec<String> = update_leftovers(&dir)
            .into_iter()
            .map(|p| p.strip_prefix(&dir).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        found.sort();
        assert_eq!(found, vec!["photosforproton.exe.pfp-old", "resources/sidecar/x.node.pfp-old"]);
    }
}

#[cfg(test)]
mod motion_clip_tests {
    use super::{deadline_for, is_motion_still, priority_for, Priority};
    use std::path::Path;

    #[test]
    fn only_a_jpeg_heif_or_avif_still_is_looked_beside_for_a_clip() {
        for ok in ["a.jpg", "b.JPEG", "c.heic", "d.HEIF", "e.hif", "f.AVIF"] {
            assert!(is_motion_still(Path::new(ok)), "{ok}");
        }
        for no in ["a.mov", "b.png", "c", "d.jpg.exe"] {
            assert!(!is_motion_still(Path::new(no)), "{no}");
        }
    }

    #[test]
    fn whole_file_reads_get_the_transfer_deadline() {
        let transfer = deadline_for("getVideo");
        for method in ["localMotionClip", "getMotionClip", "metaInfo", "dateEditInfo"] {
            assert_eq!(deadline_for(method), transfer, "{method}");
        }
        assert_eq!(priority_for("localMotionClip"), priority_for("getMotionClip"));
        assert_eq!(priority_for("videoEditProgress"), Priority::UserAction);
    }
}

pub fn run() {
    // Keep the WebView2 profile inside the app's own data folder so, on an
    // installed build, everything (session, caches, WebView data) lives under the
    // single install folder and the uninstaller wipes it all together.
    #[cfg(windows)]
    if let Some(data) = secure_store::install_data_dir() {
        let webview = data.join("EBWebView");
        let _ = std::fs::create_dir_all(&webview);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview);
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // `--quit` asks the running app to quit the way its own Quit does, so whatever
            // replaces it (an installer, a restart) never has to stop it by force.
            if argv.iter().any(|a| a == "--quit") {
                app.exit(0);
                return;
            }
            // A second launch is one of two things, and they are not the same request.
            // A file goes to the viewer and leaves the app's window exactly as it was,
            // library and all; anything else is the app itself being started again, so
            // that is what comes forward.
            if !local_file::deliver_warm(app, &argv) {
                show_main_window(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage::<SharedSidecar>(Arc::new(SidecarGate::new()))
        .manage(local_file::PendingOpen::default())
        .manage(local_file::ViewerOnlyLaunch::default())
        .manage(local_file::StagedPreview::default())
        .manage(local_file::DecodedOriginal::default())
        .manage(local_folder::FolderListing::default())
        // Asynchronous, so the fetch runs on a blocking thread: the handler goes
        // through the sidecar gate, and doing that on the webview's own thread would
        // freeze the window for the length of the transfer.
        .register_asynchronous_uri_scheme_protocol(VIEW_SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            // The whole path is the token. Anything else it might carry is ignored:
            // there is nothing to address here but the one original.
            let token = request
                .uri()
                .path()
                .trim_start_matches('/')
                .split('/')
                .next()
                .unwrap_or("")
                .to_string();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(serve_original(&app, &token));
            });
        })
        .invoke_handler(tauri::generate_handler![
            rpc,
            hello_verify,
            hello_available,
            video_encoders,
            page_covered,
            set_private_preview,
            cancel_rpc,
            quit_app,
            run_updater,
            restart_app,
            enter_app,
            reveal_window,
            page_settled,
            log_note,
            screen_note,
            diag_set_detailed,
            launch_at_login,
            set_launch_at_login,
            hide_tray_popup,
            open_main_from_tray,
            request_quit,
            secure_store::store_set,
            secure_store::store_get,
            secure_store::store_del,
            cloud_mount::populate_mount,
            cloud_mount::sync_now,
            cloud_mount::pin_selected,
            cloud_mount::free_up_selected,
            cloud_mount::free_up_all,
            cloud_mount::hydrated_uids,
            cloud_mount::reveal_photo,
            cloud_mount::local_usage,
            cloud_mount::show_in_explorer,
            cloud_mount::set_show_in_explorer,
            cloud_mount::take_explorer_notice,
            cloud_mount::download_mode,
            cloud_mount::set_download_mode,
            cloud_mount::keep_status,
            cloud_mount::keep_pause,
            cloud_mount::keep_estimate,
            cloud_mount::keep_held_answer,
            cloud_mount::explorer_edits,
            cloud_mount::set_explorer_edits,
            cloud_mount::explorer_delete_to_trash,
            cloud_mount::set_explorer_delete_to_trash,
            cloud_mount::explorer_location,
            cloud_mount::check_explorer_location,
            cloud_mount::move_explorer_location,
            cloud_mount::synced_albums,
            cloud_mount::set_album_synced,
            cloud_mount::album_local_count,
            cloud_mount::free_up_album,
            cloud_mount::sync_busy,
            cloud_mount::mount_activity,
            file_association_enabled,
            set_file_association,
            open_default_apps,
            open_sign_in_page,
            open_web_link,
            local_file::take_pending_open,
            local_file::local_file_info,
            local_file::local_file_url,
            video_play::local_video_convert,
            video_tracks::local_video_tracks,
            video_tracks::local_subtitle_start,
            video_tracks::local_subtitle_read,
            video_tracks::local_subtitle_stop,
            video_tracks::read_subtitle_file,
            video_tracks::pick_subtitle_file,
            local_file::decode_preview,
            local_file::decode_staged_original,
            local_file::release_decoded_original,
            local_file::rename_local_file,
            local_file::delete_local_file,
            local_file::portal_host_path,
            photo_edit::local_editor_source,
            photo_edit::save_local_edit,
            photo_edit::save_image_as,
            video_edit::video_edit_open,
            video_edit::video_edit_strip,
            video_edit::video_edit_pick_audio,
            video_edit::video_edit_run,
            video_edit::video_edit_cancel,
            video_edit::video_edit_discard,
            video_edit::video_edit_save_local,
            local_folder::list_media_folder,
            local_folder::local_thumbnails,
            upload_frame::upload_frames,
            device_pick::pick_for_upload,
            files_drive_status,
            set_files_drive,
            set_files_drive_edits,
            set_files_drive_by_date,
            set_files_drive_address,
            keep_running,
            set_keep_running,
            pick_save_folder,
            pick_diag_file,
            pick_details_file,
            pick_zip_file
        ])
        .setup(|app| {
            // Asked to quit with nothing running to quit: start nothing either.
            if std::env::args().any(|a| a == "--quit") {
                app.handle().exit(0);
                return Ok(());
            }
            // A diagnostic build opens the Web Inspector on every window when asked to, so a
            // slow screen can be recorded in its Timelines (see `devtools` in Cargo.toml).
            #[cfg(feature = "devtools")]
            if std::env::var_os("PFP_DEVTOOLS").is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(2));
                    for (_, window) in handle.webview_windows() {
                        let _ = handle.run_on_main_thread(move || window.open_devtools());
                    }
                });
            }
            // An update installed while this app still ran set the files it held aside (`.pfp-old`); this
            // process no longer uses them, so they go now rather than at the next update.
            std::thread::spawn(sweep_update_leftovers);
            #[cfg(target_os = "macos")]
            {
                app.set_menu(mac_app_menu(app.handle())?)?;
                app.on_menu_event(|app, event| {
                    if event.id() == QUIT_MENU_ID {
                        request_quit(app.clone());
                    }
                });
            }
            // Names in the log any call stuck waiting for its lane or for its answer.
            start_rpc_watchdog(app.handle().clone());
            app.state::<SharedSidecar>().inner().start_cancel_writer();
            // The file a cold launch was asked to open. The single-instance callback
            // above never runs for the first process, and this never runs for a second
            // one, so both are needed and neither is a duplicate of the other. This one
            // opens the viewer window itself, since no webview exists yet to hear an event.
            let argv: Vec<String> = std::env::args().collect();
            // Read before the window is built, since that is what consults it. A
            // launch carrying a file to show is a launch someone is watching, so the
            // flag never applies to one: the two cannot both be true.
            let opened_a_file = local_file::deliver_cold(app.handle(), &argv);
            if !opened_a_file && argv.iter().any(|a| a == autostart::BACKGROUND_FLAG) {
                BACKGROUND_LAUNCH.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            // An install that moved keeps starting with Windows; one that never asked
            // to start is left alone.
            #[cfg(windows)]
            autostart::refresh();

            // Our own temp leftovers, swept unconditionally: orphaned plaintext
            // hydration files must not linger, and tied to the mount they would never
            // be cleaned for anyone who opts out of Explorer. A viewer
            // launch sweeps too, because the folder emptied here is the one its own
            // decoded previews are staged in.
            cloud_mount::reap_temp_leftovers();
            video_edit::reap(app.handle());
            #[cfg(target_os = "linux")]
            files_drive::reap(app.handle());
            // A launch that exists only to show a file stops here, with one window on
            // screen and nothing else built. What `ensure_app_started` holds is the app
            // starting up, and none of it is on the path from a double-click to a
            // picture; it runs if and when the app itself is asked for.
            if !opened_a_file {
                ensure_app_started(app.handle());
            }

            // Tauri touches the OS app-data dir on init even though, on an
            // installed build, we keep everything in the install folder. A moment
            // after startup, drop that stray dir if it is empty, so nothing is
            // scattered outside the one install folder.
            #[cfg(windows)]
            if secure_store::install_data_dir().is_some() {
                if let Ok(d) = app.path().app_local_data_dir() {
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(6));
                        let empty = std::fs::read_dir(&d)
                            .map(|mut r| r.next().is_none())
                            .unwrap_or(false);
                        if empty {
                            let _ = std::fs::remove_dir(&d);
                        }
                    });
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let tauri::WindowEvent::CloseRequested { api, .. } = event else {
                return;
            };
            let app = window.app_handle();
            match window.label() {
                // The viewer closes for real: it holds one file, and the user is done
                // with it. If that file is the whole of what this process was ever
                // started for there is nothing behind the window to keep running, and
                // a process left in the tray with nothing on screen is
                // indistinguishable from the app having died.
                VIEWER_WINDOW => {
                    local_file::forget_pending_open(app);
                    if local_file::viewer_only_launch(app) {
                        app.exit(0);
                    }
                }
                // Close to tray: the app keeps running in the background, and quitting
                // for real is the tray's own Quit. Suspending the now-hidden WebView2
                // stops it holding its renderer memory while nothing is on screen.
                MAIN_WINDOW => {
                    // Windows closes to the tray and a Mac to the menu bar, and both keep
                    // running (a Mac also quits from its app menu); the Linux build has no
                    // tray, so closing the main window quits rather than leaving the app
                    // running invisibly with no icon to reopen it.
                    #[cfg(any(windows, target_os = "macos"))]
                    {
                        api.prevent_close();
                        // With a lock set, the page first covers what it shows (the lock
                        // screen, or a blank sheet until the lock is due), so the photos
                        // never come back on screen for a moment when the window does.
                        if app_lock_set(app) {
                            if !COVERING.swap(true, std::sync::atomic::Ordering::SeqCst) {
                                COVERED.store(false, std::sync::atomic::Ordering::SeqCst);
                                let _ = app.emit("window-will-hide", ());
                                let hiding = app.clone();
                                std::thread::spawn(move || {
                                    let until = Instant::now() + COVER_WAIT;
                                    while !COVERED.load(std::sync::atomic::Ordering::SeqCst) && Instant::now() < until {
                                        std::thread::sleep(Duration::from_millis(10));
                                    }
                                    let on_main = hiding.clone();
                                    let _ = hiding.run_on_main_thread(move || {
                                        COVERING.store(false, std::sync::atomic::Ordering::SeqCst);
                                        hide_to_tray(&on_main);
                                    });
                                });
                            }
                        } else {
                            hide_to_tray(app);
                        }
                    }
                    // Linux, when asked to keep running (the default): the window only
                    // hides, and the app goes on serving the file-manager drive. It
                    // comes back when the app is started again, and quits from its
                    // account menu or the desktop's list of background apps.
                    #[cfg(target_os = "linux")]
                    {
                        if autostart::keep_running() {
                            let _ = window.hide();
                            api.prevent_close();
                            backup_window_shown(app, false);
                            if lock_on_hide(app) {
                                files_drive::session_ended();
                                let locking = app.clone();
                                std::thread::spawn(move || {
                                    flush_shared_backup(&locking, BACKUP_FLUSH_WAIT);
                                    let _ = sidecar_rpc(&locking, "lock", serde_json::json!({}));
                                });
                            } else {
                                start_backup_flush(app);
                            }
                            announce_background(app);
                            let _ = app.emit("window-hidden", ());
                        } else {
                            let _ = (window, api);
                            app.exit(0);
                        }
                    }
                }
                // The popup dismisses itself on click-outside and is shown again from
                // the tray, so it is hidden rather than destroyed: there would be
                // nothing left to show next time.
                _ => {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
                use std::sync::atomic::Ordering::SeqCst;
                match EXIT_FLUSH.compare_exchange(EXIT_NOT_ASKED, EXIT_SAVING, SeqCst, SeqCst) {
                    Ok(_) => {
                        api.prevent_exit();
                        local_file::drop_decoded_original(app);
                        quit_after_backup_flush(app, code.unwrap_or(0));
                    }
                    Err(EXIT_SAVING) => api.prevent_exit(),
                    Err(_) => {}
                }
            }
            // A Mac brings the app back from its Dock icon too, with the window closed to the menu bar.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main_window(app);
            }
        });
}

#[cfg(test)]
mod gate_tests {
    // The gate is tested in isolation: `Gate` carries no `Sidecar`, so these exercise
    // the queueing and mutual-exclusion logic without spawning the Node process.
    use super::{Gate, Priority};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};

    /// Run `body` under a watchdog that aborts the whole test binary if it has not
    /// finished within `secs`. Belt-and-braces proof of termination: a deadlocked gate
    /// would hang here, and the abort turns that hang into a loud failure instead of a
    /// silently stuck test run.
    fn with_watchdog<F: FnOnce()>(secs: u64, body: F) {
        let done = Arc::new(AtomicUsize::new(0));
        let watch = Arc::clone(&done);
        let handle = thread::spawn(move || {
            let start = Instant::now();
            while watch.load(Ordering::SeqCst) == 0 {
                if start.elapsed() > Duration::from_secs(secs) {
                    eprintln!("watchdog: gate test exceeded {secs}s, treating as a deadlock");
                    std::process::abort();
                }
                thread::sleep(Duration::from_millis(20));
            }
        });
        body();
        done.store(1, Ordering::SeqCst);
        let _ = handle.join();
    }

    /// Spin until the gate has exactly `n` waiters queued, so callers can be lined up
    /// in a known order before the holder releases. Bounded by the caller's watchdog.
    fn wait_until_queued(gate: &Gate, n: usize) {
        while gate.queued() != n {
            thread::yield_now();
        }
    }

    // (a) Highest priority first, and FIFO within one priority — shown on the foreground
    // lane. The background lane runs the identical code, and (b) proves the two are
    // independent, so one lane's ordering stands for both.
    #[test]
    fn a_hidden_page_is_suspended_only_once_it_has_settled() {
        use crate::{suspend_decision, SuspendNow};
        assert_eq!(suspend_decision(true, true), SuspendNow::No);
        assert_eq!(suspend_decision(true, false), SuspendNow::No);
        assert_eq!(suspend_decision(false, true), SuspendNow::Now);
        assert_eq!(suspend_decision(false, false), SuspendNow::Later);
    }

    /// The method names of the sidecar's handler tables: `name: (` or `name: async (` at
    /// the start of a line, in the files that hold them.
    fn sidecar_methods() -> Vec<String> {
        let sources = [
            include_str!("../../../sidecar/server.ts"),
            include_str!("../../../sidecar/proton/faceApi.ts"),
            include_str!("../../../sidecar/proton/labelApi.ts"),
        ];
        let mut out = Vec::new();
        for line in sources.iter().flat_map(|s| s.lines()) {
            let indent = line.len() - line.trim_start().len();
            if !(2..=4).contains(&indent) {
                continue;
            }
            let rest = line.trim_start();
            let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            let after = &rest[name.len()..];
            if !name.is_empty() && (after.starts_with(": (") || after.starts_with(": async (")) {
                out.push(name);
            }
        }
        out
    }

    #[test]
    fn a_screen_note_takes_only_a_screen_name() {
        use super::screen_name_ok;
        assert!(screen_name_ok("people"));
        assert!(screen_name_ok("person_photos"));
        let long = "a".repeat(41);
        for bad in ["", "People", "a b", "x/y", "Violeta", long.as_str()] {
            assert!(!screen_name_ok(bad), "{bad:?} was let through");
        }
    }

    #[test]
    fn a_screen_is_noted_only_with_detailed_logging_on() {
        use super::screen_line;
        assert_eq!(screen_line(true, "people").as_deref(), Some("[screen] people"));
        assert_eq!(screen_line(false, "people"), None);
        assert_eq!(screen_line(true, "Violeta"), None);
    }

    #[test]
    fn every_sidecar_method_has_its_lane_decided() {
        let methods = sidecar_methods();
        assert!(methods.len() > 100, "the handler tables were not read: {}", methods.len());
        let open: Vec<&String> = methods.iter().filter(|m| super::classified(m).is_none()).collect();
        assert!(open.is_empty(), "name these in `classified`: {open:?}");
    }

    #[test]
    fn the_watchdog_names_calls_stuck_waiting_or_running_and_counts_the_lanes() {
        let flights = super::Flights::new();
        let quick = flights.start("getPreview");
        let waiting = flights.start("semanticSearch");
        let running = flights.start("getVideo");
        running.admitted();
        let behind = flights.start("warmThumbnails");
        let later = Instant::now() + Duration::from_secs(10);
        // Nothing is stuck yet.
        assert!(flights.stuck_report(Instant::now(), 5_000).is_empty());
        drop(quick);
        let report = flights.stuck_report(later, 5_000);
        assert_eq!(report.len(), 4, "{report:?}");
        assert!(report[0].starts_with("[rpc] semanticSearch stuck lane=fg waiting="), "{report:?}");
        assert!(report[1].starts_with("[rpc] getVideo stuck lane=fg running="), "{report:?}");
        assert!(report[2].starts_with("[rpc] warmThumbnails stuck lane=bg waiting="), "{report:?}");
        assert_eq!(report[3], "[rpc] queue stuck=3 fg_running=1 fg_waiting=1 bg_running=0 bg_waiting=1");
        drop((waiting, running, behind));
        assert!(flights.stuck_report(later, 5_000).is_empty(), "every call left with its guard");
    }

    #[test]
    fn the_watchdog_names_a_long_call_less_and_less_often() {
        let flights = super::Flights::new();
        let walk = flights.start("listExtrasForMount");
        let start = Instant::now();
        let named_at: Vec<u64> = (1..=60u64)
            .map(|tick| tick * 5)
            .filter(|s| !flights.stuck_report(start + Duration::from_secs(*s), 5_000).is_empty())
            .collect();
        // At 5 s, at each doubling of its age, then once a minute.
        assert_eq!(named_at, vec![5, 10, 20, 40, 80, 140, 200, 260], "{named_at:?}");
        drop(walk);
    }

    #[test]
    fn the_watchdog_caps_a_method_name() {
        let flights = super::Flights::new();
        let long = "m".repeat(500);
        let call = flights.start(&long);
        let report = flights.stuck_report(Instant::now() + Duration::from_secs(6), 5_000);
        assert!(report[0].len() < 120, "{}", report[0]);
        drop(call);
    }

    #[test]
    fn the_watchdog_names_only_so_many_and_counts_the_rest() {
        let flights = super::Flights::new();
        let guards: Vec<_> = (0..20).map(|_| flights.start("getPreview")).collect();
        let report = flights.stuck_report(Instant::now() + Duration::from_secs(6), 5_000);
        assert_eq!(report.len(), super::WATCHDOG_NAMES + 1);
        assert!(report.last().unwrap().starts_with("[rpc] queue stuck=20 "));
        drop(guards);
    }

    #[test]
    fn the_trash_read_ahead_never_holds_up_the_window() {
        assert!(super::is_background(super::priority_for("listTrashedAhead")));
        assert!(!super::is_background(super::priority_for("listTrashed")));
    }

    #[test]
    fn the_my_files_look_ahead_never_holds_up_the_window() {
        assert!(super::is_background(super::priority_for("myFilesCheck")));
        assert!(!super::is_background(super::priority_for("myFilesThumbs")));
        assert!(!super::is_background(super::priority_for("myFilesList")));
    }

    #[test]
    fn the_computers_page_answers_in_the_foreground() {
        use super::{deadline_for, priority_for, Priority};
        assert_eq!(priority_for("myFilesDevices"), Priority::UserAction);
        assert_eq!(deadline_for("myFilesDevices"), deadline_for("myFilesInvitations"));
        for method in [
            "computerSyncOverview", "computerSyncStatus", "computerSyncAddDevice", "computerSyncAddFolder",
            "computerSyncPause", "computerSyncResume", "computerSyncRemove", "computerSyncSetRules", "computerSyncList",
            "computerSyncInspect", "computerSyncAddForeign", "computerSyncResolve", "computerSyncHeld", "computerSyncSetHostPath",
            "computerSyncUseDevice", "computerSyncRenameDevice", "computerSyncRemoveDevice", "computerCopyToMyFiles", "computerSyncAddOwn",
        ] {
            assert_eq!(priority_for(method), Priority::UserAction, "{method}");
            assert_eq!(deadline_for(method), deadline_for("myFilesDevices"), "{method}");
        }
    }

    #[test]
    fn the_my_files_browser_answers_in_the_foreground() {
        use super::{deadline_for, is_background, priority_for, Priority};
        for method in ["myFilesBrowse", "myFilesKept", "myFilesSearch", "myFilesPlan", "myFilesPreview", "myFilesVideo", "myFilesFolderTree"] {
            assert_eq!(priority_for(method), Priority::Interactive, "{method}");
        }
        for method in [
            "myFilesRename", "myFilesCreateFolder", "myFilesTrash", "myFilesUpload", "myFilesUploadCancel",
            "myFilesUploadRetry", "myFilesUploadClear",
            "myFilesUploadStatus", "myFilesDownload", "myFilesDownloadCancel", "myFilesDownloadStatus",
            "myFilesOfflinePin", "myFilesOfflineUnpin", "myFilesOfflineStatus", "myFilesOfflineCancel",
            "myFilesMove", "myFilesCopy", "myFilesMoveStatus", "myFilesMoveCancel",
        ] {
            assert_eq!(priority_for(method), Priority::UserAction, "{method}");
            assert!(!is_background(priority_for(method)), "{method}");
        }
        assert_eq!(priority_for("myFilesOriginal"), priority_for("getOriginal"));
        for method in ["myFilesContent", "myFilesZip", "myFilesSaveText", "myFilesSaveEditedPhoto", "myFilesWebUrl", "myFilesEditorSource"] {
            assert_eq!(priority_for(method), Priority::UserAction, "{method}");
        }
        assert!(deadline_for("myFilesContent") > deadline_for("myFilesWebUrl"));
        assert_eq!(deadline_for("myFilesSaveText"), deadline_for("myFilesContent"));
        assert_eq!(deadline_for("myFilesZip"), deadline_for("myFilesContent"));
        assert_eq!(deadline_for("myFilesSaveEditedPhoto"), deadline_for("myFilesContent"));
        assert_eq!(priority_for("myFilesSaveEditedPhotoCopy"), priority_for("myFilesSaveEditedPhoto"));
        assert_eq!(deadline_for("myFilesSaveEditedPhotoCopy"), deadline_for("myFilesSaveEditedPhoto"));
        assert_eq!(deadline_for("saveCloudEdit"), deadline_for("saveEditedMedia"));
        assert_eq!(deadline_for("myFilesEditorSource"), deadline_for("cloudEditorSource"));
        for method in [
            "myFilesVersions", "myFilesVersionContent", "myFilesRestoreVersion", "myFilesCopyVersion", "myFilesDownloadVersion",
            "myFilesContentCancel", "myFilesOpened", "myFilesRevision",
            "myFilesVideoEditSource", "myFilesSaveEditedVideo",
            "myFilesPendingList", "myFilesPendingDiscard", "myFilesPendingRetry", "myFilesOfflineExport",
            "myFilesZipEntry", "myFilesZipCancel", "myFilesZipSave", "myFilesZipMedia", "myFilesZipMediaDone",
        ] {
            assert_eq!(priority_for(method), Priority::UserAction, "{method}");
        }
        assert_eq!(priority_for("myFilesVideoEditSource"), priority_for("videoEditSource"));
        assert_eq!(deadline_for("myFilesSaveEditedVideo"), deadline_for("saveEditedMedia"));
        assert_eq!(deadline_for("myFilesRevision"), deadline_for("myFilesWebUrl"));
        assert_eq!(deadline_for("myFilesRestoreVersion"), deadline_for("myFilesSaveText"));
        assert_eq!(deadline_for("myFilesOfflineExport"), deadline_for("myFilesDownloadVersion"));
        assert!(deadline_for("myFilesPlan") > deadline_for("myFilesBrowse"));
        assert_eq!(deadline_for("myFilesUpload"), deadline_for("myFilesSearch"));
        assert_eq!(deadline_for("myFilesMove"), deadline_for("myFilesUpload"));
        assert_eq!(deadline_for("myFilesFolderTree"), deadline_for("myFilesBrowse"));
    }

    #[test]
    fn the_my_files_trash_and_invitations_answer_in_the_foreground() {
        use super::{deadline_for, is_background, priority_for, Priority};
        for method in ["myFilesTrashed", "myFilesInvitations", "myFilesInvitationAnswer"] {
            assert_eq!(priority_for(method), Priority::UserAction, "{method}");
            assert!(!is_background(priority_for(method)), "{method}");
        }
        assert_eq!(deadline_for("myFilesTrashed"), deadline_for("listTrashed"));
        assert_eq!(deadline_for("myFilesInvitationAnswer"), deadline_for("acceptInvitation"));
    }

    #[test]
    fn admits_by_priority_then_fifo() {
        with_watchdog(10, || {
            let gate = Arc::new(Gate::new());
            // Hold the FOREGROUND lane so every foreground waiter below must queue.
            let holder = gate.acquire(Priority::UserAction);

            let order = Arc::new(Mutex::new(Vec::<u32>::new()));
            // Queue callers ONE AT A TIME (waiting until each is in the heap before
            // launching the next), so arrival order — and thus the FIFO tiebreak — is
            // deterministic. All foreground: ids 1,2 UserAction; 3,4 Interactive.
            let plan = [
                (1u32, Priority::UserAction),
                (2, Priority::UserAction),
                (3, Priority::Interactive),
                (4, Priority::Interactive),
            ];
            let mut threads = Vec::new();
            for (id, prio) in plan {
                let gate_t = Arc::clone(&gate);
                let order_t = Arc::clone(&order);
                let already = gate.queued();
                threads.push(thread::spawn(move || {
                    let permit = gate_t.acquire(prio);
                    order_t.lock().unwrap().push(id);
                    drop(permit);
                }));
                wait_until_queued(&gate, already + 1);
            }

            // Everyone is queued behind the holder; releasing lets the lane drain by
            // priority, then FIFO within a priority.
            drop(holder);
            for t in threads {
                t.join().unwrap();
            }

            // Interactive first (3 before 4), then UserAction (1 before 2).
            assert_eq!(*order.lock().unwrap(), vec![3, 4, 1, 2]);
        });
    }

    // (b) The two lanes are independent: a background call runs while a foreground one is
    // held, and a foreground call runs while a background one is held. Either acquire
    // would hang here — and trip the watchdog — if the gate serialised the two.
    #[test]
    fn the_two_lanes_run_independently() {
        with_watchdog(10, || {
            let gate = Gate::new();
            let fg = gate.acquire(Priority::Interactive);
            let bg = gate.acquire(Priority::Background);
            drop(bg);
            drop(fg);
            // And the other way round.
            let bg = gate.acquire(Priority::Background);
            drop(gate.acquire(Priority::Interactive));
            drop(bg);
        });
    }

    // (c)+(d) Mutual exclusion holds WITHIN each lane under many concurrent, mixed-priority
    // callers; at most two run at once (one per lane); and the whole thing terminates.
    #[test]
    fn never_admits_two_on_one_lane() {
        with_watchdog(20, || {
            let gate = Arc::new(Gate::new());
            let fg_inside = Arc::new(AtomicUsize::new(0));
            let bg_inside = Arc::new(AtomicUsize::new(0));
            let lane_overlaps = Arc::new(AtomicUsize::new(0));
            let peak_total = Arc::new(AtomicUsize::new(0));

            let mut threads = Vec::new();
            for t in 0..16u32 {
                let gate_t = Arc::clone(&gate);
                let fg_t = Arc::clone(&fg_inside);
                let bg_t = Arc::clone(&bg_inside);
                let overlaps_t = Arc::clone(&lane_overlaps);
                let peak_t = Arc::clone(&peak_total);
                threads.push(thread::spawn(move || {
                    // Rotate through the priorities so both lanes and the heap are worked.
                    let prio = match t % 3 {
                        0 => Priority::Background,
                        1 => Priority::UserAction,
                        _ => Priority::Interactive,
                    };
                    let background = super::is_background(prio);
                    for _ in 0..250 {
                        let permit = gate_t.acquire(prio);
                        let lane = if background { &bg_t } else { &fg_t };
                        // A per-lane counter that must never exceed 1 while the lane holds.
                        let now = lane.fetch_add(1, Ordering::SeqCst) + 1;
                        if now > 1 {
                            overlaps_t.fetch_add(1, Ordering::SeqCst);
                        }
                        // Across both lanes, at most two hold at once (one per lane).
                        let total = fg_t.load(Ordering::SeqCst) + bg_t.load(Ordering::SeqCst);
                        peak_t.fetch_max(total, Ordering::SeqCst);
                        // A brief, real critical section widens any overlap window.
                        thread::yield_now();
                        lane.fetch_sub(1, Ordering::SeqCst);
                        drop(permit);
                    }
                }));
            }
            for t in threads {
                t.join().unwrap();
            }

            assert_eq!(
                lane_overlaps.load(Ordering::SeqCst),
                0,
                "two RPCs were admitted on one lane at once"
            );
            assert!(
                peak_total.load(Ordering::SeqCst) <= 2,
                "more than two callers held the gate simultaneously"
            );
        });
    }

    // (d) A waiter given up on while it queues leaves without ever being admitted, and
    // the queue behind it drains as if it had never joined. This is the whole fix: a
    // superseded call has to stop costing the channel anything, not merely stop being
    // listened to.
    #[test]
    fn an_abandoned_waiter_leaves_the_queue() {
        with_watchdog(10, || {
            let gate = Arc::new(Gate::new());
            let holder = gate.acquire(Priority::Interactive);

            let gone = Arc::new(AtomicUsize::new(0)); // 0 = still queued, 1 = let go
            let admitted = Arc::new(Mutex::new(Vec::<u32>::new()));

            // Queued first and at the highest priority, so it would be admitted before
            // anyone else if it were still there when the holder releases.
            let gate_a = Arc::clone(&gate);
            let gone_a = Arc::clone(&gone);
            let admitted_a = Arc::clone(&admitted);
            let abandoned = thread::spawn(move || {
                let permit = gate_a.acquire_unless(Priority::Interactive, &|| {
                    gone_a.load(Ordering::SeqCst) == 1
                });
                if permit.is_some() {
                    admitted_a.lock().unwrap().push(1);
                }
                permit.is_some()
            });
            wait_until_queued(&gate, 1);

            let gate_b = Arc::clone(&gate);
            let admitted_b = Arc::clone(&admitted);
            let kept = thread::spawn(move || {
                let permit = gate_b.acquire(Priority::Interactive);
                admitted_b.lock().unwrap().push(2);
                drop(permit);
            });
            wait_until_queued(&gate, 2);

            // Let go of the first while both are still waiting on a busy channel.
            gone.store(1, Ordering::SeqCst);
            gate.wake_all();
            // It must leave on that wake alone, without the channel ever freeing up.
            while gate.queued() != 1 {
                thread::yield_now();
            }

            drop(holder);
            assert!(!abandoned.join().unwrap(), "an abandoned waiter was admitted");
            kept.join().unwrap();
            assert_eq!(
                *admitted.lock().unwrap(),
                vec![2],
                "only the caller still waiting for its answer should reach the channel"
            );
        });
    }

    // (e) The predicate is the only thing that drops a caller: one that is never
    // abandoned goes through exactly as `acquire` does.
    #[test]
    fn a_live_waiter_is_still_admitted() {
        with_watchdog(10, || {
            let gate = Gate::new();
            let permit = gate.acquire_unless(Priority::UserAction, &|| false);
            assert!(permit.is_some(), "a caller nobody let go of must be admitted");
            drop(permit);
            // And the channel is free afterwards, so the next caller does not hang.
            drop(gate.acquire(Priority::Background));
        });
    }

    // Calls waited for as tasks queue without a thread each: 200 of them wait on ONE
    // thread here, and still come through by priority, then in order of arrival.
    #[test]
    fn queued_tasks_hold_no_thread_and_keep_the_order() {
        with_watchdog(10, || {
            let gate = Arc::new(Gate::new());
            let holder = gate.acquire(Priority::UserAction);
            let order = Arc::new(Mutex::new(Vec::<u32>::new()));
            let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
            let local = Arc::clone(&gate);
            let order_t = Arc::clone(&order);
            let runner = thread::spawn(move || {
                rt.block_on(async move {
                    let mut tasks = Vec::new();
                    for id in 0..200u32 {
                        let prio = if id % 50 == 49 { Priority::Interactive } else { Priority::UserAction };
                        let gate = Arc::clone(&local);
                        let order = Arc::clone(&order_t);
                        tasks.push(tokio::spawn(async move {
                            let permit = gate.acquire_unless_async(prio, &|| false).await;
                            order.lock().unwrap().push(id);
                            drop(permit);
                        }));
                    }
                    for t in tasks {
                        t.await.unwrap();
                    }
                });
            });
            wait_until_queued(&gate, 200);
            drop(holder);
            runner.join().unwrap();
            let got = order.lock().unwrap().clone();
            let mut want: Vec<u32> = vec![49, 99, 149, 199];
            want.extend((0..200).filter(|id| id % 50 != 49));
            assert_eq!(got, want);
        });
    }

    // A thread and a task wait in the same line: whichever kind a caller is, its place
    // is its priority and arrival, and a release wakes both kinds.
    #[test]
    fn threads_and_tasks_share_one_line() {
        with_watchdog(10, || {
            let gate = Arc::new(Gate::new());
            let holder = gate.acquire(Priority::UserAction);
            let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));

            let (gate_t, order_t) = (Arc::clone(&gate), Arc::clone(&order));
            let as_thread = thread::spawn(move || {
                let permit = gate_t.acquire(Priority::UserAction);
                order_t.lock().unwrap().push("thread");
                drop(permit);
            });
            wait_until_queued(&gate, 1);

            let (gate_a, order_a) = (Arc::clone(&gate), Arc::clone(&order));
            let as_task = thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
                rt.block_on(async move {
                    let permit = gate_a.acquire_unless_async(Priority::Interactive, &|| false).await;
                    order_a.lock().unwrap().push("task");
                    drop(permit);
                });
            });
            wait_until_queued(&gate, 2);

            drop(holder);
            as_thread.join().unwrap();
            as_task.join().unwrap();
            assert_eq!(*order.lock().unwrap(), vec!["task", "thread"]);
        });
    }

    // A task that stops waiting (its future dropped, as when the window goes) takes its
    // ticket with it: left at the head of the lane, it would hold up everyone after it.
    #[test]
    fn a_dropped_waiting_task_leaves_the_line() {
        with_watchdog(10, || {
            let gate = Arc::new(Gate::new());
            let holder = gate.acquire(Priority::UserAction);
            let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
            rt.block_on(async {
                use std::future::Future;
                let mut waiting = Box::pin(gate.acquire_unless_async(Priority::Interactive, &|| false));
                // Poll it once, so it joins the line, then give up on it.
                let waker = std::task::Waker::noop();
                let mut cx = std::task::Context::from_waker(waker);
                assert!(waiting.as_mut().poll(&mut cx).is_pending());
                assert_eq!(gate.queued(), 1);
                drop(waiting);
                assert_eq!(gate.queued(), 0);
            });
            drop(holder);
            // The lane is free for the next caller at once.
            drop(gate.acquire(Priority::UserAction));
        });
    }

    // A queued task let go of leaves at the next wake with nothing admitted, as a thread
    // does, and the caller behind it is let in as if it had never queued.
    #[test]
    fn an_abandoned_task_leaves_without_the_lane() {
        with_watchdog(10, || {
            let gate = Arc::new(Gate::new());
            let holder = gate.acquire(Priority::UserAction);
            let gone = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (gate_t, gone_t) = (Arc::clone(&gate), Arc::clone(&gone));
            let task = thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
                rt.block_on(async move {
                    gate_t
                        .acquire_unless_async(Priority::Interactive, &|| gone_t.load(Ordering::SeqCst))
                        .await
                        .is_none()
                })
            });
            wait_until_queued(&gate, 1);
            gone.store(true, Ordering::SeqCst);
            gate.wake_all();
            assert!(task.join().unwrap(), "an abandoned task was admitted");
            assert_eq!(gate.queued(), 0);
            // The holder still has the lane, and its release lets the next caller straight in.
            drop(holder);
            drop(gate.acquire(Priority::UserAction));
        });
    }
}

#[cfg(test)]
mod cancel_tests {
    // What the frontend's cancel actually reaches. `SidecarGate` spawns its Node process
    // lazily, so one can be built and exercised here without any sidecar existing.
    use super::SidecarGate;

    #[test]
    fn a_cancel_only_lands_while_the_call_is_outstanding() {
        let shared = SidecarGate::new();

        shared.track(7);
        assert!(!shared.is_abandoned(7), "a fresh call is not abandoned");
        shared.abandon(7);
        assert!(shared.is_abandoned(7));

        // Registering again must not undo a cancel that landed in between.
        shared.track(7);
        assert!(shared.is_abandoned(7), "a second registration wiped the cancel");
    }

    #[test]
    fn a_cancel_that_lost_the_race_leaves_nothing_behind() {
        let shared = SidecarGate::new();

        // The call answered and stopped being followed before the cancel arrived.
        shared.track(1);
        shared.pending.lock().unwrap().remove(&1);
        shared.abandon(1);
        assert_eq!(shared.tracked(), 0, "a late cancel was remembered");
        assert!(!shared.is_abandoned(1));

        // Same for one that was never ours at all.
        shared.abandon(9999);
        assert_eq!(shared.tracked(), 0);
    }

    #[test]
    fn a_cancel_reaches_a_call_already_sent_and_only_that_one() {
        let shared = std::sync::Arc::new(SidecarGate::new());
        let (tx, rx) = std::sync::mpsc::channel();
        assert!(shared.cancels.set(tx).is_ok());

        // Sent to the sidecar of spawn 3 as its request 41, then let go of.
        shared.track(7);
        shared.sent_to(7, 3, 41);
        shared.abandon(7);
        assert_eq!(rx.try_recv(), Ok((3, 41)));

        // Let go of while still queued: nothing to tell the sidecar.
        shared.track(8);
        shared.abandon(8);
        assert!(rx.try_recv().is_err(), "a call never sent was cancelled in the sidecar");

        // Let go of between the write and its being noted: the note sends the cancel.
        shared.track(9);
        shared.abandon(9);
        shared.sent_to(9, 3, 42);
        assert_eq!(rx.try_recv(), Ok((3, 42)));

        // Answered before the cancel came: nothing goes out.
        shared.track(10);
        shared.sent_to(10, 3, 43);
        shared.sent.lock().unwrap().remove(&10);
        shared.abandon(10);
        assert!(rx.try_recv().is_err(), "an answered call was cancelled");
    }

    // The window's cancel reaches a call still waiting as a task: it leaves the line
    // without the lane, and the call behind it is admitted once the lane frees.
    #[test]
    fn a_cancel_takes_a_queued_task_out_of_the_line() {
        let shared = std::sync::Arc::new(SidecarGate::new());
        let holder = shared.gate.acquire(super::Priority::UserAction);
        shared.track(5);
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        rt.block_on(async {
            use std::future::Future;
            let waker = std::task::Waker::noop();
            let mut cx = std::task::Context::from_waker(waker);
            let mut cancelled = Box::pin(shared.admit_async("getPreview", Some(5)));
            let mut kept = Box::pin(shared.admit_async("getPreview", Some(6)));
            assert!(cancelled.as_mut().poll(&mut cx).is_pending());
            assert!(kept.as_mut().poll(&mut cx).is_pending());
            assert_eq!(shared.gate.queued(), 2);

            shared.abandon(5);
            assert!(matches!(cancelled.as_mut().poll(&mut cx), std::task::Poll::Ready(None)));
            assert_eq!(shared.gate.queued(), 1, "the cancelled call is still in line");

            drop(holder);
            match kept.as_mut().poll(&mut cx) {
                std::task::Poll::Ready(Some(permit)) => drop(permit),
                _ => panic!("the call behind a cancelled one was not admitted"),
            }
            assert_eq!(shared.gate.queued(), 0);
        });
        // A call let go of before it queues never joins the line at all.
        rt.block_on(async {
            assert!(shared.admit_async("getPreview", Some(5)).await.is_none());
        });
        assert_eq!(shared.gate.queued(), 0);
    }

    #[test]
    fn one_call_being_abandoned_says_nothing_about_another() {
        let shared = SidecarGate::new();
        shared.track(1);
        shared.track(2);
        shared.abandon(1);
        assert!(shared.is_abandoned(1));
        assert!(!shared.is_abandoned(2), "a cancel reached the wrong call");
        assert_eq!(shared.tracked(), 2);
    }
}

#[cfg(test)]
mod log_tests {
    use super::{deadline_for, priority_for, scrub, zip_save_path, Priority};

    /// A node uid in the shape the mount actually holds one: two 86-character
    /// base64url halves joined by a tilde. This is what an SDK error string can carry
    /// into the log.
    fn uid() -> String {
        let half = "A".repeat(86);
        format!("{half}==~{half}==")
    }

    #[test]
    fn a_node_uid_does_not_survive() {
        let out = scrub(&format!("[cloud] hydrate download failed: {} is gone", uid()));
        assert!(!out.contains("AAAA"), "part of a uid survived: {out}");
        assert!(out.contains("hydrate download failed"), "the message was lost: {out}");
        assert!(out.contains("is gone"), "the tail was lost: {out}");
    }

    #[test]
    fn a_pgp_block_goes_whole() {
        let out = scrub("key: -----BEGIN PGP PRIVATE KEY BLOCK-----\nxyzzy\n-----END PGP PRIVATE KEY BLOCK-----\ndone");
        assert_eq!(out, "key: [redacted PGP block]\ndone");
    }

    #[test]
    fn an_unterminated_block_is_not_a_block() {
        // Otherwise a stray line of dashes would swallow everything logged after it.
        let line = "-----BEGIN PGP MESSAGE----- and then nothing";
        assert_eq!(scrub(line), line);
    }

    #[test]
    fn a_path_keeps_everything_but_the_account_name() {
        let out = scrub(r"sidecar missing: runtime C:\Users\jbrightwell\AppData\Local\App\x.exe (exists: false)");
        assert!(!out.contains("jbrightwell"), "the account name survived: {out}");
        assert!(out.contains(r"C:\Users\[user]\AppData\Local\App\x.exe"), "the path was lost: {out}");
    }

    #[test]
    fn an_email_and_a_url_both_go() {
        let out = scrub("failed for ada@example.com at https://drive-api.proton.me/v2/nodes?id=7");
        assert_eq!(out, "failed for [redacted email] at [redacted url]");
    }

    #[test]
    fn an_ordinary_line_is_left_alone() {
        for line in [
            "[cloud] populate: created 12 photo placeholders, reconciled 3 existing",
            "[rpc] getThumbnails wait=1200 hold=3400",
            "[rpc] getPreview wait=2600 dropped",
            "[cloud] hydrate start (size=4096 by=photosforproton.exe explicit=false)",
            "[freeup] convert-dehydrate failed: ERROR_INVALID_HANDLE",
        ] {
            assert_eq!(scrub(line), line, "an ordinary line was chewed up");
        }
    }

    #[test]
    fn only_the_slow_calls_get_the_long_deadline() {
        let long = deadline_for("hydrateFile");
        assert_eq!(deadline_for("getTimeline"), long, "a large library's timeline must not cost the session");
        assert_eq!(deadline_for("getOriginal"), long, "a whole-file transfer must not be cut short");
        // The whole-library sweeps come in by priority tier, not by a second list.
        assert_eq!(priority_for("listForMount"), Priority::Enumerate);
        assert_eq!(deadline_for("listForMount"), long);
        assert_eq!(deadline_for("listTrashed"), long, "a large trash must not cost the session");
        assert_eq!(deadline_for("listTrashedAhead"), long, "nor the same walk read ahead");
        assert!(deadline_for("getPreview") < long);
        assert!(deadline_for("aMethodAddedLater") < long, "an unknown method waits the short one");
    }

    #[test]
    fn what_a_page_draws_goes_before_the_warmer() {
        for on_screen in ["getThumbnails", "getAlbums", "getAlbumPhotos", "getShared"] {
            assert!(
                priority_for(on_screen) > priority_for("warmThumbnails"),
                "{on_screen} would wait behind a warm batch"
            );
        }
        assert_eq!(priority_for("warmThumbnails"), Priority::Background);
    }

    #[test]
    fn a_zip_name_typed_with_its_extension_is_kept() {
        assert_eq!(zip_save_path("C:/x/photos.ZIP", |_| true), "C:/x/photos.ZIP");
    }

    #[test]
    fn a_zip_name_without_its_extension_gets_it() {
        assert_eq!(zip_save_path("/home/a/photos", |_| false), "/home/a/photos.zip");
    }

    #[test]
    fn an_added_extension_never_lands_on_an_existing_file() {
        let taken = ["/home/a/photos.zip", "/home/a/photos (1).zip"];
        assert_eq!(zip_save_path("/home/a/photos", |p| taken.contains(&p)), "/home/a/photos (2).zip");
    }
}
