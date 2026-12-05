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

import { mediaTypeForExtension } from "./fileTypes";

// The My files browser's own logic, apart from the view: what the chips and the sort show,
// what the menus offer, and what the Copy or Move to Photos dialog hands the import.

/** One folder or file of My files, as the sidecar lists it. */
export type MyFilesEntry = {
  uid: string;
  name: string;
  kind: "folder" | "file";
  mediaType?: string;
  isMedia: boolean;
  size?: number;
  modifiedMs?: number;
  /** The revision the file was at when its folder was read. */
  revisionUid?: string;
  /** Kept on this computer, by its own pin or a folder's above it. */
  offline?: boolean;
  /** On a computer that syncs to Drive: only read here, never changed. */
  onDevice?: boolean;
  /** For an item someone else shares: what the account may do with it, and who shared it. */
  role?: SharedRole;
  sharedBy?: string;
  sharedAt?: number;
  /** The item shared with the account itself, not one inside it. */
  shareTop?: boolean;
};

export type SharedRole = "viewer" | "editor" | "admin";
export type SharedSide = "by" | "with";

/** Whether a role on someone else's share lets the account change what is in it. */
const rolesWrite = (role: SharedRole | undefined): boolean => role === "editor" || role === "admin";

/** The two lists of the Shared place of My files, which are no folders of Drive. */
export const SHARED_BY_ME = "shared-by-me";
export const SHARED_WITH_ME = "shared-with-me";
const SHARED_LISTS: Record<SharedSide, string> = { by: SHARED_BY_ME, with: SHARED_WITH_ME };

/** Which list of the Shared place a folder uid belongs to, and the Drive folder it opens; null for any other uid. */
export function sharedPlace(folderUid: string | undefined): { side: SharedSide; uid?: string } | null {
  if (!folderUid) return null;
  for (const side of ["by", "with"] as const) {
    const list = SHARED_LISTS[side];
    if (folderUid === list) return { side };
    if (folderUid.startsWith(`${list}:`)) {
      const uid = folderUid.slice(list.length + 1);
      return uid ? { side, uid } : null;
    }
  }
  return null;
}

/** The uid of a list of the Shared place, or of a Drive folder opened from it. */
export const sharedUid = (side: SharedSide, uid?: string): string => (uid ? `${SHARED_LISTS[side]}:${uid}` : SHARED_LISTS[side]);

/** Where the page stands: My files itself, its Offline folder, its Shared place, or a computer's synced folders. */
export type MyFilesPlace = "files" | "offline" | "shared" | "computers";

export const placeOf = (folderUid: string | undefined, onDevice = false): MyFilesPlace =>
  onDevice ? "computers" : isOfflineView(folderUid) ? "offline" : sharedPlace(folderUid) ? "shared" : "files";

/** What the page offers on the folder shown and its items, by where it stands. */
export type PlaceRights = {
  /** Items here are someone else's and the account only views them: opened, read, downloaded and copied out. */
  readOnly: boolean;
  /** Something can be made or uploaded into the folder shown. */
  addHere: boolean;
  /** Items can be shared, moved, copied, trashed, renamed and kept offline. */
  manage: boolean;
};

/** `role` is the account's in a folder someone else shares, as its listing gives it; a computer's folders are only read. */
export function placeRights(folderUid: string | undefined, role?: SharedRole, onDevice = false): PlaceRights {
  if (onDevice) return { readOnly: true, addHere: false, manage: false };
  const shared = sharedPlace(folderUid);
  if (shared?.side === "with") {
    const writes = !!shared.uid && rolesWrite(role);
    return { readOnly: !writes, addHere: writes, manage: false };
  }
  if (shared) return { readOnly: false, addHere: false, manage: true };
  if (isOfflineView(folderUid)) return { readOnly: false, addHere: false, manage: true };
  return { readOnly: false, addHere: true, manage: true };
}

/** The share-dialog role words for a role someone gave the account. */
export const ROLE_LABELS: Record<SharedRole, string> = {
  viewer: "share.roleViewer",
  editor: "share.roleEditor",
  admin: "share.roleAdmin",
};

