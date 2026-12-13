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

// The account's Proton Drive "My files" as a file browser: its folders and files listed,
// searched by name, renamed, made, moved to the Drive trash, uploaded into and downloaded
// from, and what of a selection Copy or Move to Photos would take. The app's own
// `Photos for Proton` folder, where the shared backup lives, is never shown and never changed.

import { createReadStream, existsSync } from "node:fs";
import { lstat, mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";

import { NodeType } from "@protontech/drive-sdk";
import sharp from "sharp";

import { APP_FOLDER } from "./driveData.ts";
import { documentMediaType, extOfName, namedMediaType, PLAYABLE_AUDIO, UNKNOWN_MEDIA_TYPE } from "./documentTypes.ts";
import { headMatches, isMediaFile, needsHead } from "./fileTypes.ts";
import { activeRevisionOf, nodeDurationMs, nodeName } from "./nodes.ts";
import { nodeDetails, saveDetails, type NodeDetails } from "./nodeDetails.ts";
import type { KeptListings } from "./myFilesKept.ts";
import type { KeptIndex } from "./myFilesIndex.ts";
import { PIN_GONE } from "./myFilesOffline.ts";
import { ReadJobs, type ReadStatus } from "./myFilesReads.ts";
import { keepFailedShares, readSharedNodes } from "./sharedListing.ts";
import { openDownloader } from "./downloadSlots.ts";
import { cloudEditorSource, type CloudEditorSource } from "./editor.ts";
import { copyVersion, listVersions, readVersion, restoreVersion, versionCopyName, type FileVersion } from "./myFilesVersions.ts";
import { encodeWithExif, exifOf } from "./editExif.ts";
import {
  editFitsRevision,
  saveEditedToMyFiles,
  videoEditSourceInfo,
  type MyFilesEditSaved,
  type SaveEditInput,
  type VideoEditSource,
} from "./videoEdit.ts";
import {
  CHANGED,
  currentRevision,
  downloadRevision,
  isProtonNative,
  holdZipOnDrive,
  readContent,
  readZipListing,
  saveEditedPhoto,
  saveEditedPhotoCopy,
  saveText,
  webUrl,
  type ContentKind,
  type FileContent,
  type ZipUse,
  type OpenedKeep,
  type SavedText,
} from "./myFilesContent.ts";
import { byNameAlone, downloadMyFiles, readDriveHead, safeName, uniqueRel, type HeadCheck, type MyFileItem } from "./myFilesImport.ts";
import { listDevices, type DeviceEntry } from "./myFilesDevices.ts";
import { foldText } from "./searchFold.ts";
import {
  maySharedWrite,
  onOtherVolume,
  READ_ONLY,
  sharedAt,
  sharedBy,
  sharedPlace,
  sharedRole,
  sharedUid,
  type SharedRole,
  type SharedSide,
  type SharedWrite,
  volumeOf,
} from "./myFilesShared.ts";
import type { ZipListing } from "./zipListing.ts";
import type { HeldZip } from "./zipEntryStream.ts";
import { extractZip, readZipEntry, saveZipEntry, zipRecordAt } from "./zipEntry.ts";
import { SDK_STALL_MS, untilIdle, withStallGuard } from "./stallGuard.ts";
import { isTransient } from "./transient.ts";
import { folderAlbum } from "./takeout.ts";
import { frameKey, makeThumbnails, mediaAttributes, ownFrames, thumbnailPair, type ShellMediaInfo } from "./upload.ts";

/** The media type the player plays a file of this name with: a video's, or a sound's the webview decodes; null for anything else. */
export function playableMediaType(name: string, mediaTypeOf: (name: string) => string | null): string | null {
  const video = mediaTypeOf(name);
  if (video?.startsWith("video/")) return video;
  return PLAYABLE_AUDIO.has(extOfName(name)) ? documentMediaType(name) : null;
}

/** What a refused call answers with, for the window to put in words. */
export const NAME_TAKEN = "NAME_TAKEN";
export const PROTECTED = "PROTECTED";
export const BAD_NAME = "BAD_NAME";
export const BUSY = "BUSY";
export const NOT_FOUND = "NOT_FOUND";

/** One folder or file as the browser shows it. */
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
  offline?: true;
  /** On a computer that syncs to Drive: only read here, never changed. */
  onDevice?: true;
  /** For an item someone else shares: what the account may do with it, and who shared it. */
  role?: SharedRole;
  sharedBy?: string;
  sharedAt?: number;
  /** The item shared with the account itself, not one inside it. */
  shareTop?: true;
};

export type MyFilesListing = {
  folderUid: string;
  path: { uid: string; name: string }[];
  items: MyFilesEntry[];
  /** For a folder someone else shares: what the account may do in it. */
  role?: SharedRole;
  /** A folder of a computer that syncs to Drive, its path starting at the computer. */
  onDevice?: true;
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
  /** One per folder that holds photos or videos straight in it, all on one level. */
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

/** One file of an upload into My files, with the folder it goes into. */
export type MyFilesUploadItem = {
  name: string;
  /** The folder it goes into and that folder's path under My files, "" for the top. */
  folderUid: string;
  folderPath: string;
  status: "pending" | "uploading" | "done" | "failed";
  size: number;
  sent: number;
};

export type MyFilesUploadStatus = MyFilesTransferStatus & {
  items: MyFilesUploadItem[];
  /** How many files the run has in all; `items` holds at most UPLOAD_ROWS of them. */
  itemsTotal: number;
};

/** The most rows an upload status carries, so a big folder never makes every poll heavy. */
export const UPLOAD_ROWS = 500;

type UploadRow = MyFilesUploadItem & { file: LocalFile };
const ROW_RANK: Record<MyFilesUploadItem["status"], number> = { uploading: 0, failed: 1, pending: 2, done: 3 };

export type MyFilesBrowserDeps = {
  /** The media type a photo or video name stands for, null for any other file. */
  mediaTypeOf: (name: string) => string | null;
  /** Whether a media file is what its name says, as the import checks it. */
  check?: HeadCheck;
  /** Called on each downloaded file, to mark it as come from the internet. */
  saved?: (path: string) => void;
  now?: () => number;
  /** A client whose nodes come fresh from the server, for a read or save that must see another device's change. */
  fresh?: () => any;
  /** The folders as last read, kept on disk so a folder opens at once on the next start. */
  kept?: KeptListings;
  /** Every name of My files as last read whole, which a search answers from at once. */
  index?: KeptIndex;
  /** The files opened in the viewer, kept so opening one again downloads nothing. */
  opened?: OpenedKeep;
  log?: (line: string) => void;
  /** Told when a change made here may have changed what is on Drive. */
  changed?: () => void;
  /** Reads a zip's entries off Drive. */
  zipListing?: (client: any, uid: string, signal?: AbortSignal) => Promise<ZipListing>;
  /** Holds a zip on Drive open for range reads. */
  zipHold?: (client: any, uid: string, signal: AbortSignal | undefined) => Promise<HeldZip>;
  /** Reads a file's first bytes off Drive; null when it cannot be read in ranges. */
  readHead?: (client: any, uid: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
};



/** The largest original read again only for its EXIF, when the editor's own read is not at hand. */
const EDIT_ORIGINAL_MAX = 256 * 1024 * 1024;

/** How long a folder's listing is reused before it is read again. */
export const LISTING_FRESH_MS = 2 * 60_000;

/** How long a read of the account's computers answers whether a folder is one's root, before a miss reads it again. */
const DEVICES_FRESH_MS = 60_000;
/** How long one search call waits for its walk before it answers with what it has. */
export const SEARCH_WAIT_MS = 1200;
/** How many folders a walk reads at once. */
const WALK_AHEAD = 8;
const DEEPEST = 256;
/** How many files' first bytes a listing reads at once. */
const HEADS_AT_ONCE = 4;
/** How many files' first-byte answers are remembered, each for one revision. */
const HEADS_KEPT = 2000;

const headKey = (node: any): string => `${node.uid}@${activeRevisionOf(node)?.uid ?? ""}`;

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const byKindThenName = (entries: MyFilesEntry[]): MyFilesEntry[] =>
  [...entries].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "folder" ? -1 : 1) || collator.compare(a.name, b.name));

const sharedListing = (side: SharedSide, items: MyFilesEntry[]): MyFilesListing => ({
  folderUid: sharedUid(side),
  path: [{ uid: sharedUid(side), name: "" }],
  items: byKindThenName(items),
});

const idle = (): MyFilesTransferStatus => ({
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  bytesTotal: 0,
  bytesDone: 0,
  cancelled: false,
});

/** A name Drive and every disk can hold, trimmed; throws BAD_NAME otherwise. */
export function checkName(name: unknown): string {
  const out = typeof name === "string" ? name.trim() : "";
  if (!out || out === "." || out === ".." || /[/\\]/.test(out) || /[\u0000-\u001f]/.test(out) || out.length > 255) {
    throw new Error(BAD_NAME);
  }
  return out;
}

/** Drive's code for a name its folder already holds; a rename gets it as a plain ValidationError. */
const ALREADY_EXISTS = 2500;

export function isSameName(e: unknown): boolean {
  const err = e as { name?: string; code?: unknown; message?: unknown } | null;
  if (!err) return false;
  if (err.name === "NodeWithSameNameExistsValidationError") return true;
  if (err.code === ALREADY_EXISTS) return true;
  return typeof err.message === "string" && /with that name already exists/i.test(err.message);
}

const live = (node: any) => !!node && !node.trashTime && (node.type === "file" || node.type === "folder");

/** How many opened files' places are remembered for a save that has to wait for the network. */
const OPENED_PLACES_MAX = 500;

