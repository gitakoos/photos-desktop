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

// The app-owned encrypted store.
//
// The AES-256-GCM data key is derived from the user's Proton password by the
// vault (vault.ts) and set on unlock; it never reaches disk and never leaves
// this process. Everything written here lands inside the app's own directory.
//
// Blob layout: nonce(12) || ciphertext || tag(16).

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join } from "node:path";

import { guarded, writeChunk } from "./fileWrites.ts";

const NONCE_LEN = 12;
const TAG_LEN = 16;

/**
 * The pinned-for-offline list, sealed with the same key as everything else here.
 * Named in this module because `wipeCache` has to take it with the blobs it
 * describes: a list naming photos whose originals are gone is worse than no list.
 */
export const OFFLINE_LIST_FILE = "offline.enc";

/**
 * The saved session, sealed with that same key. Named here for the same reason as
 * the pin list: a vault-key change reseals the store, and a session blob written
 * under the previous key is unreadable from that moment on.
 */
export const SESSION_FILE = "session.enc";

/**
 * The photos filed in an album, as last read: the timeline hides them at once on the
 * next start instead of showing them until the albums are walked again. Named here so
 * `wipeCache` takes it with the account's other caches.
 */
export const ALBUM_MEMBERS_FILE = "album-members.enc";

/** The phone's copies on Drive as last downloaded (people, labels, search), each under the
 *  revision it was read at. The account's own data, so `wipeCache` takes it. */
export const DRIVE_COPIES_DIR = "drive-copies";

/** The faces found on this computer and the people made of them (faceStore.ts). The account's
 *  own data, so `wipeCache` takes it. */
export const FACES_DIR = "faces";

/** The people file in it, which also holds the id the face copy on Drive was saved under. */
export const PEOPLE_FILE = "people.enc";

/** The search index made on this computer (searchIndex.ts). The account's own data, so `wipeCache`
 *  takes it. */
export const SEARCH_DIR = "search";

/** The text read in each photo on this computer (textIndex.ts). The account's own data, so
 *  `wipeCache` takes it. */
export const TEXT_DIR = "text";

/** The theme assignments of the library and the embedded theme prompts (themes.ts). The
 *  account's own data, so `wipeCache` takes it. */
export const THEMES_DIR = "themes";

/** What this install's copies on Drive held when last written (sharedBackup.ts). */
export const BACKUP_STATE_FILE = "backup-state";

/** This install's id among the account's devices (deviceId.ts). */
export const DEVICE_ID_FILE = "device-id";

/** What the shared backup keeps of its own between rounds: the newest delete of the face data
 *  everywhere, whether the earlier install's copies were read back, and the devices' names. */
export const BACKUP_FLAGS_FILE = "backup-flags";

/** The labels kept on this computer (labelStore.ts). The account's own data, so `wipeCache` takes it. */
export const LABELS_DIR = "labels";
/** The duplicate finder's fingerprints and the groups left alone. */
export const DUPLICATES_FILE = "duplicates.enc";
/** The photos and albums hidden on this computer (hidden.ts). The account's own, so `wipeCache` takes it. */
export const HIDDEN_FILE = "hidden.enc";
/** When each synced setting was last chosen here (settingsSync.ts). The account's own, so `wipeCache` takes it. */
export const SETTINGS_SYNC_FILE = "settings-sync.enc";
/** The photo order inside each album (albumOrder.ts). The account's own, so `wipeCache` takes it. */
export const ALBUM_ORDER_FILE = "album-order.enc";
/** Which original each lighter copy uploaded from here was made from (compressedUploads.ts). */
export const COMPRESSED_UPLOADS_FILE = "compressed-uploads.enc";
/** The replacements made on other devices that this computer has followed (replaceFollow.ts). The account's own, so `wipeCache` takes it. */
export const REPLACE_FOLLOW_FILE = "replace-follow.enc";
/** The replaces marks seen on photos (`replaceFollow.ts`). */
export const REPLACE_MARKS_FILE = "replace-marks.enc";
/** The photos finished drive drops went up as, for a short while (`dropDone.ts`). */
export const DROP_DONE_FILE = "drop-done.enc";
/** The user key ids of the account the store belongs to, so a sign-in again after the saved session
 *  was lost can tell whether it is the same account. The account's own, so `wipeCache` takes it. */
export const ACCOUNT_FILE = "account.enc";
/** The last event of the photos volume taken in (photoEvents.ts). The account's own, so `wipeCache` takes it. */
export const PHOTO_EVENTS_FILE = "photo-events.enc";
/** The photos the face and search scan could not read (scanMisses.ts). The account's own, so `wipeCache` takes it. */
export const SCAN_MISSES_FILE = "scan-misses.enc";
/** The folders of My files as last read (myFilesKept.ts). The account's own, so `wipeCache` takes it. */
export const MY_FILES_FILE = "my-files.enc";
/** Every name of My files as last read whole (myFilesIndex.ts). The account's own, so `wipeCache` takes it. */
export const MY_FILES_INDEX_FILE = "my-files-index.enc";
/** The files and folders of My files kept offline (myFilesOffline.ts); their copies sit with the originals. The account's own, so `wipeCache` takes it. */
export const MY_FILES_OFFLINE_FILE = "my-files-offline.enc";
/** The edits of My files made with no network, waiting to upload (myFilesPendingEdits.ts); their bytes sit with the originals. */
export const MY_FILES_PENDING_FILE = "my-files-pending.enc";
/** The folders of this computer kept in sync with its folder on Drive (computerSyncStore.ts). The account's own, so `wipeCache` takes it. */
export const COMPUTER_SYNC_FILE = "computer-sync.enc";
/** Each synced folder's base, one sealed file per folder (computerSyncState.ts). The account's own, so `wipeCache` takes it. */
export const COMPUTER_SYNC_STATE_DIR = "computer-sync-state";
/** The last event of the computers' volume taken in, for the synced folders. The account's own, so `wipeCache` takes it. */
export const COMPUTER_SYNC_EVENTS_FILE = "computer-sync-events.enc";
/** The files of My files opened in the viewer, one sealed file per file and revision. */
export const OPENED_DIR = "opened";