/** The Offline folder at the top of My files, which is no folder of Drive. */
export const OFFLINE_FOLDER = "offline";
const IN_OFFLINE = "offline:";

/** Whether a folder uid is the Offline folder or a folder shown inside it. */
export const isOfflineView = (folderUid: string | undefined): boolean =>
  folderUid === OFFLINE_FOLDER || (folderUid?.startsWith(IN_OFFLINE) ?? false);

/** The uid a folder kept offline opens under inside the Offline folder. */
export const inOffline = (uid: string): string => IN_OFFLINE + uid;

/** Where making files available offline stands, as the window follows it. */
export type MyFilesOfflineStatus = {
  pinned: string[];
  running: boolean;
  done: number;
  total: number;
  failed: number;
  bytesDone: number;
  bytesTotal: number;
};

export type MyFilesListing = {
  folderUid: string;
  path: { uid: string; name: string }[];
  items: MyFilesEntry[];
  /** For a folder someone else shares: what the account may do in it. */
  role?: SharedRole;
  /** A folder of a computer that syncs to Drive, its path starting at the computer. */
  onDevice?: boolean;
};

export type MyFilesHit = {
  uid: string;
  name: string;
  kind: "folder" | "file";
  isMedia: boolean;
  mediaType?: string;
  parentUid: string;
  parentPath: string;
};

export type MyFilesSearchResult = { query: string; hits: MyFilesHit[]; complete: boolean; cancelled?: true };

export type MyFilesPlan = {
  media: { uid: string; name: string; mediaType: string; size: number; folderUid: string; folderName: string }[];
  albums: { folderUid: string; name: string; photos: number; videos: number }[];
  skipped: { name: string }[];
};

export type MyFilesTransferStatus = {
  running: boolean;
  total: number;
  done: number;
  failed: number;
  bytesTotal: number;
  bytesDone: number;
  cancelled: boolean;
};

/** One file of an upload into My files, with the folder it goes into ("" path: the top of My files). */
export type MyFilesUploadItem = {
  name: string;
  folderUid: string;
  folderPath: string;
  status: "pending" | "uploading" | "done" | "failed";
  size: number;
  sent: number;
};

export type MyFilesUploadStatus = MyFilesTransferStatus & { items: MyFilesUploadItem[]; itemsTotal: number };

/** One file for the import: its uid, the folder it is in, and the album it goes into (null: none). */
export type ChosenMyFile = { uid: string; folder: string; album: string | null; albumUid?: string };

export type FileFilter = "all" | "photos" | "videos" | "other";
export const FILE_FILTERS: readonly FileFilter[] = ["all", "photos", "videos", "other"];

export type FileSortKey = "name" | "modified" | "size" | "type";
export type FileSort = { by: FileSortKey; asc: boolean };
export const FILE_SORT_KEYS: readonly FileSortKey[] = ["name", "modified", "size", "type"];

/** The most uids one `myFilesThumbs` call takes. */
export const THUMB_BATCH = 48;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The breadcrumb of a folder: from My files, or from Offline files for one opened there. */
export function crumbsOf(path: readonly { uid: string; name: string }[], inOfflineView: boolean): { uid: string; name: string }[] {
  const all = path.length > 0 ? [...path] : [{ uid: "", name: "" }];
  return inOfflineView ? all.filter((p) => p.uid !== "") : all;
}

/**
 * The type a photo or video of My files is handed to the page as, in memory: Drive's own only when
 * it names a picture or video other than an SVG, else the one its name stands for; null for neither.
 */
export function playableBlobType(entry: { name: string; mediaType?: string }): string | null {
  const given = (entry.mediaType ?? "").toLowerCase().split(";")[0].trim();
  if (/^(image|video)\/[a-z0-9.+-]+$/.test(given) && given !== "image/svg+xml") return given;
  const dot = entry.name.lastIndexOf(".");
  return dot > 0 ? mediaTypeForExtension(entry.name.slice(dot + 1)) : null;
}

export const isVideoEntry = (e: { isMedia: boolean; mediaType?: string }): boolean =>
  e.isMedia && (e.mediaType?.startsWith("video/") ?? false);