/** A failed look as no node, unless the network failed: that one is thrown, so a save can wait for it. */
const unlessTransient = (e: unknown) => {
  if (isTransient(e)) throw e;
  return null;
};

const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

type Walk = {
  key: string;
  hits: MyFilesHit[];
  finished: boolean;
  abort: AbortController;
  done: Promise<void>;
};

export class MyFilesBrowser {
  readonly client: any;
  private readonly deps: Required<Omit<MyFilesBrowserDeps, "saved" | "fresh" | "kept" | "opened" | "log" | "index" | "changed">> &
    Pick<MyFilesBrowserDeps, "saved" | "kept" | "opened" | "log" | "index" | "changed"> & { fresh: () => any };
  private listings = new Map<string, { at: number; entries: MyFilesEntry[]; appUid: string | null }>();
  private generation = 0;
  private rootUid: string | null = null;
  private walk: Walk | null = null;
  /** The full read that rebuilds the kept index, while it runs. */
  private indexing: { done: Promise<void>; abort: AbortController } | null = null;
  private upload = idle();
  private uploadRows: UploadRow[] = [];
  /** What the host learned of each video of the upload, by path, kept for a retry. */
  private uploadMedia = new Map<string, ShellMediaInfo>();
  private uploadAbort: AbortController | null = null;
  private download = idle();
  private downloadAbort: AbortController | null = null;
  private reads = new ReadJobs<FileContent>();
  /** A version copied or downloaded runs as long as it takes; only an hour with nobody asking after it stops it. */
  private transfers = new ReadJobs<{ uid: string; name: string } | { path: string }>(4, 60 * 60_000);
  private zipSaves = new ReadJobs<ZipSaved>(2, 60 * 60_000);
  /** The items shared with the account at the top of what it can reach of another's Drive, by uid. */
  private sharedRoots: Map<string, { role: SharedRole; sharedBy: string; sharedAt?: number }> | null = null;
  /** What the account shares out of My files, as last read. */
  private sharedOut: Set<string> | null = null;
  private sharedLists = new Map<SharedSide, { at: number; listing: MyFilesListing }>();
  /** The rows of each Shared list as last read; a refresh keeps them for a share that fails on its own. */
  private sharedLast: Record<SharedSide, Map<string, MyFilesEntry> | null> = { by: null, with: null };
  /** The account's computers by their root folder, with their names, as last read. */
  private deviceRoots: { at: number; names: Map<string, string> } | null = null;

  constructor(client: any, deps: MyFilesBrowserDeps) {
    this.client = client;
    this.deps = { check: byNameAlone, now: Date.now, fresh: () => this.client, zipListing: readZipListing, zipHold: holdZipOnDrive, readHead: readDriveHead, ...deps };
  }

  /** Forgets every listing, so the next look reads Drive again; a running search stops. */
  invalidate(): void {
    this.generation++;
    this.listings.clear();
    this.pendingChildren.clear();
    this.sharedLists.clear();
    this.walk?.abort.abort();
    this.walk = null;
    this.deps.index?.markStale();
    this.deps.changed?.();
  }

  /** Stops whatever runs: the search, the upload, the download. */
  stop(): void {
    this.invalidate();
    this.indexing?.abort.abort();
    this.reads.stop();
    this.transfers.stop();
    this.uploadAbort?.abort();
    this.downloadAbort?.abort();
  }

  private async root(): Promise<string> {
    if (!this.rootUid) this.rootUid = (await this.client.getMyFilesRootFolder()).uid as string;
    return this.rootUid!;
  }