let dataDir: string | null = null;
let dataKey: Buffer | null = null;

export function initStore(dir: string): void {
  dataDir = dir;
  coversCount = null;
  mkdirSync(thumbDir(), { recursive: true });
  // A wipe the app quit in the middle of leaves its set-aside folders behind.
  try {
    for (const name of readdirSync(dir)) {
      if (name.includes(DISCARD_MARK)) void rm(join(dir, name), { recursive: true, force: true }).catch(() => {});
    }
  } catch {
    /* nothing to sweep */
  }
}

/** Marks a folder set aside by `discardDir`, still being deleted. */
const DISCARD_MARK = ".discard-";

/**
 * Empties a folder at once and deletes what was in it in the background. A cache can
 * hold a file per photo, which on a large library is hundreds of thousands of files:
 * deleting them where they are would stop the sidecar for as long as that takes. A
 * rename is one step whatever the folder holds, so the folder is moved aside and the
 * deletion runs behind. A folder that cannot be moved (a file in it is open) is
 * deleted where it is, as before.
 */
function discardDir(path: string): void {
  if (!existsSync(path)) return;
  const aside = `${path}${DISCARD_MARK}${randomBytes(4).toString("hex")}`;
  try {
    renameSync(path, aside);
  } catch {
    rmSync(path, { recursive: true, force: true });
    return;
  }
  void rm(aside, { recursive: true, force: true }).catch(() => {});
}

/** A copy of the data key while the store is open, for the vault to seal it a new way. */
export function dataKeyCopy(): Buffer | null {
  return dataKey ? Buffer.from(dataKey) : null;
}

/** The vault sets the data key once it is derived from the password. */
export function setDataKey(key: Buffer): void {
  if (key.length !== 32) throw new Error("data key must be 32 bytes");
  dataKey = key;
}

/** Forget the key; the store stays locked until the next unlock. */
export function clearDataKey(): void {
  if (dataKey) dataKey.fill(0);
  dataKey = null;
}

export function storeDir(): string {
  if (!dataDir) throw new Error("store not initialised");
  return dataDir;
}

export function isReady(): boolean {
  return dataDir !== null && dataKey !== null;
}

function thumbDir(): string {
  if (!dataDir) throw new Error("store not initialised");
  return join(dataDir, "thumbs");
}

function metaDir(): string {
  if (!dataDir) throw new Error("store not initialised");
  return join(dataDir, "meta");
}

function originalDir(): string {
  if (!dataDir) throw new Error("store not initialised");
  return join(dataDir, "originals");
}

/**
 * Drop everything sealed with the vault key: thumbnails, the search-index metadata,
 * the originals kept for offline use with the list that names them, and the saved
 * session. Used when the vault key changes and on sign-out. All of it is written
 * under the same key, so leaving any of it behind would strand unreadable blobs of
 * the previous account on disk.
 *
 * The session goes with the rest because a key change reseals the vault in place: a
 * session left behind would sit beside a freshly salted vault it can no longer be
 * opened by.
 */
export function wipeCache(): void {
  if (!dataDir) return;
  coversCount = null;
  try {
    discardDir(thumbDir());
    mkdirSync(thumbDir(), { recursive: true });
    discardDir(metaDir());
    discardDir(originalDir());
    rmSync(join(dataDir, OFFLINE_LIST_FILE), { force: true });
    rmSync(join(dataDir, SESSION_FILE), { force: true });
    rmSync(join(dataDir, ALBUM_MEMBERS_FILE), { force: true });
    discardDir(join(dataDir, DRIVE_COPIES_DIR));
    discardDir(join(dataDir, FACES_DIR));
    discardDir(join(dataDir, SEARCH_DIR));
    discardDir(join(dataDir, TEXT_DIR));
    discardDir(join(dataDir, THEMES_DIR));
    discardDir(join(dataDir, LABELS_DIR));
    rmSync(join(dataDir, DEVICE_ID_FILE), { force: true });
    rmSync(join(dataDir, BACKUP_STATE_FILE), { force: true });
    rmSync(join(dataDir, BACKUP_FLAGS_FILE), { force: true });
    rmSync(join(dataDir, DUPLICATES_FILE), { force: true });
    rmSync(join(dataDir, HIDDEN_FILE), { force: true });
    rmSync(join(dataDir, SETTINGS_SYNC_FILE), { force: true });
    rmSync(join(dataDir, ALBUM_ORDER_FILE), { force: true });
    rmSync(join(dataDir, COMPRESSED_UPLOADS_FILE), { force: true });
    rmSync(join(dataDir, REPLACE_FOLLOW_FILE), { force: true });
    rmSync(join(dataDir, REPLACE_MARKS_FILE), { force: true });
    rmSync(join(dataDir, DROP_DONE_FILE), { force: true });
    rmSync(join(dataDir, ACCOUNT_FILE), { force: true });
    rmSync(join(dataDir, PHOTO_EVENTS_FILE), { force: true });
    rmSync(join(dataDir, SCAN_MISSES_FILE), { force: true });
    rmSync(join(dataDir, MY_FILES_FILE), { force: true });
    rmSync(join(dataDir, MY_FILES_INDEX_FILE), { force: true });
    rmSync(join(dataDir, MY_FILES_OFFLINE_FILE), { force: true });
    rmSync(join(dataDir, MY_FILES_PENDING_FILE), { force: true });
    rmSync(join(dataDir, COMPUTER_SYNC_FILE), { force: true });
    rmSync(join(dataDir, COMPUTER_SYNC_EVENTS_FILE), { force: true });
    discardDir(join(dataDir, COMPUTER_SYNC_STATE_DIR));
    discardDir(join(dataDir, OPENED_DIR));
    // The files set aside as unreadable, and the vaults set aside whole, belong to the account
    // as much as the ones above.
    for (const name of readdirSync(dataDir)) {
      if (name.includes(UNREADABLE_MARK)) rmSync(join(dataDir, name), { force: true });
      else if (name.startsWith(SET_ASIDE_PREFIX)) discardDir(join(dataDir, name));
    }
  } catch {
    /* best-effort */
  }
}

