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

// The sidecar's My files calls, typed. Nothing here reaches the Photos library.

import { invoke } from "@tauri-apps/api/core";
import { rpc } from "./rpc";
import type { EditorSource } from "./localFile";
import type { ZipListing } from "../../../sidecar/proton/zipListing.ts";
import type { NodeDetails } from "./nodeDetails";
import type { Invitation } from "../views/Shared";
import type {
  MyFilesListing,
  MyFilesOfflineStatus,
  MyFilesPlan,
  MyFilesSearchResult,
  MyFilesTransferStatus,
  MyFilesUploadStatus,
  PendingEdit,
  PendingOutcome,
} from "./myFiles";

/** A file kept offline written out of this computer's copies, or why it was not. */
export type OfflineExported = { uid: string; path: string; name: string; size: number; edited: boolean } | { uid: string; error: string };
/** A save answered from the queue: Drive has not got it yet, and the revision named is the one it was made from. */
export type SavedEdit = { revisionUid: string; size: number; modifiedMs: number; pending?: true };

/** One chosen item of a move or copy, once done; as the sidecar's mover gives it. */
export type MyFilesMoveResult =
  | { uid: string; ok: true; newUid?: string; name?: string; unchanged?: true; withFolder?: true }
  | { uid: string; ok: false; error: string };

export type MyFilesMoveStatus = MyFilesTransferStatus & {
  op: "move" | "copy" | null;
  targetUid: string | null;
  results: MyFilesMoveResult[];
  /** The folders whose listings the job changed. */
  touched: string[];
};

export type MyFilesFolderLevel = { parentUid: string; folders: { uid: string; name: string; hasChildren?: boolean }[] };

export type ReadProgress = { done: number; total: number };
type ReadStatus<T> = { state: "loading"; done: number; total: number } | { state: "ready"; value: T };
/** `checked` is false for kept bytes of the revision asked for, shown before Drive was asked. */
export type FileContent = { base64: string; revisionUid: string; size: number; checked?: boolean };
/** A file of a zip let in to play: the id the server reads it by, its size and, for an MP4 stored as it is, its length. */
export type ZipMedia = { id: string; size: number; durationMs: number | null };
/** Where a save out of a zip went, and how many files it holds. */
export type ZipSaved = { path: string; saved: number; failed: number };
/** One version Drive keeps of a file, newest first in a list. */
export type FileVersion = { uid: string; current: boolean; createdMs: number; size: number; author: string | null };

const POLL_FIRST_MS = 80;
const POLL_MAX_MS = 400;

/** Polls a read the sidecar runs until it is in; let go of, it is stopped there too. */
async function untilRead<T>(
  poll: () => Promise<ReadStatus<T>>,
  progress?: (p: ReadProgress) => void,
  signal?: AbortSignal,
  cancel?: () => Promise<unknown>,
): Promise<T> {
  let every = POLL_FIRST_MS;
  for (;;) {
    if (signal?.aborted) {
      void cancel?.().catch(() => {});
      throw new DOMException("aborted", "AbortError");
    }
    const status = await poll();
    if (status.state === "ready") return status.value;
    progress?.({ done: status.done, total: status.total });
    await new Promise((r) => setTimeout(r, every));
    every = Math.min(POLL_MAX_MS, every * 1.5);
  }
}