/** Whether an entry is shown under a filter chip: every chip but All shows files alone. */
export function matchesFilter(entry: MyFilesEntry, filter: FileFilter): boolean {
  if (filter === "all") return true;
  if (entry.kind === "folder") return false;
  if (filter === "videos") return isVideoEntry(entry);
  if (filter === "photos") return entry.isMedia && !isVideoEntry(entry);
  return !entry.isMedia;
}

/**
 * A name in two parts for a box that may be too narrow: the start, which gives way with an
 * ellipsis, and the end it keeps whole, the extension and a few letters before it.
 */
export function nameEnds(name: string): { start: string; end: string } {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 8 ? name.length - dot : 0;
  const keep = Math.min(name.length, ext + 5);
  if (keep >= name.length - 1) return { start: name, end: "" };
  return { start: name.slice(0, name.length - keep), end: name.slice(name.length - keep) };
}

const PHOTO_EDITABLE = new Set(["jpg", "jpeg", "jpe", "png", "webp", "tif", "tiff"]);

/** Whether an edit of the photo can be saved back over it in its own format, as the sidecar's `editTarget` allows. */
export function photoEditable(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && PHOTO_EDITABLE.has(name.slice(dot + 1).toLowerCase());
}

/** A file's extension in capitals, as the Type column shows it; empty for none. */
export function typeOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : "";
}

function compareFiles(a: MyFilesEntry, b: MyFilesEntry, by: FileSortKey): number {
  switch (by) {
    case "modified":
      return (a.modifiedMs ?? 0) - (b.modifiedMs ?? 0);
    case "size":
      return (a.size ?? 0) - (b.size ?? 0);
    case "type":
      return collator.compare(typeOf(a.name), typeOf(b.name));
    default:
      return 0;
  }
}

/**
 * What a folder shows under a chip and a sort: folders first, by name, then the files by the
 * sort, the name settling a tie. Turning the sort round turns both groups round.
 */
export function shownEntries(items: MyFilesEntry[], filter: FileFilter, sort: FileSort): MyFilesEntry[] {
  const dir = sort.asc ? 1 : -1;
  const kept = items.filter((e) => matchesFilter(e, filter));
  const folders = kept.filter((e) => e.kind === "folder").sort((a, b) => dir * collator.compare(a.name, b.name));
  const files = kept
    .filter((e) => e.kind === "file")
    .sort((a, b) => dir * (compareFiles(a, b, sort.by) || collator.compare(a.name, b.name)));
  return [...folders, ...files];
}

/**
 * Whether a selection holds a photo or video: true when a file is one or a folder is known to
 * hold one, false when every file is not and every folder is known to hold none, and undefined
 * while a folder has not been looked into.
 */
export function holdsMedia(selection: MyFilesEntry[], folderHolds: Record<string, boolean | undefined>): boolean | undefined {
  let unknown = false;
  for (const entry of selection) {
    if (entry.kind === "file") {
      if (entry.isMedia) return true;
      continue;
    }
    const holds = folderHolds[entry.uid];
    if (holds === true) return true;
    if (holds === undefined) unknown = true;
  }
  return unknown ? undefined : false;
}

/**
 * The next selection after a click on `uid`: a plain click picks it alone, Ctrl adds or takes
 * it away, Shift takes the run from the anchor to it (added to what is there with Ctrl too).
 */
export function nextSelection(
  prev: ReadonlySet<string>,
  order: readonly string[],
  anchor: string | null,
  uid: string,
  mods: { ctrl?: boolean; shift?: boolean },
): Set<string> {
  const from = mods.shift && anchor ? order.indexOf(anchor) : -1;
  const to = order.indexOf(uid);
  if (from >= 0 && to >= 0) {
    const [lo, hi] = from < to ? [from, to] : [to, from];
    const next = new Set(mods.ctrl ? prev : []);
    for (let i = lo; i <= hi; i++) next.add(order[i]);
    return next;
  }
  if (mods.ctrl) {
    const next = new Set(prev);
    if (next.has(uid)) next.delete(uid);
    else next.add(uid);
    return next;
  }
  return new Set([uid]);
}