/** Names a folder holding a vault that was set aside whole (`setAsideVault`). */
export const SET_ASIDE_PREFIX = "set-aside-";

/**
 * Moves the vault and everything sealed under its key into a folder of its own, kept rather than
 * deleted, so a new vault starts clean beside it. For a vault this computer could not open with
 * what was chosen: a keyring that lost its key, or a password not given again. Only a sign-out
 * deletes it. `files` names the vault's own files (its meta) to move with the rest. Answers the
 * folder, or null when nothing was there to move.
 */
export function setAsideVault(files: string[]): string | null {
  if (!dataDir) return null;
  const names = [
    "thumbs",
    "meta",
    "originals",
    OFFLINE_LIST_FILE,
    SESSION_FILE,
    ALBUM_MEMBERS_FILE,
    DRIVE_COPIES_DIR,
    FACES_DIR,
    SEARCH_DIR,
    TEXT_DIR,
    THEMES_DIR,
    LABELS_DIR,
    DEVICE_ID_FILE,
    BACKUP_STATE_FILE,
    BACKUP_FLAGS_FILE,
    DUPLICATES_FILE,
    HIDDEN_FILE,
    SETTINGS_SYNC_FILE,
    ALBUM_ORDER_FILE,
    COMPRESSED_UPLOADS_FILE,
    REPLACE_FOLLOW_FILE,
    REPLACE_MARKS_FILE,
    DROP_DONE_FILE,
    ACCOUNT_FILE,
    PHOTO_EVENTS_FILE,
    SCAN_MISSES_FILE,
    MY_FILES_FILE,
    MY_FILES_INDEX_FILE,
    MY_FILES_OFFLINE_FILE,
    MY_FILES_PENDING_FILE,
    COMPUTER_SYNC_FILE,
    COMPUTER_SYNC_STATE_DIR,
    COMPUTER_SYNC_EVENTS_FILE,
    ...files,
  ];
  let present: string[];
  try {
    present = readdirSync(dataDir).filter((n) => names.includes(n) || n.includes(UNREADABLE_MARK));
  } catch {
    return null;
  }
  if (present.length === 0) return null;
  const aside = join(dataDir, `${SET_ASIDE_PREFIX}${Date.now()}`);
  mkdirSync(aside, { recursive: true });
  for (const name of present) {
    // A rename on the same disk, whatever a folder holds. One that cannot move (a file in it is
    // open) stays where it is: nothing is deleted either way.
    try {
      renameSync(join(dataDir, name), join(aside, name));
    } catch {
      process.stderr.write(`[store] could not set aside ${name}\n`);
    }
  }
  mkdirSync(thumbDir(), { recursive: true });
  coversCount = null;
  return aside;
}

export function seal(plain: Buffer): Buffer {
  if (!dataKey) throw new Error("store not initialised");
  const nonce = randomBytes(NONCE_LEN);
  const c = createCipheriv("aes-256-gcm", dataKey, nonce);
  const ciphertext = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([nonce, ciphertext, c.getAuthTag()]);
}

export function unseal(blob: Buffer): Buffer {
  if (!dataKey) throw new Error("store not initialised");
  if (blob.length <= NONCE_LEN + TAG_LEN) throw new Error("blob truncated");
  const nonce = blob.subarray(0, NONCE_LEN);
  const tag = blob.subarray(blob.length - TAG_LEN);
  const ciphertext = blob.subarray(NONCE_LEN, blob.length - TAG_LEN);
  const d = createDecipheriv("aes-256-gcm", dataKey, nonce);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ciphertext), d.final()]);
}

/**
 * Thrown by a read of the store while it is locked: the key that opens it is not here. The
 * caller answers "locked" and tries again after the unlock; nothing on disk is touched, and
 * nothing read this way may stand in for what the file holds.
 */
export class StoreLockedError extends Error {
  constructor() {
    super("Locked");
    this.name = "StoreLockedError";
  }
}

/** Marks a sealed file set aside because it would not open under the store's key. */
export const UNREADABLE_MARK = ".unreadable-";

/**
 * Writes `data` at `path` by writing aside, flushing to the disk and renaming over it, so a
 * reader sees the previous file whole or the new one whole, never a torn one.
 */
export function writeFileAtomic(path: string, data: Buffer): void {
  const part = `${path}.part`;
  try {
    const fd = openSync(part, "w");
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(part, path);
  } catch (e) {
    try {
      rmSync(part, { force: true });
    } catch {
      /* an orphaned `.part` is inert: nothing reads it and the next write replaces it */
    }
    throw e;
  }
}