  /** A folder's children as entries, from the cache while it is fresh; `fresh` reads Drive. */
  private async children(uid: string, fresh = false, signal?: AbortSignal): Promise<{ entries: MyFilesEntry[]; appUid: string | null }> {
    const kept = this.listings.get(uid);
    if (!fresh && kept && this.deps.now() - kept.at < LISTING_FRESH_MS) return kept;
    if (fresh) return this.readChildren(uid, signal);
    // The search and the index read the same folders: one read serves both.
    let pending = this.pendingChildren.get(uid);
    if (!pending) {
      pending = this.readChildren(uid).finally(() => this.pendingChildren.delete(uid));
      this.pendingChildren.set(uid, pending);
    }
    if (!signal) return pending;
    if (signal.aborted) throw new Error("cancelled");
    return Promise.race([
      pending,
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true })),
    ]);
  }

  private pendingChildren = new Map<string, Promise<{ entries: MyFilesEntry[]; appUid: string | null }>>();

  private async readChildren(uid: string, signal?: AbortSignal): Promise<{ entries: MyFilesEntry[]; appUid: string | null }> {
    const generation = this.generation;
    const rootUid = await this.root();
    const nodes: any[] = [];
    for await (const node of withStallGuard(this.client.iterateFolderChildren(uid, undefined, signal), SDK_STALL_MS, "iterateFolderChildren(my files)")) {
      if (signal?.aborted) throw new Error("cancelled");
      nodes.push(node);
    }
    await this.sniffHeads(nodes, signal);
    const entries: MyFilesEntry[] = [];
    let appUid: string | null = null;
    for (const node of nodes) {
      const entry = this.entryOf(node);
      if (!entry) continue;
      if (uid === rootUid && entry.kind === "folder" && entry.name === APP_FOLDER) {
        appUid = entry.uid;
        continue;
      }
      entries.push(entry);
    }
    const listing = { at: this.deps.now(), entries, appUid };
    // A listing read across an invalidation may already be out of date.
    if (generation === this.generation) this.listings.set(uid, listing);
    return listing;
  }

  private entryOf(node: any): MyFilesEntry | null {
    try {
      if (!live(node) || typeof node.uid !== "string") return null;
      const name = nodeName(node) || "Unnamed";
      if (node.type === "folder") {
        const changedMs = node.modificationTime ? new Date(node.modificationTime).getTime() : NaN;
        return { uid: node.uid, name, kind: "folder", isMedia: false, ...(Number.isFinite(changedMs) ? { modifiedMs: changedMs } : {}) };
      }
      const rev = activeRevisionOf(node);
      const size = Number(rev?.claimedSize ?? rev?.storageSize ?? node.totalStorageSize ?? NaN);
      const at = rev?.claimedModificationTime ?? node.modificationTime;
      const modifiedMs = at ? new Date(at).getTime() : NaN;
      const stored = typeof node.mediaType === "string" && node.mediaType !== UNKNOWN_MEDIA_TYPE ? node.mediaType : undefined;
      // A name photos share with other files (`.ts` source, a `.raw` dump) is a photo or video only when Drive's type or its first bytes say so.
      const named = this.deps.mediaTypeOf(name);
      const taken = !named || !needsHead(name) ? true : stored ? /^(image|video)\//.test(stored) : this.heads.get(headKey(node));
      const byName = taken ? named : null;
      // Undecided, the type is left out so the window can still tell it by the bytes it reads.
      const mediaType = byName ?? stored ?? (taken === undefined ? undefined : documentMediaType(name)) ?? undefined;
      return {
        uid: node.uid,
        name,
        kind: "file",
        isMedia: !!byName,
        ...(mediaType ? { mediaType } : {}),
        ...(Number.isFinite(size) ? { size } : {}),
        ...(Number.isFinite(modifiedMs) ? { modifiedMs } : {}),
        ...(typeof rev?.uid === "string" ? { revisionUid: rev.uid } : {}),
      };
    } catch {
      return null;
    }
  }

  /** What the first bytes of each file said, by revision: whether it is the photo or video its name stands for. */
  private heads = new Map<string, boolean>();

  /** The key of a file whose name and stored type leave open whether it is a photo or video, and whose first bytes are not read yet. */
  private unsniffed(node: any): string | null {
    if (!live(node) || node.type !== "file" || typeof node.uid !== "string") return null;
    const name = nodeName(node) || "";
    if (!needsHead(name) || !this.deps.mediaTypeOf(name)) return null;
    if (typeof node.mediaType === "string" && node.mediaType !== UNKNOWN_MEDIA_TYPE) return null;
    const key = headKey(node);
    return this.heads.has(key) ? null : key;
  }

  /** Reads the first bytes of the files their name and stored type leave open, a few at once; one that cannot be read is no photo or video. */
  private async sniffHeads(nodes: any[], signal?: AbortSignal): Promise<void> {
    const open = nodes.flatMap((node) => {
      const key = this.unsniffed(node);
      return key ? [{ node, key }] : [];
    });
    for (let i = 0; i < open.length; i += HEADS_AT_ONCE) {
      if (signal?.aborted) throw new Error("cancelled");
      await Promise.all(
        open.slice(i, i + HEADS_AT_ONCE).map(async ({ node, key }) => {
          // A failed read is not kept: the next listing asks again.
          const head = await this.deps.readHead(this.client, node.uid, signal).catch(() => undefined);
          if (head === undefined) return;
          this.heads.set(key, !!head && headMatches(nodeName(node) || "", head));
          if (this.heads.size > HEADS_KEPT) this.heads.delete(this.heads.keys().next().value!);
        }),
      );
    }
  }

  /** The app's own folder, read afresh from the root. */
  private async appFolder(fresh: boolean): Promise<string | null> {
    return (await this.children(await this.root(), fresh)).appUid;
  }

  /** The nodes from the root, or the first of `tops` met, down to `uid`; NOT_FOUND for one gone or in the trash. */
  private async lineage(uid: string, tops?: ReadonlyMap<string, unknown>): Promise<any[]> {
    const out: any[] = [];
    let at: string | undefined = uid;
    while (at && out.length < DEEPEST) {
      const node: any = await this.client.getNode(at).catch(unlessTransient);
      if (!node || node.trashTime) throw new Error(NOT_FOUND);
      out.unshift(node);
      if (tops?.has(node.uid)) break;
      at = node.parentUid;
    }
    return out;
  }

  /** The nodes from the item shared with the account down to `uid`; PROTECTED for a node it holds no share above. */
  private async sharedLineage(uid: string): Promise<any[]> {
    const known = this.sharedRoots;
    const roots = known ?? (await this.readSharedWithMe()).roots;
    const nodes = await this.lineage(uid, roots);
    if (roots.has(nodes[0]?.uid)) return nodes;
    // A share taken up since the list was read.
    if (!known) throw new Error(PROTECTED);
    const again = (await this.readSharedWithMe()).roots;
    const retried = await this.lineage(uid, again);
    if (!again.has(retried[0]?.uid)) throw new Error(PROTECTED);
    return retried;
  }

  /** Whether a lineage is of an item someone else shares with the account. */
  private isShared(nodes: any[]): boolean {
    return !!this.sharedRoots?.has(nodes[0]?.uid);
  }

  /** The account's computers, read from Drive; what they sync is browsed here read-only. */
  async devices(signal?: AbortSignal): Promise<DeviceEntry[]> {
    const list = await listDevices(this.client, signal);
    const names = new Map(list.filter((d) => d.rootFolderUid).map((d) => [d.rootFolderUid, d.name]));
    this.deviceRoots = { at: this.deps.now(), names };
    return list;
  }

  /** Whether `uid` is the root folder of one of the account's computers; a miss reads them again, at most once a minute. */
  private async isDeviceRoot(uid: string | undefined): Promise<boolean> {
    if (!uid) return false;
    const known = this.deviceRoots;
    if (known?.names.has(uid)) return true;
    if (known && this.deps.now() - known.at < DEVICES_FRESH_MS) return false;
    await this.devices();
    return !!this.deviceRoots?.names.has(uid);
  }

  /** Whether a lineage is of a computer's synced folders, as far as `guard` let it through. */
  private onDevice(nodes: any[]): boolean {
    return !!this.deviceRoots?.names.has(nodes[0]?.uid);
  }

  /** The nodes from a computer's root folder down to `uid`; PROTECTED for one under no computer. */
  private async deviceLineage(uid: string): Promise<any[]> {
    const nodes = await this.lineage(uid);
    if (!(await this.isDeviceRoot(nodes[0]?.uid))) throw new Error(PROTECTED);
    return nodes;
  }

  /**
   * Which of `uids` lie on one of the account's computers, a computer's root folder included.
   * Uids on `skipVolume` are not looked at, unless My files shares that volume.
   */
  async onComputers(uids: readonly string[], skipVolume?: string): Promise<Set<string>> {
    const out = new Set<string>();
    const rootUid = await this.root();
    const skip = skipVolume && skipVolume !== volumeOf(rootUid) ? skipVolume : null;
    const tops = new Map<string, string>();
    for (const uid of new Set(uids)) {
      if (!uid || (skip && volumeOf(uid) === skip)) continue;
      const passed: string[] = [];
      let top: string | null = null;
      let at: string | undefined = uid;
      for (let depth = 0; at && depth < DEEPEST; depth++) {
        const known = tops.get(at);
        if (known !== undefined) {
          top = known;
          break;
        }
        passed.push(at);
        const node: any = await this.client.getNode(at).catch(unlessTransient);
        if (!node) break;
        const parentUid: unknown = node.parentUid;
        if (typeof parentUid !== "string" || !parentUid) {
          top = String(node.uid ?? at);
          break;
        }
        at = parentUid;
      }
      if (top === null) continue;
      for (const p of passed) tops.set(p, top);
      if (top !== rootUid && (await this.isDeviceRoot(top))) out.add(uid);
    }
    return out;
  }

  /**
   * As `guard`, and READ_ONLY for a change the role on an item someone else shares does not allow,
   * or for any change on a computer but, with `deviceOk`, one below the computer's own folder.
   */
  private async writable(uid: string, rootOk: boolean, kind: SharedWrite, fresh = true, deviceOk = false): Promise<any[]> {
    const nodes = await this.guard(uid, rootOk, fresh);
    if (this.onDevice(nodes) && !(deviceOk && nodes.length > 1)) throw new Error(READ_ONLY);
    const role = this.isShared(nodes) ? this.sharedRoots!.get(nodes[0].uid)!.role : null;
    if (role && !maySharedWrite(role, kind, nodes.length === 1)) throw new Error(READ_ONLY);
    return nodes;
  }

  /** A folder uid as the window gives it, the Shared place's prefix taken off; PROTECTED for a list of that place. */
  private driveFolder(folderUid: string | undefined): string | undefined {
    const shared = sharedPlace(folderUid);
    if (!shared) return folderUid;
    if (!shared.uid) throw new Error(PROTECTED);
    return shared.uid;
  }

  /** For a node someone else shares with the account: the nodes from the item shared down to it, and the role there; null for one of My files. */
  async sharedChain(uid: string): Promise<{ nodes: any[]; role: SharedRole } | null> {
    if (!onOtherVolume(uid, await this.root())) return null;
    const nodes = await this.sharedLineage(uid);
    return { nodes, role: this.sharedRoots!.get(nodes[0].uid)!.role };
  }

  /** Whether a node lies on a volume someone else shares, as far as known without asking Drive. */
  isOthers(uid: string): boolean {
    return !!this.rootUid && onOtherVolume(uid, this.rootUid);
  }

  /**
   * Throws PROTECTED for the app's folder, anything in it, the root unless `rootOk`, and anything
   * outside My files that is neither shared with the account nor on one of its computers.
   */
  private async guard(uid: string, rootOk: boolean, fresh = true): Promise<any[]> {
    const rootUid = await this.root();
    if (uid === rootUid) {
      if (!rootOk) throw new Error(PROTECTED);
      return [await this.client.getMyFilesRootFolder()];
    }
    if (onOtherVolume(uid, rootUid)) {
      return this.sharedLineage(uid).catch((e: unknown) => {
        if (e instanceof Error && e.message === PROTECTED) return this.deviceLineage(uid).catch(() => Promise.reject(e));
        throw e;
      });
    }
    const nodes = await this.lineage(uid);
    if (nodes[0]?.uid !== rootUid) {
      if (await this.isDeviceRoot(nodes[0]?.uid)) return nodes;
      throw new Error(PROTECTED);
    }
    const appUid = await this.appFolder(fresh);
    if (appUid && nodes.some((n) => n.uid === appUid)) throw new Error(PROTECTED);
    this.notePlace(nodes);
    return nodes;
  }

  /** Files opened or read here, with their folder as Drive gave it then, newest last. */
  private opened = new Map<string, { name: string; mediaType?: string; parentUid: string }>();

  private notePlace(nodes: any[]): void {
    const entry = nodes.length >= 2 ? this.entryOf(nodes[nodes.length - 1]) : null;
    const parentUid = nodes[nodes.length - 2]?.uid;
    if (entry?.kind !== "file" || typeof parentUid !== "string") return;
    this.opened.delete(entry.uid);
    this.opened.set(entry.uid, { name: entry.name, ...(entry.mediaType ? { mediaType: entry.mediaType } : {}), parentUid });
    if (this.opened.size > OPENED_PLACES_MAX) this.opened.delete(this.opened.keys().next().value!);
  }

  /**
   * A folder of My files, the root when no uid is given: folders first, then files, by name.
   * `fresh` reads it from Drive, for a change made elsewhere, such as a move into Photos.
   */
  async browse(folderUid?: string, signal?: AbortSignal, fresh = false): Promise<MyFilesListing> {
    const shared = sharedPlace(folderUid);
    if (shared) return this.browseShared(shared.side, shared.uid, signal, fresh);
    const rootUid = await this.root();
    const uid = folderUid || rootUid;
    // A folder someone else shares, asked for by its own uid, is shown as the Shared place shows it.
    if (onOtherVolume(uid, rootUid)) return this.browseShared("with", uid, signal, fresh);
    const nodes = await this.guard(uid, true, false);
    if (nodes[nodes.length - 1]?.type !== "folder") throw new Error(NOT_FOUND);
    if (this.onDevice(nodes)) return this.browseDevice(nodes, fresh, signal);
    const path = nodes.map((n, i) => ({ uid: n.uid as string, name: i === 0 ? "" : nodeName(n) || "Unnamed" }));
    const { entries } = await this.children(uid, fresh, signal);
    const items = byKindThenName(entries);
    const listing = { folderUid: uid, path, items };
    if (!this.isShared(nodes)) this.deps.kept?.put(listing, this.deps.now(), uid === rootUid);
    return listing;
  }

  /** A folder on one of the account's computers, its path starting at the computer, never kept for offline use. */
  private async browseDevice(nodes: any[], fresh: boolean, signal?: AbortSignal): Promise<MyFilesListing> {
    const uid = nodes[nodes.length - 1].uid as string;
    const path = nodes.map((n, i) => ({
      uid: n.uid as string,
      name: i === 0 ? (this.deviceRoots?.names.get(n.uid) ?? "") : nodeName(n) || "Unnamed",
    }));
    const { entries } = await this.children(uid, fresh, signal);
    const items = byKindThenName(entries.map((e) => ({ ...e, onDevice: true as const })));
    return { folderUid: uid, path, items, onDevice: true };
  }

  /** Items shared with the account, each with its role and who shared it; the roots their folders are read under. */
  private async readSharedWithMe(signal?: AbortSignal): Promise<{ roots: NonNullable<MyFilesBrowser["sharedRoots"]>; items: MyFilesEntry[] }> {
    const { nodes, failedUids } = await readSharedNodes(this.client, true, signal);
    await this.sniffHeads(nodes, signal);
    const roots: NonNullable<MyFilesBrowser["sharedRoots"]> = new Map();
    let items: MyFilesEntry[] = [];
    for (const node of nodes) {
      const entry = this.entryOf(node);
      if (!entry) continue;
      const root = { role: sharedRole(node), sharedBy: sharedBy(node), sharedAt: sharedAt(node) };
      roots.set(entry.uid, root);
      items.push({
        ...entry,
        role: root.role,
        ...(root.sharedBy ? { sharedBy: root.sharedBy } : {}),
        ...(root.sharedAt ? { sharedAt: root.sharedAt } : {}),
        shareTop: true,
      });
    }
    items = this.keepFailed("with", items, failedUids);
    for (const item of items) {
      const root = roots.has(item.uid) ? null : this.sharedRoots?.get(item.uid);
      if (root) roots.set(item.uid, root);
    }
    this.sharedRoots = roots;
    return { roots, items };
  }

  /** What the account shares out of My files, without the app's own folder or anything in it. */
  private async readSharedByMe(signal?: AbortSignal): Promise<{ uids: Set<string>; items: MyFilesEntry[] }> {
    const { nodes, failedUids } = await readSharedNodes(this.client, false, signal);
    await this.sniffHeads(nodes, signal);
    const rootUid = await this.root();
    const appUid = await this.appFolder(false);
    let items: MyFilesEntry[] = [];
    for (const node of nodes) {
      const entry = this.entryOf(node);
      if (!entry || entry.uid === rootUid) continue;
      const chain = await this.lineage(entry.uid).catch(() => null);
      if (!chain || chain[0]?.uid !== rootUid || (appUid && chain.some((n) => n.uid === appUid))) continue;
      items.push(entry);
    }
    items = this.keepFailed("by", items, failedUids);
    const uids = new Set(items.map((i) => i.uid));
    this.sharedOut = uids;
    return { uids, items };
  }

  /** A complete read's rows, plus the last row of each share that would not load; they become the rows kept next time. */
  private keepFailed(side: SharedSide, items: MyFilesEntry[], failedUids: string[]): MyFilesEntry[] {
    const rows = keepFailedShares(items, failedUids, this.sharedLast[side]);
    if (failedUids.length > 0) this.deps.log?.(`[myfiles] shared_partial side=${side} failed=${failedUids.length}\n`);
    this.sharedLast[side] = new Map(rows.map((r) => [r.uid, r]));
    return rows;
  }

  /** A list of the Shared place, or a folder opened from it, its path starting at the list. */
  private async browseShared(side: SharedSide, uid: string | undefined, signal?: AbortSignal, fresh = false): Promise<MyFilesListing> {
    if (!uid) {
      const kept = this.sharedLists.get(side);
      if (!fresh && kept && this.deps.now() - kept.at < LISTING_FRESH_MS) return kept.listing;
      const { items } = side === "with" ? await this.readSharedWithMe(signal) : await this.readSharedByMe(signal);
      const listing = sharedListing(side, items);
      this.sharedLists.set(side, { at: this.deps.now(), listing });
      return listing;
    }
    const nodes = await this.guard(uid, false, false);
    if (nodes[nodes.length - 1]?.type !== "folder") throw new Error(NOT_FOUND);
    let from = 0;
    let role: SharedRole | undefined;
    if (side === "with") {
      if (!this.isShared(nodes)) throw new Error(NOT_FOUND);
      role = this.sharedRoots!.get(nodes[0].uid)!.role;
    } else {
      const out = this.sharedOut ?? (await this.readSharedByMe(signal)).uids;
      from = nodes.findIndex((n) => out.has(n.uid));
      if (from < 0) throw new Error(NOT_FOUND);
    }
    const path = [
      { uid: sharedUid(side), name: "" },
      ...nodes.slice(from).map((n) => ({ uid: sharedUid(side, n.uid as string), name: nodeName(n) || "Unnamed" })),
    ];
    const { entries } = await this.children(uid, fresh, signal);
    const items = byKindThenName(role ? entries.map((e) => ({ ...e, role })) : entries);
    return { folderUid: sharedUid(side, uid), path, items, ...(role ? { role } : {}) };
  }

  /** A file or folder of My files as a listing shows it, with the folder it is in; for keeping it offline. */
  async offlineEntry(uid: string): Promise<MyFilesEntry & { parentUid: string }> {
    const client = this.deps.fresh();
    const rootUid = await this.root();
    if (onOtherVolume(uid, rootUid)) throw new Error(PIN_GONE);
    const appUid = await this.appFolder(false);
    const chain: any[] = [];
    for (let at: string | undefined = uid; at && chain.length < DEEPEST; at = chain[0].parentUid) {
      const node: any = await client.getNode(at);
      if (!node || node.trashTime || node.uid === appUid) throw new Error(PIN_GONE);
      chain.unshift(node);
      if (node.uid === rootUid) break;
    }
    await this.sniffHeads(chain.slice(-1));
    const entry = this.entryOf(chain[chain.length - 1]);
    if (chain[0]?.uid !== rootUid || chain.length < 2 || !entry) throw new Error(PIN_GONE);
    return { ...entry, parentUid: String(chain[chain.length - 2].uid) };
  }

  /** The revision a file was at when its folder was last read, here or on disk; undefined for one not seen. */
  revisionOf(uid: string): string | undefined {
    for (const listing of this.listings.values()) {
      const found = listing.entries.find((e) => e.uid === uid);
      if (found) return found.revisionUid;
    }
    return this.deps.kept?.revisionOf(uid);
  }

  /** A file's name, type and folder as last read here, on opening it, in a listing, a search or on disk, without asking Drive; null for one not seen. */
  placeOf(uid: string): { name: string; mediaType?: string; parentUid: string } | null {
    const opened = this.opened.get(uid);
    if (opened) return opened;
    for (const [folderUid, listing] of this.listings) {
      const found = listing.entries.find((e) => e.uid === uid);
      if (found?.kind === "file") return { name: found.name, mediaType: found.mediaType, parentUid: folderUid };
    }
    const hit = this.walk?.hits.find((h) => h.uid === uid);
    if (hit?.kind === "file") return { name: hit.name, mediaType: hit.mediaType, parentUid: hit.parentUid };
    const kept = this.deps.kept?.placeOf(uid);
    return kept?.entry.kind === "file" ? { name: kept.entry.name, mediaType: kept.entry.mediaType, parentUid: kept.parentUid } : null;
  }

  /** The EXIF read when the photo editor opened `revision` of `uid`; undefined when it was not. */
  heldExif(uid: string, revision: string): Buffer | null | undefined {
    const held = this.editExif.get(uid);
    return held?.revision === revision ? held.exif : undefined;
  }

  /** A folder as it was last read, the root when no uid is given, without asking Drive; null for one never read. */
  kept(folderUid?: string): MyFilesListing | null {
    const shared = sharedPlace(folderUid);
    if (shared) {
      if (shared.uid) return null;
      const last = this.sharedLast[shared.side];
      return this.sharedLists.get(shared.side)?.listing ?? (last ? sharedListing(shared.side, [...last.values()]) : null);
    }
    return this.deps.kept?.get(folderUid) ?? null;
  }

  async rename(uid: string, name: unknown): Promise<{ uid: string; name: string }> {
    const wanted = checkName(name);
    const nodes = await this.writable(uid, false, "place");
    const parent = nodes[nodes.length - 2];
    if (parent?.uid === (await this.root()) && wanted === APP_FOLDER) throw new Error(PROTECTED);
    try {
      const node = await this.client.renameNode(uid, wanted);
      const done = { uid: node?.uid ?? uid, name: nodeName(node) || wanted };
      this.deps.kept?.update(uid, { name: done.name });
      return done;
    } catch (e) {
      if (isSameName(e)) throw new Error(NAME_TAKEN);
      throw e;
    } finally {
      this.invalidate();
    }
  }

  async createFolder(parentUid: string | undefined, name: unknown): Promise<{ uid: string; name: string }> {
    const wanted = checkName(name);
    const rootUid = await this.root();
    const parent = this.driveFolder(parentUid) || rootUid;
    await this.writable(parent, true, "into");
    if (parent === rootUid && wanted === APP_FOLDER) throw new Error(PROTECTED);
    try {
      const node = await this.client.createFolder(parent, wanted);
      return { uid: node.uid, name: nodeName(node) || wanted };
    } catch (e) {
      if (isSameName(e)) throw new Error(NAME_TAKEN);
      throw e;
    } finally {
      this.invalidate();
    }
  }

  /** Moves to the Drive trash, never deletes; refused whole when one of them is protected. */
  async trash(uids: string[]): Promise<{ uid: string; ok: boolean; error?: string }[]> {
    for (const uid of uids) await this.writable(uid, false, "place", true, true);
    const out: { uid: string; ok: boolean; error?: string }[] = [];
    try {
      for await (const r of withStallGuard(this.client.trashNodes(uids), SDK_STALL_MS, "trashNodes(my files)")) {
        const result = r as any;
        out.push(result.ok ? { uid: result.uid, ok: true } : { uid: result.uid, ok: false, error: String(result.error?.message ?? result.error) });
      }
    } finally {
      this.invalidate();
      this.deps.kept?.remove(out.filter((r) => r.ok).map((r) => r.uid));
    }
    return out;
  }

  /**
   * Names across My files holding `query`, case and accents aside, read breadth first. Answers
   * within about `waitMs` with what it has; asked again for the same query, it carries on from
   * there. A different query stops the walk before it.
   */
  async search(query: string, limit = 200, signal?: AbortSignal, waitMs = SEARCH_WAIT_MS): Promise<MyFilesSearchResult> {
    const folded = foldText(query.trim());
    if (!folded) return { query, hits: [], complete: true };
    const index = this.deps.index;
    if (index?.has()) return this.searchIndex(index, query, folded, limit, signal, waitMs);
    if (index) this.refreshIndex(index);
    const key = `${limit}\u0000${folded}`;
    if (this.walk?.key !== key) {
      this.walk?.abort.abort();
      this.walk = this.startWalk(key, folded, limit);
    }
    const walk = this.walk;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      walk.done,
      new Promise<void>((done) => {
        timer = setTimeout(done, waitMs);
        signal?.addEventListener("abort", () => done(), { once: true });
        walk.abort.signal.addEventListener("abort", () => done(), { once: true });
      }),
    ]);
    clearTimeout(timer);
    const result: MyFilesSearchResult = { query, hits: walk.hits.slice(0, limit), complete: walk.finished };
    if (walk.abort.signal.aborted && !walk.finished) result.cancelled = true;
    return result;
  }

  /**
   * A search answered from the kept index. While the index is read again it waits up to `waitMs`
   * for that, and says it is not complete, so the window asks again and gets the new names.
   */
  private async searchIndex(
    index: KeptIndex,
    query: string,
    folded: string,
    limit: number,
    signal: AbortSignal | undefined,
    waitMs: number,
  ): Promise<MyFilesSearchResult> {
    if (index.due(this.deps.now())) this.refreshIndex(index);
    const running = this.indexing;
    if (running) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        running.done,
        new Promise<void>((done) => {
          timer = setTimeout(done, waitMs);
          signal?.addEventListener("abort", () => done(), { once: true });
        }),
      ]);
      clearTimeout(timer);
    }
    return { query, hits: index.search(folded, limit), complete: this.indexing === null };
  }

  /** Reads every folder of My files, breadth first, and keeps what it found as the index. */
  private refreshIndex(index: KeptIndex): void {
    if (this.indexing) return;
    const abort = new AbortController();
    const started = this.deps.now();
    const generation = this.generation;
    const done = (async () => {
      const entries: MyFilesHit[] = [];
      let level: { uid: string; path: string }[] = [{ uid: await this.root(), path: "" }];
      for (let depth = 0; level.length > 0 && depth <= DEEPEST; depth++) {
        const next: { uid: string; path: string }[] = [];
        for (let i = 0; i < level.length; i += WALK_AHEAD) {
          if (abort.signal.aborted) return;
          const batch = level.slice(i, i + WALK_AHEAD);
          const listed = await Promise.all(batch.map((f) => this.children(f.uid, false, abort.signal)));
          batch.forEach((folder, j) => {
            for (const entry of listed[j].entries) {
              entries.push({
                uid: entry.uid,
                name: entry.name,
                kind: entry.kind,
                isMedia: entry.isMedia,
                ...(entry.mediaType ? { mediaType: entry.mediaType } : {}),
                parentUid: folder.uid,
                parentPath: folder.path,
              });
              if (entry.kind === "folder") next.push({ uid: entry.uid, path: folder.path ? `${folder.path}/${entry.name}` : entry.name });
            }
          });
        }
        level = next;
      }
      if (!abort.signal.aborted) index.replace(entries, started, this.generation !== generation);
    })()
      .catch(() => {
        /* a read that failed leaves the index as it was, read again at the next search */
      })
      .finally(() => {
        if (this.indexing?.abort === abort) this.indexing = null;
      });
    this.indexing = { done, abort };
  }

  private startWalk(key: string, folded: string, limit: number): Walk {
    const abort = new AbortController();
    const walk: Walk = { key, hits: [], finished: false, abort, done: Promise.resolve() };
    walk.done = (async () => {
      let level: { uid: string; path: string }[] = [{ uid: await this.root(), path: "" }];
      while (level.length > 0 && !abort.signal.aborted) {
        const next: { uid: string; path: string }[] = [];
        for (let i = 0; i < level.length && !abort.signal.aborted; i += WALK_AHEAD) {
          const batch = level.slice(i, i + WALK_AHEAD);
          const listed = await Promise.all(batch.map((f) => this.children(f.uid, false, abort.signal).catch(() => null)));
          if (abort.signal.aborted) return;
          batch.forEach((folder, j) => {
            for (const entry of listed[j]?.entries ?? []) {
              if (walk.hits.length < limit && foldText(entry.name).includes(folded)) {
                walk.hits.push({
                  uid: entry.uid,
                  name: entry.name,
                  kind: entry.kind,
                  isMedia: entry.isMedia,
                  ...(entry.mediaType ? { mediaType: entry.mediaType } : {}),
                  parentUid: folder.uid,
                  parentPath: folder.path,
                });
              }
              if (entry.kind === "folder") next.push({ uid: entry.uid, path: folder.path ? `${folder.path}/${entry.name}` : entry.name });
            }
          });
          if (walk.hits.length >= limit) {
            walk.finished = true;
            return;
          }
        }
        level = next;
      }
      if (!abort.signal.aborted) walk.finished = true;
    })().catch(() => {
      abort.abort();
    });
    return walk;
  }

  /**
   * What Copy or Move to Photos would take from a selection of files and folders: its photos
   * and videos, the albums they would go into by the folder each is straight in, and the other
   * files left out. A name starting with `.` inside a chosen folder is left out with everything
   * under it, as the import leaves it.
   */
  async plan(uids: string[], signal?: AbortSignal): Promise<MyFilesPlan> {
    const plan: MyFilesPlan = { media: [], albums: [], skipped: [] };
    const seen = new Set<string>();
    const rootUid = await this.root();
    const take = async (entry: MyFilesEntry, folderUid: string, folderName: string) => {
      if (seen.has(entry.uid)) return;
      seen.add(entry.uid);
      const mediaType = this.deps.mediaTypeOf(entry.name);
      if (mediaType && (await this.deps.check(entry.uid, entry.name))) {
        plan.media.push({ uid: entry.uid, name: entry.name, mediaType, size: entry.size ?? 0, folderUid, folderName });
      } else {
        plan.skipped.push({ name: entry.name });
      }
    };
    const walk = async (uid: string, name: string, depth: number): Promise<void> => {
      if (signal?.aborted) throw new Error("cancelled");
      if (seen.has(uid) || depth > DEEPEST) return;
      seen.add(uid);
      for (const entry of (await this.children(uid, false, signal)).entries) {
        if (entry.name.startsWith(".")) continue;
        if (entry.kind === "folder") await walk(entry.uid, entry.name, depth + 1);
        else await take(entry, uid, name);
      }
    };
    for (const uid of uids) {
      const nodes = await this.guard(uid, true, false);
      const node = nodes[nodes.length - 1];
      if (node.type === "folder") {
        await walk(node.uid, uid === rootUid ? "My files" : nodeName(node) || "Unnamed", 0);
        continue;
      }
      const entry = this.entryOf(node);
      const parent = nodes[nodes.length - 2];
      if (!entry || !parent) continue;
      await take(entry, parent.uid, parent.uid === rootUid ? "My files" : nodeName(parent) || "Unnamed");
    }
    const albums = new Map<string, MyFilesPlan["albums"][number]>();
    for (const item of plan.media) {
      const name = folderAlbum(item.folderName);
      if (!name) continue;
      let album = albums.get(item.folderUid);
      if (!album) albums.set(item.folderUid, (album = { folderUid: item.folderUid, name, photos: 0, videos: 0 }));
      if (item.mediaType.startsWith("video/")) album.videos++;
      else album.photos++;
    }
    plan.albums = [...albums.values()].sort((a, b) => collator.compare(a.name, b.name));
    return plan;
  }

  /** A video or a sound the player plays; the media type is taken from the name, as Drive's own may not say it. */
  async video(uid: string): Promise<{ mediaType: string; durationMs: number | null }> {
    const nodes = await this.guard(uid, false, false);
    const node = nodes[nodes.length - 1];
    const mediaType = node?.type === "file" ? playableMediaType(nodeName(node) || "", this.deps.mediaTypeOf) : null;
    if (!mediaType) throw new Error(NOT_FOUND);
    return { mediaType, durationMs: nodeDurationMs(node) };
  }

  /** The entries of a zip, read from its directory in ranges; nothing in it is extracted. */
  async zip(uid: string, signal?: AbortSignal): Promise<ZipListing> {
    await this.zipNode(uid);
    return this.deps.zipListing(this.deps.fresh(), uid, signal);
  }

  private async zipNode(uid: string): Promise<void> {
    const nodes = await this.guard(uid, false, false);
    const node = nodes[nodes.length - 1];
    if (node?.type !== "file" || extOfName(nodeName(node) || "") !== "zip") throw new Error(NOT_FOUND);
  }

  /** A zip of My files on Drive held open for range reads until closed. */
  async zipHold(uid: string, signal: AbortSignal | undefined): Promise<HeldZip> {
    await this.zipNode(uid);
    return this.deps.zipHold(this.deps.fresh(), uid, signal);
  }

  /** One file of a zip unpacked into memory for the viewer, up to `cap` bytes; polled as `content`. */
  zipEntry(uid: string, index: number, password: string | undefined, cap: number, open: ZipOpener): ReadStatus<FileContent> {
    return this.reads.poll(zipEntryKey(uid, index), (signal, progress) =>
      open(signal, async (read, size) => {
        const bytes = await readZipEntry(read, await zipRecordAt(read, size, index), password, cap, signal, progress);
        return { base64: bytes.toString("base64"), revisionUid: "", size: bytes.length };
      }),
    );
  }

  /** Stops unpacking a file of a zip for the viewer. */
  cancelZipEntry(uid: string, index: number): void {
    this.reads.cancel(zipEntryKey(uid, index));
  }

  /** One file of a zip, or every one (`index` null) into a folder named after `zipName`, saved into `destDir`; polled. */
  zipSave(uid: string, index: number | null, password: string | undefined, destDir: string, zipName: string, open: ZipOpener): ReadStatus<ZipSaved> {
    return this.zipSaves.poll(`${uid}#${index ?? "all"}:${destDir}`, async (signal, progress) => {
      const dest = resolve(destDir);
      if (!isAbsolute(destDir) || !(await stat(dest).catch(() => null))?.isDirectory()) throw new Error(NOT_FOUND);
      const marked = (path: string) => this.deps.saved?.(path);
      return open(signal, async (read, size) =>
        index === null
          ? extractZip(read, size, zipName, dest, password, signal, progress, marked)
          : saveZipEntry(read, await zipRecordAt(read, size, index), password, dest, signal, progress, marked),
      );
    });
  }

  /**
   * A file's content for the viewer, read whole up to the cap of its kind: started by the
   * first call, and polled with the same call until it is in.
   */
  content(uid: string, kind: ContentKind, known?: string): ReadStatus<FileContent> {
    return this.reads.poll(`${uid}:${kind}:${known ?? ""}`, async (signal, progress) => {
      // Reading a file changes nothing, so the app folder's place is taken as last read.
      await this.guard(uid, false, false);
      const { times, ...content } = await readContent(this.deps.fresh(), uid, kind, { signal, keep: this.deps.opened, progress, known });
      const download = times.kept ? "kept" : `${times.download}ms`;
      this.deps.log?.(`[myfiles] read ${kind} size=${content.size} node=${times.node}ms download=${download}\n`);
      return content;
    });
  }

  /** Stops reading a file for the viewer, its current content or one of its versions. */
  cancelContent(uid: string, kind: ContentKind, revisionUid?: string, known?: string): void {
    this.reads.cancel(revisionUid ? `${uid}@${revisionUid}` : `${uid}:${kind}:${known ?? ""}`);
  }

  /** The file's current revision on Drive, for kept bytes shown before it was looked up. */
  async revision(uid: string): Promise<string> {
    await this.guard(uid, false, false);
    return currentRevision(this.deps.fresh(), uid);
  }

  /** What Drive proves about a file or folder: its signers, sizes, times and digest. */
  async details(uid: string): Promise<NodeDetails> {
    const nodes = await this.guard(uid, false, false);
    return nodeDetails(nodes[nodes.length - 1]);
  }

  /** The item's details written as JSON to the file the user picked; without `sensitive`, no names or addresses. */
  async saveDetails(uid: string, path: string, sensitive: boolean): Promise<{ path: string }> {
    const nodes = await this.guard(uid, false, false);
    return saveDetails(nodes[nodes.length - 1], path, sensitive);
  }

  /** The versions Drive keeps of a file, newest first. */
  async versions(uid: string, signal?: AbortSignal): Promise<FileVersion[]> {
    await this.guard(uid, false, false);
    return listVersions(this.deps.fresh(), uid, signal);
  }

  /** An older version for the viewer to show, read only and never kept on disk; polled as `content`. */
  versionContent(uid: string, revisionUid: string, cap: number): ReadStatus<FileContent> {
    return this.reads.poll(`${uid}@${revisionUid}`, async (signal, progress) => {
      await this.guard(uid, false, false);
      const bytes = await readVersion(this.deps.fresh(), uid, revisionUid, cap, signal, progress);
      return { base64: bytes.toString("base64"), revisionUid, size: bytes.length };
    });
  }

  /** An older version made the current one; the listings and their kept copies follow it. */
  async restoreVersion(uid: string, revisionUid: string): Promise<{ revisionUid: string }> {
    await this.writable(uid, false, "content");
    try {
      await restoreVersion(this.deps.fresh(), uid, revisionUid);
      // Drive may take a moment to show the restore, so the listing is told at once.
      this.deps.kept?.update(uid, { revisionUid });
      return { revisionUid };
    } finally {
      this.invalidate();
    }
  }

  /** An older version saved as a new file beside the original; started by the first call and polled with the same call. */
  copyVersion(uid: string, revisionUid: string): ReadStatus<{ uid: string; name: string } | { path: string }> {
    return this.transfers.poll(`copy:${uid}@${revisionUid}`, async () => {
      await this.writable(uid, false, "place");
      try {
        return await copyVersion(this.deps.fresh(), uid, revisionUid, isSameName);
      } finally {
        this.invalidate();
      }
    });
  }

  /** An older version written into `destDir` under the copy's name, never over a file already there; polled as `copyVersion`. */
  downloadVersion(uid: string, revisionUid: string, destDir: string): ReadStatus<{ uid: string; name: string } | { path: string }> {
    return this.transfers.poll(`download:${uid}@${revisionUid}:${destDir}`, (signal) => this.writeVersion(uid, revisionUid, destDir, signal));
  }

  private async writeVersion(uid: string, revisionUid: string, destDir: string, signal: AbortSignal): Promise<{ path: string }> {
    const nodes = await this.guard(uid, false, false);
    const dest = resolve(destDir);
    if (!isAbsolute(destDir) || !(await stat(dest).catch(() => null))?.isDirectory()) throw new Error(NOT_FOUND);
    const client = this.deps.fresh();
    const version = (await listVersions(client, uid)).find((v) => v.uid === revisionUid);
    if (!version) throw new Error(NOT_FOUND);
    for (let attempt = 1; attempt <= 20; attempt++) {
      const path = join(dest, safeName(versionCopyName(nodeName(nodes[nodes.length - 1]), version.createdMs, attempt)));
      const file = await open(path, "wx").catch((e: NodeJS.ErrnoException) => {
        if (e.code === "EEXIST") return null;
        throw e;
      });
      if (!file) continue;
      try {
        const byRevision = { getFileDownloader: (_uid: string, s?: AbortSignal) => client.getFileRevisionDownloader(revisionUid, s) };
        const { downloader } = await openDownloader(byRevision, uid, signal);
        const sink = new WritableStream<Uint8Array>({ write: (chunk) => file.write(chunk).then(() => {}) });
        await downloader.downloadToStream(sink).completion();
        await file.close();
      } catch (e) {
        await file.close().catch(() => {});
        await rm(path, { force: true }).catch(() => {});
        throw e;
      }
      this.deps.saved?.(path);
      return { path };
    }
    throw new Error(NAME_TAKEN);
  }

  /** The viewer's own share of opening a file: drawing it from the bytes. */
  noteOpened(kind: string, ms: number): void {
    this.deps.log?.(`[myfiles] opened ${kind} draw=${Math.round(ms)}ms\n`);
  }

  /** A text written back as the file's next revision, unless the file changed since `baseRevisionUid`. */
  async saveText(uid: string, bytes: Buffer, baseRevisionUid: string): Promise<SavedText> {
    await this.writable(uid, false, "content");
    try {
      return this.keptSaved(uid, await saveText(this.deps.fresh(), uid, bytes, baseRevisionUid));
    } finally {
      this.invalidate();
    }
  }

  /** A new revision shown in the kept listings at once, so its picture is asked for under it. */
  private keptSaved(uid: string, saved: SavedText): SavedText {
    this.deps.kept?.update(uid, { revisionUid: saved.revisionUid, size: saved.size, modifiedMs: saved.modifiedMs });
    return saved;
  }

  /** A photo of My files as the photo editor opens it. */
  async editorSource(uid: string, maxEdge?: number, maxPixels?: number): Promise<CloudEditorSource & { revisionUid?: string }> {
    await this.guard(uid, false);
    let read: Promise<void> = Promise.resolve();
    let revisionUid: string | undefined;
    const source = await cloudEditorSource(this.deps.fresh(), uid, maxEdge, maxPixels, (original, node) => {
      const revision = activeRevisionOf(node)?.uid;
      if (typeof revision !== "string") return;
      revisionUid = revision;
      read = exifOf(original).then((exif) => void this.editExif.set(uid, { revision, exif }));
    });
    await read;
    return revisionUid ? { ...source, revisionUid } : source;
  }

  /** The EXIF of the revision the editor opened, by file, for the save to carry over. */
  private editExif = new Map<string, { revision: string; exif: Buffer | null }>();

  /** The EXIF the edit of `uid` keeps: from the editor's own read when it was of `revision`, else read again. */
  private async exifToCarry(uid: string, revision: string): Promise<Buffer | null> {
    const held = this.editExif.get(uid);
    if (held?.revision === revision) return held.exif;
    const original = await downloadRevision(this.deps.fresh(), uid, revision, EDIT_ORIGINAL_MAX).catch(() => null);
    return original ? exifOf(original) : null;
  }

  /** An edit of a photo saved as the file's next revision: see `saveEditedPhoto`. */
  async saveEditedPhoto(uid: string, jpeg: Buffer, baseRevisionUid: string): Promise<SavedText> {
    const nodes = await this.writable(uid, false, "content");
    const name = nodeName(nodes[nodes.length - 1]);
    const exif = await this.exifToCarry(uid, baseRevisionUid);
    try {
      const saved = await saveEditedPhoto(this.deps.fresh(), uid, name, jpeg, baseRevisionUid, {
        encode: (picture, format) => encodeWithExif(picture, format, exif),
        thumbnails: (picture) => thumbnailPair(sharp(picture, { failOn: "none" }).rotate()),
      });
      return this.keptSaved(uid, saved);
    } finally {
      this.invalidate();
    }
  }

  /** An edit of a photo saved as a new file beside it, from the revision `baseRevisionUid` it was made of. */
  async saveEditedPhotoCopy(uid: string, jpeg: Buffer, baseRevisionUid: string): Promise<{ uid: string; size: number; modifiedMs: number }> {
    const nodes = await this.writable(uid, false, "place");
    const node = nodes[nodes.length - 1];
    const parentUid = typeof node?.parentUid === "string" ? node.parentUid : "";
    if (!parentUid) throw new Error(NOT_FOUND);
    const exif = await this.exifToCarry(uid, baseRevisionUid);
    try {
      return await saveEditedPhotoCopy(this.deps.fresh(), parentUid, nodeName(node), jpeg, {
        encode: (picture, format) => encodeWithExif(picture, format, exif),
        thumbnails: (picture) => thumbnailPair(sharp(picture, { failOn: "none" }).rotate()),
      });
    } finally {
      this.invalidate();
    }
  }

  /**
   * A video of My files as the video editor opens it: what it keeps of the file, the revision it is
   * made from, and whether an MP4 edit can become the file's next revision. `download` starts the
   * bytes' way to the editor through the client given.
   */
  async videoEditSource(
    uid: string,
    download: (client: any) => { path: string },
  ): Promise<VideoEditSource & { revisionUid: string; fitsRevision: boolean }> {
    const nodes = await this.guard(uid, false);
    const node = nodes[nodes.length - 1];
    const revisionUid = activeRevisionOf(node)?.uid;
    if (typeof revisionUid !== "string") throw new Error(NOT_FOUND);
    const client = this.deps.fresh();
    const info = await videoEditSourceInfo(client, uid, (name) => this.deps.mediaTypeOf(name));
    return { ...info, ...download(client), revisionUid, fitsRevision: editFitsRevision("mp4", info.name) };
  }

  /**
   * An edit of a My files video: the file's next revision when `baseRevisionUid` is given (refused with
   * CHANGED once another revision is the active one), else a new file in the video's folder.
   */
  async saveEditedVideo(uid: string, input: SaveEditInput, baseRevisionUid?: string): Promise<MyFilesEditSaved> {
    const nodes = await this.writable(uid, false, baseRevisionUid ? "content" : "place");
    const node = nodes[nodes.length - 1];
    const parentUid = typeof node?.parentUid === "string" ? node.parentUid : "";
    if (!parentUid) throw new Error(NOT_FOUND);
    const client = this.deps.fresh();
    if (baseRevisionUid) {
      const live: any = await client.getNode(uid).catch(unlessTransient);
      if (activeRevisionOf(live)?.uid !== baseRevisionUid) throw new Error(CHANGED);
    }
    const name = nodeName(node) || "video";
    const mediaType = typeof node?.mediaType === "string" && node.mediaType.startsWith("video/") ? node.mediaType : (this.deps.mediaTypeOf(name) ?? "");
    try {
      const saved = await saveEditedToMyFiles(client, { ...input, name }, { uid, parentUid, mediaType, baseRevisionUid });
      if (saved.revisionUid) this.keptSaved(uid, { revisionUid: saved.revisionUid, size: saved.size, modifiedMs: saved.modifiedMs });
      return saved;
    } finally {
      this.invalidate();
    }
  }

  /** Where Proton Docs or Sheets opens a file of theirs. */
  async webUrl(uid: string): Promise<string> {
    await this.guard(uid, false);
    return webUrl(this.client, uid);
  }

  /** A photo of My files the viewer opens in full, with the media type its name gives. */
  async image(uid: string): Promise<{ mediaType: string }> {
    const nodes = await this.guard(uid, false, false);
    const node = nodes[nodes.length - 1];
    const mediaType = node?.type === "file" ? this.deps.mediaTypeOf(nodeName(node) || "") : null;
    if (!mediaType || mediaType.startsWith("video/")) throw new Error(NOT_FOUND);
    return { mediaType };
  }

  uploadStatus(): MyFilesUploadStatus {
    // Past the cap, the rows still moving or needing a look are the ones kept.
    const rows = this.uploadRows.length > UPLOAD_ROWS ? [...this.uploadRows].sort((a, b) => ROW_RANK[a.status] - ROW_RANK[b.status]) : this.uploadRows;
    const items = rows.slice(0, UPLOAD_ROWS).map(({ file: _f, ...item }) => ({ ...item }));
    return { ...this.upload, items, itemsTotal: this.uploadRows.length };
  }

  cancelUpload(): void {
    if (!this.upload.running) return;
    this.upload.cancelled = true;
    this.uploadAbort?.abort();
  }

  /** Forgets a finished upload, so the Upload page no longer lists it. */
  clearUpload(): void {
    if (this.upload.running) return;
    this.upload = idle();
    this.uploadRows = [];
  }

  /** Sends the files that failed, or that a cancel left unsent, once more into the folders they were going into. */
  retryUpload(): { started: boolean } {
    if (this.upload.running) throw new Error(BUSY);
    const again = this.uploadRows.filter((r) => (r.status === "failed" || r.status === "pending") && r.folderUid);
    if (again.length === 0) return { started: false };
    for (const row of again) {
      if (row.status === "failed") {
        this.upload.failed--;
        this.upload.bytesDone -= row.size;
      }
      row.status = "pending";
      row.sent = 0;
    }
    this.upload.cancelled = false;
    this.upload.running = true;
    const controller = new AbortController();
    this.uploadAbort = controller;
    const status = this.upload;
    void this.sendRows(again, status, controller, new Map()).finally(() => this.endUpload(status, controller));
    return { started: true };
  }

  /** Folders are made first, each chosen one under a free name, then the files; `uploadStatus` counts files. */
  async startUpload(
    parentUid: string | undefined,
    paths: string[],
    given: Record<string, string> = {},
    described: Record<string, ShellMediaInfo> = {},
  ): Promise<{ started: boolean }> {
    const frames = new Map(Object.entries(ownFrames(given)).map(([path, frame]) => [frameKey(path), frame]));
    const discardFrames = async () => {
      for (const frame of frames.values()) await rm(frame, { force: true }).catch(() => {});
      frames.clear();
    };
    let rootUid: string;
    let parent: string;
    let parentPath: string;
    try {
      if (this.upload.running) throw new Error(BUSY);
      rootUid = await this.root();
      parent = this.driveFolder(parentUid) || rootUid;
      const nodes = await this.writable(parent, true, "into");
      if (nodes[nodes.length - 1]?.type !== "folder") throw new Error(NOT_FOUND);
      parentPath = nodes.slice(this.isShared(nodes) ? 0 : 1).map((n) => nodeName(n) || "Unnamed").join("/");
    } catch (e) {
      await discardFrames();
      throw e;
    }
    const controller = new AbortController();
    this.uploadAbort = controller;
    this.upload = { ...idle(), running: true };
    this.uploadRows = [];
    this.uploadMedia = new Map(Object.entries(described).map(([path, info]) => [frameKey(path), info]));
    const status = this.upload;
    void (async () => {
      try {
        const tree = await localTree(paths, controller.signal);
        status.total = tree.files.length + tree.unreadable;
        status.failed = tree.unreadable;
        status.bytesTotal = tree.files.reduce((sum, f) => sum + f.size, 0);
        const made = new Map<string, { uid: string; path: string }>();
        for (const folder of tree.folders) {
          if (controller.signal.aborted) break;
          const into = folder.parent === null ? { uid: parent, path: parentPath } : made.get(folder.parent);
          if (!into) continue;
          try {
            const child = await this.makeFolder(into.uid, folder.name, into.uid === rootUid);
            made.set(folder.rel, { uid: child.uid, path: into.path ? `${into.path}/${child.name}` : child.name });
          } catch {
            /* the files under it are counted as failed below */
          }
        }
        if (made.size > 0) this.invalidate();
        const rows: UploadRow[] = tree.files.map((file) => {
          const into = file.folder === null ? { uid: parent, path: parentPath } : made.get(file.folder);
          return { name: basename(file.path), folderUid: into?.uid ?? "", folderPath: into?.path ?? "", status: "pending", size: file.size, sent: 0, file };
        });
        this.uploadRows = rows;
        await this.sendRows(rows, status, controller, frames);
      } catch {
        if (!controller.signal.aborted) status.failed = Math.max(status.failed, status.total - status.done) || 1;
      } finally {
        await discardFrames();
        this.endUpload(status, controller);
      }
    })();
    return { started: true };
  }

  private async sendRows(rows: UploadRow[], status: MyFilesTransferStatus, controller: AbortController, frames: Map<string, string>): Promise<void> {
    for (const row of rows) {
      if (controller.signal.aborted) break;
      const before = status.bytesDone;
      row.status = "uploading";
      try {
        if (!row.folderUid) throw new Error(NOT_FOUND);
        await this.uploadOne(row.folderUid, row.file, frames.get(frameKey(row.file.path)), this.uploadMedia.get(frameKey(row.file.path)), controller.signal, (sent) => {
          row.sent = Math.min(sent, row.size);
          status.bytesDone = before + row.sent;
        });
        row.status = "done";
        status.done++;
      } catch {
        if (controller.signal.aborted) {
          row.status = "pending";
          row.sent = 0;
          status.bytesDone = before;
          break;
        }
        row.status = "failed";
        status.failed++;
      }
      row.sent = row.size;
      status.bytesDone = before + row.size;
      this.invalidate();
    }
  }

  private endUpload(status: MyFilesTransferStatus, controller: AbortController): void {
    status.running = false;
    if (this.uploadAbort === controller) this.uploadAbort = null;
    process.stderr.write(`[myfiles] upload done: ${status.done}/${status.total}, failed ${status.failed}\n`);
  }

  /** Never fills a folder already there, nor takes the app's own name at the root. */
  private async makeFolder(parent: string, name: string, atRoot: boolean): Promise<{ uid: string; name: string }> {
    for (let attempt = 0; ; attempt++) {
      let free: string = await this.client.getAvailableName(parent, name, NodeType.Folder);
      if (atRoot && free === APP_FOLDER) free = await this.client.getAvailableName(parent, `${APP_FOLDER} (2)`, NodeType.Folder);
      if (atRoot && free === APP_FOLDER) throw new Error(PROTECTED);
      try {
        return { uid: (await this.client.createFolder(parent, free)).uid as string, name: free };
      } catch (e) {
        // Another device took the free name between asking and making: ask once more.
        if (!isSameName(e) || attempt > 0) throw e;
      }
    }
  }

  private uploadOne(
    parent: string,
    file: LocalFile,
    framePath: string | undefined,
    media: ShellMediaInfo | undefined,
    signal: AbortSignal,
    progress: (sent: number) => void,
  ): Promise<void> {
    return uploadLocalFile(this.client, this.deps.mediaTypeOf, parent, file, { framePath, media, signal, progress }).then(() => {});
  }

  downloadStatus(): MyFilesTransferStatus {
    return { ...this.download };
  }

  cancelDownload(): void {
    if (!this.download.running) return;
    this.download.cancelled = true;
    this.downloadAbort?.abort();
  }

  /**
   * Downloads files, and folders with everything in them, into `destDir`, each chosen one
   * under a name nothing there has yet, so no file already there is written over. Returns at
   * once; `downloadStatus` follows it.
   */
  async startDownload(uids: string[], destDir: string): Promise<{ started: boolean }> {
    if (this.download.running) throw new Error(BUSY);
    const dest = resolve(destDir);
    if (!isAbsolute(destDir) || !(await stat(dest).catch(() => null))?.isDirectory()) throw new Error(NOT_FOUND);
    const controller = new AbortController();
    this.downloadAbort = controller;
    this.download = { ...idle(), running: true };
    const status = this.download;
    void (async () => {
      try {
        const { items, folders, failed } = await this.downloadPlan(uids, dest, controller.signal);
        status.total = items.length + failed;
        status.failed = failed;
        status.bytesTotal = items.reduce((sum, item) => sum + item.size, 0);
        for (const rel of folders) await mkdir(join(dest, ...rel.split("/")), { recursive: true }).catch(() => {});
        for (const item of items) {
          if (controller.signal.aborted) break;
          let landed = false;
          try {
            await downloadMyFiles(this.client, [item], dest, (_item, path) => {
              landed = true;
              this.deps.saved?.(path);
            }, controller.signal);
          } catch {
            /* counted below; the batch goes on */
          }
          if (controller.signal.aborted) break;
          if (landed) status.done++;
          else status.failed++;
          status.bytesDone += item.size;
        }
      } catch {
        if (!controller.signal.aborted) status.failed = Math.max(status.failed, status.total - status.done) || 1;
      } finally {
        status.running = false;
        if (this.downloadAbort === controller) this.downloadAbort = null;
        process.stderr.write(`[myfiles] download done: ${status.done}/${status.total}, failed ${status.failed}\n`);
      }
    })();
    return { started: true };
  }

  /** Every file to download with its path under `dest`, and every folder, empty ones too. */
  private async downloadPlan(
    uids: string[],
    dest: string,
    signal: AbortSignal,
  ): Promise<{ items: MyFileItem[]; folders: string[]; failed: number }> {
    const items: MyFileItem[] = [];
    const folders: string[] = [];
    const tops = new Set<string>();
    let failed = 0;
    const walk = async (uid: string, rel: string, depth: number): Promise<void> => {
      folders.push(rel);
      if (depth > DEEPEST) return;
      const used = new Set<string>();
      for (const entry of (await this.children(uid, false, signal)).entries) {
        if (signal.aborted) throw new Error("cancelled");
        const name = uniqueRel(safeName(entry.name), used);
        if (entry.kind === "folder") await walk(entry.uid, `${rel}/${name}`, depth + 1);
        else if (!isProtonNative(entry.mediaType)) items.push(fileItem(entry, `${rel}/${name}`));
      }
    };
    for (const uid of uids) {
      if (signal.aborted) throw new Error("cancelled");
      const node = await this.guard(uid, false, false).then((n) => n[n.length - 1]).catch(() => null);
      const entry = node ? this.entryOf(node) : null;
      if (!entry) {
        failed++;
        continue;
      }
      if (entry.kind === "file" && isProtonNative(entry.mediaType)) continue;
      const top = freeOnDisk(dest, safeName(entry.name), entry.kind === "folder", tops);
      if (!resolve(dest, top).startsWith(dest + sep)) {
        failed++;
        continue;
      }
      if (entry.kind === "folder") await walk(entry.uid, top, 0);
      else items.push(fileItem(entry, top));
    }
    return { items, folders, failed };
  }
}