/** The selection after a click that selects: the item taken in or out, or with Shift the run up to it added. */
export function selectByClick(
  prev: ReadonlySet<string>,
  order: readonly string[],
  anchor: string | null,
  uid: string,
  shift: boolean,
): Set<string> {
  return nextSelection(prev, order, anchor, uid, { ctrl: true, shift });
}

/** The viewer stays on its file through a re-sort, and keeps its place once the file is gone. */
export function viewerIndex(media: readonly { uid: string }[], shown: { uid: string; at: number }): number {
  const now = media.findIndex((m) => m.uid === shown.uid);
  return now >= 0 ? now : Math.min(shown.at, media.length - 1);
}

/** What the viewer offers on a photo or video of My files: never a Photos library action. */
export type MyFilesViewerAction = "toPhotos" | "moveToPhotos" | "download" | "rename" | "trash";
const VIEWER_ACTIONS: readonly MyFilesViewerAction[] = ["toPhotos", "moveToPhotos", "download", "rename", "trash"];
const READ_ACTIONS: readonly MyFilesViewerAction[] = ["download"];
const PLACE_ACTIONS: readonly MyFilesViewerAction[] = ["download", "rename", "trash"];

/** Whether an item is someone else's, shared with the account, or on a computer: never shared on, kept offline or taken to Photos here. */
export const isTheirs = (entry: Pick<MyFilesEntry, "role" | "onDevice">): boolean => !!entry.role || !!entry.onDevice;

/** What the page offers on an item: all of it on the account's own, by its role on one someone else shares. */
export type ItemRights = {
  /** Its content changed: edited, or an older version made current. */
  content: boolean;
  /** Its place in its folder changed: renamed, moved, trashed, its versions handled. */
  place: boolean;
  /** Copied into another folder. */
  copy: boolean;
  /** Shared on, kept offline, taken to Photos or an album. */
  manage: boolean;
  /** Moved to the trash. */
  trash: boolean;
};

const OWN_RIGHTS: ItemRights = { content: true, place: true, copy: true, manage: true, trash: true };
/** A computer's files are read, opened, downloaded, copied into My files and trashed, as Proton's own apps allow; nothing of My files reaches them. */
const DEVICE_RIGHTS: ItemRights = { content: false, place: false, copy: true, manage: false, trash: true };

/** The item shared with the account itself is never renamed, moved or trashed here: its folder is out of reach. */
export function itemRights(entry: Pick<MyFilesEntry, "role" | "shareTop" | "onDevice">): ItemRights {
  if (entry.onDevice) return DEVICE_RIGHTS;
  if (!entry.role) return OWN_RIGHTS;
  const writes = rolesWrite(entry.role);
  const place = writes && !entry.shareTop;
  return { content: writes, place, copy: true, manage: false, trash: place };
}

/** What every item of a selection allows. */
export function selectionRights(entries: readonly Pick<MyFilesEntry, "role" | "shareTop" | "onDevice">[]): ItemRights {
  const all = entries.map(itemRights);
  return {
    content: all.every((r) => r.content),
    place: all.every((r) => r.place),
    copy: all.every((r) => r.copy),
    manage: all.every((r) => r.manage),
    trash: all.every((r) => r.trash),
  };
}

/** `letIn` is the My files call that admits the item, so its uid never reaches a Photos one. */
export function viewingOf(
  entry: MyFilesEntry,
): { kind: "image"; letIn: "myFilesOriginal"; actions: readonly MyFilesViewerAction[] } | { kind: "video"; letIn: "myFilesVideo"; actions: readonly MyFilesViewerAction[] } | null {
  if (entry.kind !== "file" || !entry.isMedia) return null;
  const rights = itemRights(entry);
  const actions = rights.manage ? VIEWER_ACTIONS : rights.place ? PLACE_ACTIONS : READ_ACTIONS;
  return isVideoEntry(entry) ? { kind: "video", letIn: "myFilesVideo", actions } : { kind: "image", letIn: "myFilesOriginal", actions };
}