/**
 * Seal `plain` and publish it at `path` by writing aside and renaming, the way
 * `OriginalSealer` publishes a finished blob.
 *
 * The small sealed files are rewritten in place during ordinary use: the session on
 * every token refresh, the pin list on every pin. A bare write truncates the old blob
 * before it writes the new one, so a crash or a power cut mid-write leaves a file that
 * will never decrypt again. Renaming over the destination is atomic, so a reader sees
 * either the previous blob whole or the new one whole.
 *
 * The aside file is flushed to the disk before the rename. Without that a power cut soon
 * after can leave the rename on disk but not the data it points at, an empty file in
 * place of the previous blob; for the session that is a sign-in.
 *
 * Throws what the write threw, leaving the destination untouched; each caller decides
 * what a failure to persist costs it. A locked store refuses before anything is written.
 */
export function writeSealedAtomic(path: string, plain: Buffer): void {
  if (!dataKey) throw new StoreLockedError();
  writeFileAtomic(path, seal(plain));
}

/**
 * Moves a sealed file that would not open out of the way, under a name that says so, and
 * keeps it: nothing reads it again, and the next write starts a fresh one in its place.
 */
function setAside(path: string): void {
  try {
    renameSync(path, `${path}${UNREADABLE_MARK}${Date.now()}`);
  } catch {
    /* left where it is: the next read sets it aside then */
  }
}

/**
 * Read a sealed file. Null when there is none, or when it will not open under the store's
 * key; such a file is set aside, never deleted.
 *
 * Throws `StoreLockedError` while the store is locked, and touches nothing: without the key
 * every file fails to open, and a locked read taken for an empty one is how a list was lost.
 * A file that cannot be read at all (held open by another program) throws what the read threw.
 *
 * The key is set only once the vault has proved it (the password's verifier, or the meta file
 * sealed for this account), so a blob it does not open is torn, or was written under a previous
 * key. Leaving it in place would fail identically on every start; set aside, the next start looks
 * like a first one for that file, and the file is still there.
 */
export function readSealedOrSetAside(path: string): Buffer | null {
  if (!dataDir || !dataKey) throw new StoreLockedError();
  if (!existsSync(path)) return null;
  const blob = readFileSync(path);
  try {
    return unseal(blob);
  } catch {
    // The base name only: it names which of a handful of fixed files this was, and carries no
    // uid or account.
    process.stderr.write(`[store] set aside a sealed file that would not open: ${basename(path)}\n`);
    setAside(path);
    return null;
  }
}

/**
 * The trash's items as last read (see trash.ts), sealed among the node metadata so they go
 * with it at a wipe: a trashed item never changes while it is in the trash, and decrypting
 * every one again at each start took tens of seconds on a large trash.
 */