const fileItem = (entry: MyFilesEntry, rel: string): MyFileItem => ({
  nodeUid: entry.uid,
  rel,
  album: null,
  size: entry.size ?? 0,
  modifiedMs: entry.modifiedMs ?? null,
});

/**
 * Uploads a file of this computer into a Drive folder, with its real media type and thumbnails.
 * Under a free name like `name (2)`, or with `exact`, under its own name or not at all (NAME_TAKEN);
 * with `exact`, a draft an upload cut short left under the name is replaced.
 */
export async function uploadLocalFile(
  client: any,
  mediaTypeOf: (name: string) => string | null,
  parent: string,
  file: { path: string; size: number; modified: Date },
  opts: { framePath?: string; media?: ShellMediaInfo; exact?: boolean; revisionOf?: string; signal: AbortSignal; progress: (sent: number) => void },
): Promise<{ uid: string; rev: string } | undefined> {
  const name = basename(file.path);
  const media = mediaTypeOf(name);
  const metadata = {
    mediaType: media && (!needsHead(name) || isMediaFile(file.path)) ? media : namedMediaType(name),
    expectedSize: file.size,
    modificationTime: file.modified,
    ...(opts.exact ? { overrideExistingDraftByOtherClient: true } : {}),
    ...(opts.media ? { additionalMetadata: mediaAttributes(opts.media) } : {}),
  };
  const thumbnails = await makeThumbnails(file.path, metadata.mediaType, opts.framePath);
  for (let attempt = 0; ; attempt++) {
    const free: string = opts.exact || opts.revisionOf ? name : await client.getAvailableName(parent, name, NodeType.File);
    const stop = new AbortController();
    const cut = () => stop.abort();
    opts.signal.addEventListener("abort", cut, { once: true });
    try {
      const uploader: any = await untilIdle("getFileUploader(my files)", SDK_STALL_MS, () =>
        opts.revisionOf
          ? client.getFileRevisionUploader(opts.revisionOf, metadata, stop.signal)
          : client.getFileUploader(parent, free, metadata, stop.signal), cut);
      const done: any = await untilIdle("upload(my files)", SDK_STALL_MS * 3, async (touch) => {
        const stream = Readable.toWeb(createReadStream(file.path)) as any;
        const controller = await uploader.uploadFromStream(stream, thumbnails, (sent: number) => {
          touch();
          opts.progress(sent);
        });
        return controller.completion();
      }, cut);
      return typeof done?.nodeUid === "string" && typeof done?.nodeRevisionUid === "string" ? { uid: done.nodeUid, rev: done.nodeRevisionUid } : undefined;
    } catch (e) {
      if (opts.exact && isSameName(e)) {
        if ((e as { isUnfinishedUpload?: unknown }).isUnfinishedUpload === true) throw e;
        throw new Error(NAME_TAKEN);
      }
      // Another device took the free name between asking and sending: ask once more.
      if (!isSameName(e) || attempt > 0) throw e;
    } finally {
      opts.signal.removeEventListener("abort", cut);
    }
  }
}