/** The uids still to ask a picture for, each once, in calls of at most `THUMB_BATCH`. */
export function thumbBatches(wanted: readonly string[], asked: ReadonlySet<string>, max = THUMB_BATCH): string[][] {
  const open = [...new Set(wanted)].filter((uid) => !asked.has(uid));
  const out: string[][] = [];
  for (let i = 0; i < open.length; i += max) out.push(open.slice(i, i + max));
  return out;
}

/** Whether a search answer is worth asking again for more: unfinished, not stopped, still the query. */
export function searchGoesOn(result: MyFilesSearchResult, query: string): boolean {
  return !result.complete && !result.cancelled && result.query === query;
}

/** The refusal code in a failed call's message, for the window to put in words. */
export type MyFilesError = "NAME_TAKEN" | "PROTECTED" | "BAD_NAME" | "BUSY" | "NOT_FOUND" | "FILE_TOO_LARGE" | "REVISION_CHANGED" | "INTO_ITSELF" | "CANCELLED" | "READ_ONLY" | "COMPUTER_EMPTY" | "NOT_COPIED";
const ERROR_CODES: readonly MyFilesError[] = ["NAME_TAKEN", "PROTECTED", "BAD_NAME", "BUSY", "NOT_FOUND", "FILE_TOO_LARGE", "REVISION_CHANGED", "INTO_ITSELF", "CANCELLED", "READ_ONLY", "COMPUTER_EMPTY", "NOT_COPIED"];

export function errorCode(e: unknown): MyFilesError | null {
  const text = String((e as { message?: unknown })?.message ?? e);
  return ERROR_CODES.find((code) => text.includes(code)) ?? null;
}

/** The text key of an error: the refusal's own, or the general one. */
export function errorKey(e: unknown): string {
  switch (errorCode(e)) {
    case "NAME_TAKEN":
      return "myFilesView.errorNameTaken";
    case "PROTECTED":
      return "myFilesView.errorProtected";
    case "BAD_NAME":
      return "myFilesView.errorBadName";
    case "BUSY":
      return "myFilesView.errorBusy";
    case "NOT_FOUND":
      return "myFilesView.errorNotFound";
    case "READ_ONLY":
      return "myFilesView.errorReadOnly";
    case "FILE_TOO_LARGE":
      return "myFilesView.errorTooLarge";
    case "REVISION_CHANGED":
      return "myFilesView.errorChanged";
    case "INTO_ITSELF":
      return "myFilesView.errorIntoItself";
    case "CANCELLED":
      return "myFilesView.errorCancelled";
    case "COMPUTER_EMPTY":
      return "computers.errorEmpty";
    case "NOT_COPIED":
      return "computers.errNotCopied";
    default:
      return "myFilesView.errorFailed";
  }
}

/** One album row of the dialog: the folder it comes from, whether it is made, and its name. */
export type AlbumChoice = { folderUid: string; on: boolean; name: string; photos: number; videos: number };

/** What the Copy or Move to Photos dialog holds: the album rows, and the files unticked. */
export type ToPhotosChoice = { albums: AlbumChoice[]; off: ReadonlySet<string> };

/** The dialog as it opens: every album on under its folder's name, every file ticked. */
export function initialChoice(plan: MyFilesPlan): ToPhotosChoice {
  return {
    albums: plan.albums.map((a) => ({ folderUid: a.folderUid, on: true, name: a.name, photos: a.photos, videos: a.videos })),
    off: new Set(),
  };
}

/**
 * The files the dialog hands the import, each with its album: the row's name when the row is
 * on and named, null when it is off, blank, or the folder makes no album.
 */
export function chosenFiles(plan: MyFilesPlan, choice: ToPhotosChoice): ChosenMyFile[] {
  const rows = new Map(choice.albums.map((a) => [a.folderUid, a]));
  return plan.media
    .filter((m) => !choice.off.has(m.uid))
    .map((m) => {
      const row = rows.get(m.folderUid);
      const album = row?.on ? row.name.trim() || null : null;
      return { uid: m.uid, folder: m.folderName, album };
    });
}