export function trashItemsGet(): Record<string, unknown> | null {
  if (!isReady()) return null;
  try {
    const plain = readSealedOrSetAside(join(metaDir(), "trash-items.bin"));
    return plain ? (JSON.parse(plain.toString("utf8")) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function trashItemsPut(items: Record<string, unknown>): void {
  if (!isReady()) return;
  try {
    mkdirSync(metaDir(), { recursive: true });
    writeSealedAtomic(join(metaDir(), "trash-items.bin"), Buffer.from(JSON.stringify(items), "utf8"));
  } catch {
    /* best-effort, as the rest of the cache */
  }
}

/** Rethrows a locked store's refusal, for a reader that answers anything else as "nothing saved". */
export function rethrowLocked(e: unknown): void {
  if (e instanceof StoreLockedError) throw e;
}

/** Content-addressed file name; the uid never appears in the clear on disk. */
function thumbPath(uid: string, type: number): string {
  const name = createHash("sha256").update(`${uid}:${type}`).digest("hex");
  return join(thumbDir(), `${name}.bin`);
}

/** Cached decrypted thumbnail bytes, or null on a miss / unreadable entry. */
export function thumbGet(uid: string, type: number): Buffer | null {
  if (!isReady()) return null;
  const path = thumbPath(uid, type);
  if (!existsSync(path)) return null;
  try {
    return unseal(readFileSync(path));
  } catch {
    return null; // tampered or written under a previous key
  }
}

/**
 * Whether a thumbnail is cached, without reading or decrypting it. An empty file (a write
 * cut short) does not count; one that no longer unseals does, and the grid fetches it again.
 */
export function thumbHas(uid: string, type: number): boolean {
  if (!isReady()) return false;
  try {
    return statSync(thumbPath(uid, type)).size > 0;
  } catch {
    return false;
  }
}

/** The face covers kept at most (a few tens of KB each); past it the ones read longest ago go. */
export const COVERS_KEPT_MAX = 2000;

/** How many covers are on disk, counted once per store and kept up as they are written. */
let coversCount: number | null = null;

/** Face covers cut before (see faceCover), sealed in a folder of the thumbnails so a wipe takes them. */
function coverDir(): string {
  return join(thumbDir(), "covers");
}

function coverPath(key: string): string {
  return join(coverDir(), `${createHash("sha256").update(`cover:${key}`).digest("hex")}.bin`);
}

export function coverGet(key: string): Buffer | null {
  if (!isReady()) return null;
  const path = coverPath(key);
  if (!existsSync(path)) return null;
  let cut: Buffer;
  try {
    cut = unseal(readFileSync(path));
  } catch {
    return null; // tampered or written under a previous key
  }
  try {
    const now = new Date();
    utimesSync(path, now, now);
  } catch {
    /* only orders what a trim drops first */
  }
  return cut;
}

export function coverPut(key: string, data: Buffer, keepAtMost = COVERS_KEPT_MAX): void {
  if (!isReady()) return;
  try {
    const path = coverPath(key);
    mkdirSync(coverDir(), { recursive: true });
    const isNew = !existsSync(path);
    writeFileSync(path, seal(data));
    coversCount = (coversCount ?? readdirSync(coverDir()).length - (isNew ? 1 : 0)) + (isNew ? 1 : 0);
    if (coversCount > keepAtMost) trimCovers(path, Math.floor(keepAtMost * 0.9));
  } catch {
    /* best-effort, as the thumbnails */
  }
}

/** Drops the covers read longest ago down to `keep`, never the one just written. */
function trimCovers(justWritten: string, keep: number): void {
  const dir = coverDir();
  const aged = readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((path) => path !== justWritten)
    .map((path) => {
      try {
        return { path, at: statSync(path).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((f): f is { path: string; at: number } => f !== null)
    .sort((a, b) => a.at - b.at);
  let count = aged.length + 1;
  for (const f of aged) {
    if (count <= keep) break;
    rmSync(f.path, { force: true });
    count--;
  }
  coversCount = count;
}

export function thumbPut(uid: string, type: number, data: Buffer): void {
  if (!isReady()) return;
  try {
    writeFileSync(thumbPath(uid, type), seal(data));
  } catch {
    /* caching is best-effort; never fail a request over it */
  }
}

/** Forgets a cached thumbnail of each of `types`; a delete that fails leaves it for the next wipe. */
export function thumbDelete(uid: string, types: number[]): void {
  if (!dataDir) return;
  for (const type of types) {
    try {
      rmSync(thumbPath(uid, type), { force: true });
    } catch {
      /* the next wipe takes it */
    }
  }
}

/** Previews made here of photos Drive keeps none of, one file per photo and size, in the thumbnails so a wipe takes them. */
function localPreviewDir(): string {
  return join(thumbDir(), "local");
}

function localPreviewPath(uid: string, type: number): string {
  return join(localPreviewDir(), `${createHash("sha256").update(`local:${uid}:${type}`).digest("hex")}.bin`);
}

/** Whether a preview made here of `uid` at `type` is kept, of whichever revision. */
export function localPreviewHas(uid: string, type: number): boolean {
  if (!isReady()) return false;
  return existsSync(localPreviewPath(uid, type));
}

/** The preview of `uid` at `type` made of `revision` (null: whichever is kept); one of another revision is dropped. */
export function localPreviewGet(uid: string, type: number, revision: string | null): Buffer | null {
  if (!isReady()) return null;
  const path = localPreviewPath(uid, type);
  if (!existsSync(path)) return null;
  let plain: Buffer;
  try {
    plain = unseal(readFileSync(path));
  } catch {
    return null; // tampered or written under a previous key
  }
  const length = plain.length >= 2 ? plain.readUInt16BE(0) : -1;
  if (length < 0 || plain.length < 2 + length) return null;
  const kept = plain.subarray(2, 2 + length).toString("utf8");
  if (revision !== null && kept !== revision) {
    try {
      rmSync(path, { force: true });
    } catch {
      /* the next put replaces it */
    }
    return null;
  }
  return plain.subarray(2 + length);
}

export function localPreviewPut(uid: string, type: number, revision: string, data: Buffer): void {
  if (!isReady()) return;
  try {
    const tag = Buffer.from(revision, "utf8");
    if (tag.length > 0xffff) return;
    const length = Buffer.alloc(2);
    length.writeUInt16BE(tag.length);
    mkdirSync(localPreviewDir(), { recursive: true });
    writeSealedAtomic(localPreviewPath(uid, type), Buffer.concat([length, tag, data]));
  } catch {
    /* best-effort, as the thumbnails */
  }
}

/** How much the files opened in the viewer may hold on disk; the least recently opened go first. */
export const OPENED_KEPT_BYTES = 512 * 1024 * 1024;

const openedTag = (part: string) => createHash("sha256").update(`opened:${part}`).digest("hex").slice(0, 32);

function openedDir(): string {
  if (!dataDir) throw new Error("store not initialised");
  return join(dataDir, OPENED_DIR);
}

/** One file per node and revision, named so the node's other revisions can be found without opening them. */
function openedPath(uid: string, revision: string): string {
  return join(openedDir(), `${openedTag(uid)}-${openedTag(`${uid}:${revision}`)}.bin`);
}

let openedLastUse = 0;

/** Marks a kept file as just used; each use is later than the one before, so the order of use is exact. */
function touchOpened(path: string): void {
  openedLastUse = Math.max(Date.now(), openedLastUse + 1);
  const at = new Date(openedLastUse);
  utimesSync(path, at, at);
}

/** The bytes of `revision` of a file opened before, or null; a hit counts as a fresh use. */
export function openedGet(uid: string, revision: string): Buffer | null {
  if (!isReady()) return null;
  const path = openedPath(uid, revision);
  if (!existsSync(path)) return null;
  try {
    const plain = unseal(readFileSync(path));
    touchOpened(path);
    return plain;
  } catch {
    return null; // tampered or written under a previous key
  }
}

/** Keeps the bytes of a file opened in the viewer, in place of its older revisions, within `keepBytes`. */
export function openedPut(uid: string, revision: string, data: Buffer, keepBytes = OPENED_KEPT_BYTES): void {
  if (!isReady() || data.length + SEAL_OVERHEAD > keepBytes) return;
  try {
    const dir = openedDir();
    mkdirSync(dir, { recursive: true });
    const path = openedPath(uid, revision);
    const node = `${openedTag(uid)}-`;
    for (const name of readdirSync(dir)) {
      if (name.startsWith(node) && join(dir, name) !== path) rmSync(join(dir, name), { force: true });
    }
    writeSealedAtomic(path, data);
    touchOpened(path);
    const kept = readdirSync(dir)
      .filter((name) => name.endsWith(".bin"))
      .map((name) => {
        const st = statSync(join(dir, name));
        return { path: join(dir, name), size: st.size, at: st.mtimeMs };
      })
      .sort((a, b) => a.at - b.at);
    let total = kept.reduce((sum, f) => sum + f.size, 0);
    for (const f of kept) {
      if (total <= keepBytes) break;
      if (f.path === path) continue;
      rmSync(f.path, { force: true });
      total -= f.size;
    }
  } catch {
    /* best-effort, as the thumbnails */
  }
}

// Per-node metadata, content-addressed and encrypted. Everything here is immutable
// for the life of a node: a re-upload is a new uid, so the name, media type, the
// revision's claimed size and a video's length never change. The search index writes
// name + media type; the Explorer mount adds `size` (the exact cloud claimedSize) so a
// later startup can place a photo's placeholder without re-fetching and re-decrypting
// the node. `size` is optional because a search-index write has none; the mount fills
// it in on the one getNode it still does for that photo.
//
// `durationMs` is a video's length, in milliseconds, from the same decrypted revision.
// Present means resolved, and a resolved 0 means the node carries no length to show (an
// image, or a video uploaded before the attribute existed), so the grid asks once and
// never re-decrypts a node that will not answer. Absent means simply not looked at yet.
type NodeMetaBlob = {
  name: string;
  mediaType: string | null;
  size?: number;
  durationMs?: number;
  /** Where it was taken, latitude then longitude; null when it carries no place. Absent on a
   *  record written before places were kept, which is then read again once. */
  geo?: [number, number] | null;
};

function metaPath(uid: string): string {
  const name = createHash("sha256").update(`meta:${uid}`).digest("hex");
  return join(metaDir(), `${name}.bin`);
}

export function metaGet(uid: string): NodeMetaBlob | null {
  if (!isReady()) return null;
  const path = metaPath(uid);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(unseal(readFileSync(path)).toString("utf8")) as NodeMetaBlob;
  } catch {
    return null; // tampered or written under a previous key
  }
}

export function metaPut(uid: string, meta: NodeMetaBlob): void {
  if (!isReady()) return;
  try {
    mkdirSync(metaDir(), { recursive: true });
    writeFileSync(metaPath(uid), seal(Buffer.from(JSON.stringify(meta))));
  } catch {
    /* best-effort */
  }
}

/** Where a photo's own file says it was taken, kept beside its record so a wipe takes it too. */
function placePath(uid: string): string {
  const name = createHash("sha256").update(`place:${uid}`).digest("hex");
  return join(metaDir(), `${name}.bin`);
}

/** The place read from a photo's file (null inside for none), or null when not read yet. */
export function placeGet(uid: string): { geo: [number, number] | null } | null {
  if (!isReady()) return null;
  const path = placePath(uid);
  if (!existsSync(path)) return null;
  try {
    const geo = (JSON.parse(unseal(readFileSync(path)).toString("utf8")) as { geo?: unknown }).geo;
    if (geo === null) return { geo: null };
    if (Array.isArray(geo) && geo.length === 2 && geo.every((n) => typeof n === "number")) {
      return { geo: [geo[0] as number, geo[1] as number] };
    }
    return null;
  } catch {
    return null; // tampered or written under a previous key
  }
}

export function placePut(uid: string, geo: [number, number] | null): void {
  if (!isReady()) return;
  try {
    mkdirSync(metaDir(), { recursive: true });
    writeFileSync(placePath(uid), seal(Buffer.from(JSON.stringify({ geo }))));
  } catch {
    /* best-effort: the file is read again next time */
  }
}

// ---- Originals kept for offline use ----
//
// A photo the user marked as available offline keeps its full-resolution original
// here, sealed with the same key and content-addressed the same way the thumbnails
// are. These are the only large blobs in the store, so they are written through a
// streaming cipher: a pinned video would otherwise need its whole plaintext, its
// whole ciphertext and the download buffer resident at once.
//
// The bytes the ciphertext adds are fixed (nonce + tag), so a blob's size on disk
// tells us the original's size without opening it.
const SEAL_OVERHEAD = NONCE_LEN + TAG_LEN;

// Named through a call rather than by importing the interface: the literal algorithm
// selects the AEAD overload, which is the one that carries `getAuthTag`.
const gcmCipher = (key: Buffer, nonce: Buffer) => createCipheriv("aes-256-gcm", key, nonce);
type GcmCipher = ReturnType<typeof gcmCipher>;

/** Keys of edits made with no network: their blobs are the only copy of the edit, so no sweep or count of kept copies takes them. */
export const PENDING_KEY_PREFIX = "pending:";
const PENDING_SUFFIX = ".pend";

const isPendingBlob = (name: string): boolean => name.endsWith(PENDING_SUFFIX) || name.endsWith(`${PENDING_SUFFIX}.part`);

function originalPath(uid: string): string {
  const name = createHash("sha256").update(`orig:${uid}`).digest("hex");
  return join(originalDir(), `${name}${uid.startsWith(PENDING_KEY_PREFIX) ? PENDING_SUFFIX : ".bin"}`);
}

let pendingKeyOf: ((uid: string) => string | null) | null = null;

/**
 * Names the blob of an edit waiting to upload for a file, which every read of that file's stored
 * bytes then gets instead of its kept copy. Writes and deletes always take the uid's own blob.
 */
export function setPendingOriginals(lookup: ((uid: string) => string | null) | null): void {
  pendingKeyOf = lookup;
}

/** The blob a read of `uid` takes: its waiting edit's when it has one, else its own. */
function readPath(uid: string): string {
  if (pendingKeyOf && !uid.startsWith(PENDING_KEY_PREFIX)) {
    const key = pendingKeyOf(uid);
    if (key) return originalPath(key);
  }
  return originalPath(uid);
}

/** Whether this photo's original, or a file's waiting edit, is stored and complete. */
export function originalHas(uid: string): boolean {
  if (!isReady()) return false;
  try {
    return existsSync(readPath(uid));
  } catch {
    return false;
  }
}

/** Whether the uid's own blob is stored, whatever edit waits for it. */
export function originalOwnHas(uid: string): boolean {
  if (!isReady()) return false;
  try {
    return existsSync(originalPath(uid));
  } catch {
    return false;
  }
}

/** The stored original's plaintext bytes, or null on a miss / unreadable entry. */
export function originalGet(uid: string): Buffer | null {
  if (!isReady()) return null;
  const path = readPath(uid);
  if (!existsSync(path)) return null;
  try {
    return unseal(readFileSync(path));
  } catch {
    return null; // tampered or written under a previous key
  }
}

/**
 * The stored original's plaintext size, taken from the blob's length on disk rather
 * than its contents. Null when nothing usable is stored for this uid.
 *
 * This is what lets a caller apply a size limit before it commits to the file: reading
 * an original costs roughly twice its size in memory (the sealed bytes and the
 * plaintext), which for a pinned video is exactly the cost a limit exists to refuse.
 */
export function originalSize(uid: string): number | null {
  if (!isReady()) return null;
  try {
    const size = statSync(readPath(uid)).size;
    return size > SEAL_OVERHEAD ? size - SEAL_OVERHEAD : null;
  } catch {
    return null; // absent, or unreadable
  }
}

/** When the stored original was written, in ms; null when nothing is stored for this uid. */
export function originalStoredAt(uid: string): number | null {
  if (!isReady()) return null;
  try {
    return statSync(originalPath(uid)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Drop one stored original. `true` when bytes were actually reclaimed.
 *
 * A `.part` from an interrupted transfer goes with it: it is invisible to
 * `originalHas`, so unpinning is the only thing that would ever come back for it, and
 * leaving it would hold disk the user asked to have back.
 */
export function originalDelete(uid: string): boolean {
  if (!dataDir) return false;
  const path = originalPath(uid);
  let reclaimed = false;
  for (const candidate of [path, `${path}.part`]) {
    try {
      if (!existsSync(candidate)) continue;
      rmSync(candidate, { force: true });
      reclaimed = true;
    } catch {
      /* a delete that failed leaves the blob; the next unpin or sign-out takes it */
    }
  }
  return reclaimed;
}

/**
 * Decrypt one stored original straight into `dest`, a chunk at a time. Answers the
 * plaintext byte count.
 *
 * The read-side counterpart to `OriginalSealer`. `originalGet` has to hold the sealed
 * bytes and the whole plaintext at once, which for the largest originals is the very
 * cost the viewer's in-memory cap exists to refuse; this holds one chunk of each.
 *
 * GCM proves a blob intact only at the end, so what lands in `dest` is unverified until
 * the final call returns. A blob that fails that check has by then already put plaintext
 * on disk, so the file is deleted before this throws: no caller is ever handed a partial
 * or tampered write to mistake for the photo.
 *
 * `cancelled` is polled between chunks, so a viewer that has moved on stops the write
 * rather than paying for a photo nobody will look at.
 */
export async function decryptOriginalTo(
  uid: string,
  dest: string,
  cancelled?: () => boolean,
): Promise<number> {
  if (!dataKey) throw new Error("store not initialised");
  const src = readPath(uid);
  const total = statSync(src).size;
  if (total <= SEAL_OVERHEAD) throw new Error("blob truncated");

  // The nonce opens the blob and the tag closes it, and the tag has to be in hand
  // before any ciphertext is fed in, so both are read up front.
  const nonce = Buffer.alloc(NONCE_LEN);
  const tag = Buffer.alloc(TAG_LEN);
  const fd = openSync(src, "r");
  try {
    readSync(fd, nonce, 0, NONCE_LEN, 0);
    readSync(fd, tag, 0, TAG_LEN, total - TAG_LEN);
  } finally {
    closeSync(fd);
  }

  const d = createDecipheriv("aes-256-gcm", dataKey, nonce);
  d.setAuthTag(tag);
  const input = createReadStream(src, { start: NONCE_LEN, end: total - TAG_LEN - 1 });
  const out = guarded(createWriteStream(dest));
  let plainBytes = 0;
  try {
    for await (const chunk of input) {
      if (cancelled?.()) throw new Error("CANCELLED");
      const plain = d.update(chunk as Buffer);
      plainBytes += plain.length;
      // Respect backpressure so a large original cannot balloon the write buffer.
      await writeChunk(out, plain);
    }
    const tail = d.final(); // throws unless the whole blob authenticates
    plainBytes += tail.length;
    if (tail.length) out.write(tail);
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    return plainBytes;
  } catch (e) {
    input.destroy();
    // On Windows an open handle blocks the delete, so the stream is closed first.
    if (!out.destroyed) {
      await new Promise<void>((resolve) => {
        out.once("close", () => resolve());
        out.destroy();
      });
    }
    try {
      rmSync(dest, { force: true });
    } catch {
      /* the viewer's release and the startup sweep both come back for it */
    }
    throw e;
  }
}

/**
 * One stored original's plaintext, a chunk at a time, as `decryptOriginalTo` reads it. GCM proves
 * the blob only at its end, so a reader that keeps what it got must wait for the last chunk: a
 * blob that fails the check throws there.
 */
export async function* originalStream(uid: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  if (!dataKey) throw new Error("store not initialised");
  const src = readPath(uid);
  const total = statSync(src).size;
  if (total <= SEAL_OVERHEAD) throw new Error("blob truncated");
  const nonce = Buffer.alloc(NONCE_LEN);
  const tag = Buffer.alloc(TAG_LEN);
  const fd = openSync(src, "r");
  try {
    readSync(fd, nonce, 0, NONCE_LEN, 0);
    readSync(fd, tag, 0, TAG_LEN, total - TAG_LEN);
  } finally {
    closeSync(fd);
  }
  const d = createDecipheriv("aes-256-gcm", dataKey, nonce);
  d.setAuthTag(tag);
  const input = createReadStream(src, { start: NONCE_LEN, end: total - TAG_LEN - 1 });
  try {
    for await (const chunk of input) {
      if (signal?.aborted) throw new Error("CANCELLED");
      const plain = d.update(chunk as Buffer);
      if (plain.length) yield plain;
    }
    const tail = d.final();
    if (tail.length) yield tail;
  } finally {
    input.destroy();
  }
}

/**
 * Drop every stored original, whatever any list says is pinned, and answer how many
 * were reclaimed. A `.part` from an interrupted transfer goes with them.
 *
 * The blobs are content-addressed, so a name on disk cannot be turned back into a uid:
 * freeing what is genuinely stored has to be a sweep of the directory. That is also
 * what makes it the honest answer to "free up everything", because a pin list that was
 * torn, or written under a previous key, reads as empty and names none of them.
 */
export function originalDeleteAll(): number {
  if (!dataDir) return 0;
  let removed = 0;
  try {
    for (const name of readdirSync(originalDir())) {
      if (isPendingBlob(name)) continue;
      try {
        rmSync(join(originalDir(), name), { force: true });
        if (name.endsWith(".bin")) removed++;
      } catch {
        /* a blob that will not delete stays; the next sweep or sign-out takes it */
      }
    }
  } catch {
    /* no directory yet: nothing is stored */
  }
  return removed;
}

/**
 * What the stored originals cost on disk, and how many there are. Reported as the
 * plaintext total, so it matches the sizes the rest of the app talks about; the
 * seal's fixed overhead per blob is subtracted rather than measured.
 */
export function originalUsage(): { bytes: number; count: number } {
  if (!dataDir) return { bytes: 0, count: 0 };
  let bytes = 0;
  let count = 0;
  try {
    for (const name of readdirSync(originalDir())) {
      if (!name.endsWith(".bin")) continue; // never count a `.part` still being written
      try {
        const size = statSync(join(originalDir(), name)).size;
        if (size > SEAL_OVERHEAD) {
          bytes += size - SEAL_OVERHEAD;
          count++;
        }
      } catch {
        /* a blob that vanished mid-walk simply does not count */
      }
    }
  } catch {
    /* no directory yet: nothing is stored */
  }
  return { bytes, count };
}

/**
 * A streaming writer for one original.
 *
 * GCM is a stream mode, so the ciphertext can be emitted chunk by chunk and the tag
 * appended at the end; the blob layout is byte-for-byte the one `seal` produces, and
 * `unseal` reads it back with no special case.
 *
 * It writes to a `.part` file and renames on completion, so an interrupted download
 * can never leave a blob that `originalHas` would report as ready.
 */
export class OriginalSealer {
  private readonly dest: string;
  private readonly part: string;
  private readonly cipher: GcmCipher;
  private readonly file: ReturnType<typeof createWriteStream>;
  private plainBytes = 0;
  private done = false;

  constructor(uid: string) {
    if (!isReady()) throw new Error("store not initialised");
    mkdirSync(originalDir(), { recursive: true });
    this.dest = originalPath(uid);
    this.part = `${this.dest}.part`;
    const nonce = randomBytes(NONCE_LEN);
    this.cipher = gcmCipher(dataKey as Buffer, nonce);
    this.file = guarded(createWriteStream(this.part));
    this.file.write(nonce);
  }

  /** Seal and append one chunk, honouring backpressure so the buffer stays flat. */
  write(chunk: Uint8Array): Promise<void> | void {
    this.plainBytes += chunk.byteLength;
    return writeChunk(this.file, this.cipher.update(chunk));
  }

  /** Close the blob and publish it. Returns the plaintext byte count. */
  async finish(): Promise<number> {
    const tail = Buffer.concat([this.cipher.final(), this.cipher.getAuthTag()]);
    this.file.write(tail);
    await new Promise<void>((resolve, reject) => {
      // Close ourselves and wait for the flush; `end(cb)` cannot hang the way
      // waiting on someone else to close the stream could.
      this.file.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    renameSync(this.part, this.dest);
    this.done = true;
    return this.plainBytes;
  }

  /** Abandon a partial blob. Safe to call after `finish`, and safe to call twice. */
  async abort(): Promise<void> {
    if (this.done) return;
    this.done = true;
    if (!this.file.destroyed) {
      await new Promise<void>((resolve) => {
        this.file.once("close", () => resolve());
        this.file.destroy();
      });
    }
    try {
      // On Windows an open handle blocks the delete, which is why the stream is
      // closed above rather than left to the caller.
      rmSync(this.part, { force: true });
    } catch {
      /* a leftover `.part` is inert: it is never read and the next attempt overwrites it */
    }
  }
}