export const myFilesApi = {
  browse: (folderUid: string | undefined, fresh: boolean, signal?: AbortSignal) =>
    rpc<MyFilesListing>("myFilesBrowse", { folderUid, fresh }, { signal }),
  /** The folder as last read, kept on this computer; null for one never read. */
  kept: (folderUid: string | undefined, signal?: AbortSignal) => rpc<MyFilesListing | null>("myFilesKept", { folderUid }, { signal }),
  rename: (uid: string, name: string) => rpc<{ uid: string; name: string }>("myFilesRename", { uid, name }),
  createFolder: (parentUid: string | undefined, name: string) =>
    rpc<{ uid: string; name: string }>("myFilesCreateFolder", { parentUid, name }),
  trash: (uids: string[]) => rpc<{ uid: string; ok: boolean; error?: string }[]>("myFilesTrash", { uids }),
  /** Invitations to files and folders waiting for an answer, the newest first. */
  invitations: () => rpc<Invitation[]>("myFilesInvitations"),
  answerInvitation: (uid: string, accept: boolean) => rpc<void>("myFilesInvitationAnswer", { uid, accept }),
  /** The host stages a picture of each video first, as for a Photos upload, so videos get thumbnails and their length too. */
  upload: async (parentUid: string | undefined, paths: string[]) => {
    const prep = await invoke<{ frames: Record<string, string>; media?: Record<string, unknown> }>("upload_frames", { paths }).catch(() => ({ frames: {}, media: {} }));
    return rpc<{ started: boolean }>("myFilesUpload", { parentUid, paths, frames: prep.frames, media: prep.media ?? {} });
  },
  uploadStatus: () => rpc<MyFilesUploadStatus>("myFilesUploadStatus"),
  uploadCancel: () => rpc("myFilesUploadCancel"),
  uploadRetry: () => rpc<{ started: boolean }>("myFilesUploadRetry"),
  uploadClear: () => rpc("myFilesUploadClear"),
  download: (uids: string[], destDir: string) => rpc<{ started: boolean }>("myFilesDownload", { uids, destDir }),
  downloadStatus: () => rpc<MyFilesTransferStatus>("myFilesDownloadStatus"),
  downloadCancel: () => rpc("myFilesDownloadCancel"),
  search: (query: string, limit: number, signal?: AbortSignal) =>
    rpc<MyFilesSearchResult>("myFilesSearch", { query, limit }, { signal }),
  plan: (uids: string[], signal?: AbortSignal) => rpc<MyFilesPlan>("myFilesPlan", { uids }, { signal }),
  thumbs: (uids: string[], signal?: AbortSignal) => rpc<Record<string, string>>("myFilesThumbs", { uids }, { signal }),
  check: (uids: string[], signal?: AbortSignal) => rpc<Record<string, boolean>>("myFilesCheck", { uids }, { signal }),
  preview: (uid: string, signal?: AbortSignal) => rpc<string | null>("myFilesPreview", { uid }, { signal }),
  /** A file read whole for the viewer, polled until it is in; `progress` hears the bytes so far. */
  content: (uid: string, kind: "text" | "document", known?: string, progress?: (p: ReadProgress) => void, signal?: AbortSignal) =>
    untilRead<FileContent>(() => rpc<ReadStatus<FileContent>>("myFilesContent", { uid, kind, known }), progress, signal, () =>
      rpc("myFilesContentCancel", { uid, kind, known }),
    ),
  /** The file's current revision on Drive, to check kept bytes shown before it was looked up. */
  revision: (uid: string) => rpc<string>("myFilesRevision", { uid }),
  versions: (uid: string, signal?: AbortSignal) => rpc<FileVersion[]>("myFilesVersions", { uid }, { signal }),
  /** What Drive proves about a file or folder: its signers, sizes, times and digest. */
  details: (uid: string, signal?: AbortSignal) => rpc<NodeDetails>("myFilesDetails", { uid }, { signal }),
  /** The item's details as JSON to the file the host had picked; `sensitive` false leaves names and addresses out. */
  saveDetails: (uid: string, path: string, sensitive: boolean) => rpc<{ path: string }>("myFilesDetailsSave", { uid, path, sensitive }),
  /** One older version read whole for the viewer, polled as `content`. */
  versionContent: (
    uid: string,
    revisionUid: string,
    kind: "text" | "document" | "image",
    progress?: (p: ReadProgress) => void,
    signal?: AbortSignal,
  ) =>
    untilRead<FileContent>(
      () => rpc<ReadStatus<FileContent>>("myFilesVersionContent", { uid, revisionUid, kind }),
      progress,
      signal,
      () => rpc("myFilesContentCancel", { uid, revisionUid }),
    ),
  restoreVersion: (uid: string, revisionUid: string) => rpc<{ revisionUid: string }>("myFilesRestoreVersion", { uid, revisionUid }),
  copyVersion: (uid: string, revisionUid: string) =>
    untilRead<{ uid: string; name: string }>(() => rpc("myFilesCopyVersion", { uid, revisionUid })),
  downloadVersion: (uid: string, revisionUid: string, destDir: string) =>
    untilRead<{ path: string }>(() => rpc("myFilesDownloadVersion", { uid, revisionUid, destDir })),
  /** How long the viewer took to draw a file from its bytes, for the log. */
  opened: (kind: "text" | "document", ms: number) => void rpc("myFilesOpened", { kind, ms }).catch(() => {}),
  saveText: (uid: string, base64: string, baseRevisionUid: string) => rpc<SavedEdit>("myFilesSaveText", { uid, base64, baseRevisionUid }),
  /** The edits waiting to upload, and what the queue's runs since the last call ended with. */
  pendingList: () => rpc<{ edits: PendingEdit[]; outcomes: PendingOutcome[] }>("myFilesPendingList"),
  pendingDiscard: (uid: string) => rpc<{ discarded: boolean }>("myFilesPendingDiscard", { uid }),
  /** Tries a waiting edit, or every one with no uid, again now. */
  pendingRetry: (uid?: string) => rpc<{ edits: PendingEdit[] }>("myFilesPendingRetry", { uid }),
  /** Files kept offline written into `destDir` from this computer, polled until done. */
  offlineExport: (uids: string[], destDir: string) =>
    untilRead<OfflineExported[]>(() => rpc<ReadStatus<OfflineExported[]>>("myFilesOfflineExport", { uids, destDir })),
  /** The photo as the editor opens it, with the revision it is. */
  editorSource: (uid: string) => rpc<EditorSource & { revisionUid?: string }>("myFilesEditorSource", { uid }),
  saveEditedPhoto: (uid: string, base64: string, baseRevisionUid: string) => rpc<SavedEdit>("myFilesSaveEditedPhoto", { uid, base64, baseRevisionUid }),
  /** The edit saved as a new file beside the photo, made of the revision `baseRevisionUid`. */
  saveEditedPhotoCopy: (uid: string, base64: string, baseRevisionUid: string) =>
    rpc<{ uid: string; size: number; modifiedMs: number }>("myFilesSaveEditedPhotoCopy", { uid, base64, baseRevisionUid }),
  webUrl: (uid: string) => rpc<string>("myFilesWebUrl", { uid }),
  video: (uid: string, signal?: AbortSignal) => rpc<{ durationMs: number | null }>("myFilesVideo", { uid }, { signal }),
  /** A zip's entries, read from its directory; nothing in it is extracted. */
  zip: (uid: string, signal?: AbortSignal) => rpc<ZipListing>("myFilesZip", { uid }, { signal }),
  /** One file of a zip unpacked for the viewer; the password goes along with each poll and is kept nowhere. */
  zipEntry: (
    uid: string,
    index: number,
    password: string | undefined,
    kind: "text" | "document",
    progress?: (p: ReadProgress) => void,
    signal?: AbortSignal,
  ) =>
    untilRead<FileContent>(
      () => rpc<ReadStatus<FileContent>>("myFilesZipEntry", { uid, index, password, kind }),
      progress,
      signal,
      () => rpc("myFilesZipCancel", { uid, index }),
    ),
  /** Lets a photo, video or sound of a zip be read in ranges from the thumbnail server under the id answered. */
  zipMedia: (uid: string, index: number, password: string | undefined, mediaType: string, signal?: AbortSignal) =>
    untilRead<ZipMedia>(
      () => rpc<ReadStatus<ZipMedia>>("myFilesZipMedia", { uid, index, password, mediaType }),
      undefined,
      signal,
      () => rpc("myFilesZipMediaDone", { uid, index }),
    ),
  /** Lets go of a file of a zip `zipMedia` let in. */
  zipMediaDone: (id: string) => void rpc("myFilesZipMediaDone", { id }).catch(() => {}),
  /** One file of a zip, or every one (`index` null) into a folder named after the zip, saved into a picked folder. */
  zipSave: (uid: string, index: number | null, password: string | undefined, destDir: string, name: string) =>
    untilRead<ZipSaved>(() => rpc<ReadStatus<ZipSaved>>("myFilesZipSave", { uid, index, password, destDir, name })),
  /** Moves the items into a folder, the root when none; `moveStatus` follows it. */
  move: (uids: string[], targetUid?: string) => rpc<{ started: true }>("myFilesMove", { uids, targetUid }),
  /** Copies the items into a folder under names it has free; followed as `move`. */
  copy: (uids: string[], targetUid?: string) => rpc<{ started: true }>("myFilesCopy", { uids, targetUid }),
  moveStatus: () => rpc<MyFilesMoveStatus>("myFilesMoveStatus"),
  moveCancel: () => rpc<void>("myFilesMoveCancel"),
  /** The folders straight inside one, the root when none, for the Move or Copy picker. */
  folderTree: (parentUid?: string, signal?: AbortSignal) => rpc<MyFilesFolderLevel>("myFilesFolderTree", { parentUid }, { signal }),
  offlinePin: (uids: string[]) => rpc<MyFilesOfflineStatus>("myFilesOfflinePin", { uids }),
  offlineUnpin: (uids: string[]) => rpc<MyFilesOfflineStatus>("myFilesOfflineUnpin", { uids }),
  offlineStatus: () => rpc<MyFilesOfflineStatus>("myFilesOfflineStatus"),
  offlineCancel: () => rpc<MyFilesOfflineStatus>("myFilesOfflineCancel"),
};