/** Every photo and video of a plan into the one album picked, or none for a blank name. */
export function intoOneAlbum(plan: MyFilesPlan, album: string, albumUid?: string): ChosenMyFile[] {
  const name = album.trim() || null;
  const uid = name && albumUid ? { albumUid } : {};
  return plan.media.map((m) => ({ uid: m.uid, folder: m.folderName, album: name, ...uid }));
}

/** One folder of My files the Upload page uploads into: its path under My files ("" for the top) and the upload itself. */
export type MyFilesUploadInto = { path: string; upload: (paths: string[]) => Promise<void> };

/** What the Upload page the top strip opens uploads into: the open My files folder while that page is up, else Photos. */
export function stripUploadTarget(view: string, myFilesPicker: boolean): "myFiles" | "photos" {
  return view === "myfiles" && myFilesPicker ? "myFiles" : "photos";
}

/** Whether the My files page is offered: its switch on, in the sidebar layout it lives in. */
export function myFilesOffered(settings: { myFilesAccess: boolean; sidebarLayout: boolean }): boolean {
  return settings.myFilesAccess && settings.sidebarLayout;
}

/** One folder of the path shown above a My files folder; an empty uid is not yet known and not clickable. */
export type Crumb = { uid: string; name: string };

/**
 * The path shown the moment a folder is opened, before its listing comes: back to a folder
 * already on the path, or one step into a folder of the one shown (`name` given).
 */
export function pathTo(current: Crumb[], uid: string | undefined, name?: string): Crumb[] {
  const root = current[0] ?? { uid: "", name: "" };
  if (!uid || uid === root.uid) return [root];
  const at = current.findIndex((c) => c.uid === uid);
  if (at >= 0) return current.slice(0, at + 1);
  return name !== undefined ? [...current.length ? current : [root], { uid, name }] : current;
}

/** The path of a folder a search found, from the names it gave: only the folder itself is known by uid. */
export function pathFromSearch(current: Crumb[], folderUid: string, folderPath: string): Crumb[] {
  const root = current[0] ?? { uid: "", name: "" };
  const names = folderPath.split("/").filter(Boolean);
  if (names.length === 0) return [root];
  return [root, ...names.map((name, i) => ({ uid: i === names.length - 1 ? folderUid : "", name }))];
}

/** An edit made with no network to a file kept offline, as the sidecar lists it while it waits to upload. */
export type PendingEdit = {
  uid: string;
  name: string;
  state: "queued" | "uploading" | "failed";
  error?: string;
  queuedAt: number;
  attempts: number;
  nextAt: number;
  size: number;
};

/** What a queue run ended with for a file: its new revision, or a copy made beside it. */
export type PendingOutcome =
  | { uid: string; kind: "uploaded"; revisionUid: string; size: number; modifiedMs: number }
  | { uid: string; kind: "conflictCopy"; newUid: string; name: string };

/**
 * Where a download of `entries` is read from: Drive, this computer's copies ("local"), or nowhere
 * for now (null). With no network only files and folders kept offline can go; a file with an edit
 * waiting to upload is written from that edit, which Drive does not have yet.
 */
export function downloadSource(entries: readonly MyFilesEntry[], offline: boolean, pending: ReadonlySet<string>): "drive" | "local" | null {
  if (entries.length === 0) return null;
  const local = entries.every((e) => pending.has(e.uid) || e.offline);
  if (offline) return local ? "local" : null;
  return local && entries.every((e) => pending.has(e.uid)) ? "local" : "drive";
}

/** An item as the list shows it now, for a dialog opened on it: a revision uploaded since then reloads what the dialog shows. */
export function currentEntry<T extends { uid: string }>(opened: T, shown: readonly T[]): T {
  return shown.find((e) => e.uid === opened.uid) ?? opened;
}

/** Whether a file shows the mark of an edit waiting to upload or of its copy kept here. */
export function showsLocalMark(entry: Pick<MyFilesEntry, "uid" | "offline">, pending: ReadonlySet<string>): boolean {
  return !!entry.offline || pending.has(entry.uid);
}