/** `name`, or `name (2)`, `name (3)`, ... before a file's extension, that neither `dir` nor `used` has. */
export function freeOnDisk(dir: string, name: string, folder: boolean, used: Set<string>): string {
  const dot = folder ? -1 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()) || existsSync(join(dir, candidate)); n++) candidate = `${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Opens the zip being read, from Drive or from its kept copy, for one use. */
export type ZipOpener = <T>(signal: AbortSignal, use: ZipUse<T>) => Promise<T>;

/** Where a save out of a zip went: the file, or the folder every file went into. */
export type ZipSaved = { path: string; saved: number; failed: number };

const zipEntryKey = (uid: string, index: number) => `zip:${uid}#${index}`;

/** `folder` null: straight into the target folder. */
type LocalFile = { path: string; size: number; modified: Date; folder: string | null };
type LocalFolder = { rel: string; parent: string | null; name: string };

/** Folders come parents first; links are never followed, and a chosen one counts as unreadable. */
export async function localTree(
  paths: string[],
  signal?: AbortSignal,
): Promise<{ folders: LocalFolder[]; files: LocalFile[]; unreadable: number }> {
  const folders: LocalFolder[] = [];
  const files: LocalFile[] = [];
  let unreadable = 0;
  let count = 0;
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (signal?.aborted) throw new Error("cancelled");
    if (depth > DEEPEST) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!entries) {
      unreadable++;
      return;
    }
    entries.sort((a, b) => collator.compare(a.name, b.name));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        const child = `${rel}/${count++}`;
        folders.push({ rel: child, parent: rel, name: entry.name });
        await walk(path, child, depth + 1);
      } else if (entry.isFile()) {
        const info = await stat(path).catch(() => null);
        if (info) files.push({ path, size: info.size, modified: info.mtime, folder: rel });
        else unreadable++;
      }
    }
  };
  for (const path of paths) {
    const info = isAbsolute(path) ? await lstat(path).catch(() => null) : null;
    if (info?.isFile()) {
      files.push({ path, size: info.size, modified: info.mtime, folder: null });
    } else if (info?.isDirectory()) {
      const rel = String(count++);
      folders.push({ rel, parent: null, name: basename(path) });
      await walk(path, rel, 0);
    } else {
      unreadable++;
    }
  }
  return { folders, files, unreadable };
}
