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

import type { MyFilesEntry, MyFilesListing } from "./myFilesBrowse.ts";
import type { KeptFile } from "./myFilesKept.ts";
import { isProtonNative } from "./myFilesContent.ts";

/** The uid of the Offline folder at the top of My files, which is no folder of Drive. */
export const OFFLINE_FOLDER = "offline";
const IN_OFFLINE = "offline:";

/** Thrown by `OfflineDrive.entry` for a pin Drive answered is trashed or no longer in My files. */
export const PIN_GONE = "PIN_GONE";

/** The most files and folders kept offline under all pins together. */
export const OFFLINE_ITEMS_MAX = 50_000;
/** How deep a folder kept offline is followed. */
const DEEPEST = 64;

export type OfflineEntry = MyFilesEntry & { parentUid: string };

/** Where a copy is written: sealed, and published only by `finish`. */
export type OfflineSink = { write(chunk: Uint8Array): Promise<void> | void; finish(): Promise<number>; abort(): Promise<void> };

/** The sealed copies, one per file under its uid; a new revision's copy replaces the old one whole. */
export type OfflineBlobs = {
  has(uid: string): boolean;
  open(uid: string): OfflineSink;
  remove(uid: string): void;
  describe(uid: string, entry: { name: string; mediaType?: string; size?: number }): void;
};

/** What is read from Drive; each call throws when Drive cannot be reached, `entry` PIN_GONE for one Drive says is gone. */
export type OfflineDrive = {
  entry(uid: string): Promise<OfflineEntry>;
  children(folderUid: string, signal: AbortSignal): Promise<MyFilesEntry[]>;
  download(uid: string, revisionUid: string, sink: OfflineSink, signal: AbortSignal): Promise<void>;
  /** Keeps the file's small picture beside its copy, so its tile shows with no network. */
  picture?(uid: string): Promise<void>;
};

export type MyFilesOfflineStatus = {
  pinned: string[];
  running: boolean;
  done: number;
  total: number;
  failed: number;
  bytesDone: number;
  bytesTotal: number;
};

type Kept = OfflineEntry & { kept?: string };
type List = { v: 1; pins: string[]; nodes: Record<string, Kept> };

export type OfflineDeps = {
  file: KeptFile;
  blobs: OfflineBlobs;
  /** Null when there is no Drive to read, signed out or with Proton out of reach. */
  drive: () => OfflineDrive | null;
  log?: (line: string) => void;
  /** False while the account is locked: nothing is read, cached or written then. */
  ready?: () => boolean;
};

export const isOfflineView = (folderUid: string | undefined): boolean =>
  folderUid === OFFLINE_FOLDER || (folderUid?.startsWith(IN_OFFLINE) ?? false);

const byKindThenName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const sorted = (items: MyFilesEntry[]) =>
  [...items].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "folder" ? -1 : 1) || byKindThenName.compare(a.name, b.name));

/** A kept node as the Offline folder lists it: offline, whether pinned itself or held by a folder above it. */
const plain = (k: Kept): MyFilesEntry & { offline: true } => {
  const { parentUid: _p, kept: _k, ...entry } = k;
  return { ...entry, offline: true };
};

const isNativeFile = (n: { kind: string; mediaType?: string }) => n.kind === "file" && isProtonNative(n.mediaType);

/** Proton Docs and Sheets have no content to keep: never held, and a pin on one is dropped once it is known to be one. */
function withoutNative(list: List): List {
  const nodes = Object.fromEntries(Object.entries(list.nodes).filter(([, n]) => !isNativeFile(n)));
  return { v: 1, pins: list.pins.filter((p) => p in nodes || !(p in list.nodes)), nodes };
}

/**
 * The files and folders of My files kept on this computer: each pin a file or a whole folder,
 * a folder with everything under it as it is on Drive now. Each kept file is held as one sealed
 * copy of the revision recorded with it; a newer revision found by a sync replaces the copy. The
 * list of pins and what they hold is sealed beside the copies, so the Offline folder lists with
 * no network.
 */
export class MyFilesOffline {
  private list: List | null = null;
  private syncing: Promise<void> | null = null;
  private again = false;
  private draining = false;
  private abort = new AbortController();
  private batch = new Set<string>();
  /** Files whose copy `adopt` is writing, which no run reads in meanwhile. */
  private adopting = new Set<string>();
  private progress = { done: 0, total: 0, failed: 0, bytesDone: 0, bytesTotal: 0 };
  /** The counts of the run that ended last, told once nothing runs so its final count can be shown. */
  private finished = { done: 0, total: 0, failed: 0, bytesDone: 0, bytesTotal: 0 };

  constructor(private readonly deps: OfflineDeps) {}

  private load(): List {
    if (this.list) return this.list;
    if (this.deps.ready && !this.deps.ready()) return { v: 1, pins: [], nodes: {} };
    let list: List = { v: 1, pins: [], nodes: {} };
    try {
      const raw = this.deps.file.read();
      const parsed = raw ? JSON.parse(raw.toString("utf8")) : null;
      if (parsed && Array.isArray(parsed.pins) && parsed.nodes && typeof parsed.nodes === "object") {
        list = withoutNative({ v: 1, pins: parsed.pins.filter((p: unknown) => typeof p === "string"), nodes: parsed.nodes });
      }
    } catch {
      /* an unreadable list keeps nothing; the copies it named go with the next free-up or sign-out */
    }
    this.list = list;
    return list;
  }

  private save(): void {
    if (!this.list) return;
    try {
      this.deps.file.write(Buffer.from(JSON.stringify(this.load())));
    } catch {
      /* the pins still hold for this run */
    }
  }

  /** Whether a file or folder is kept offline, by its own pin or a folder's above it. */
  has(uid: string): boolean {
    return uid in this.load().nodes;
  }

  isPinned(uid: string): boolean {
    return this.load().pins.includes(uid);
  }

  /** A file or folder kept offline, as it was last read. */
  entry(uid: string): Kept | null {
    return this.load().nodes[uid] ?? null;
  }

  /** A file whose copy is here: the revision it holds, with its name and type. */
  kept(uid: string): Kept | null {
    const node = this.load().nodes[uid];
    if (!node || node.kind !== "file" || !node.kept || !this.deps.blobs.has(uid)) return null;
    return node;
  }

  /** A kept copy fit to show: any with no Drive to ask, otherwise only one of the revision Drive was last seen at. */
  servable(uid: string, online: boolean, seen?: string): Kept | null {
    const node = this.kept(uid);
    if (!node || !online) return node;
    return node.kept === node.revisionUid && node.kept === (seen ?? node.revisionUid) ? node : null;
  }

  /** The files and folders kept straight inside a kept folder. */
  children(folderUid: string): Kept[] {
    return Object.values(this.load().nodes).filter((n) => n.parentUid === folderUid && n.uid !== folderUid);
  }

  /**
   * Makes `bytes`, just uploaded from here as the file's revision `revisionUid`, its kept copy,
   * so it is current at once with nothing read again. False for a file not kept here.
   */
  async adopt(
    uid: string,
    revisionUid: string,
    bytes: AsyncIterable<Uint8Array>,
    info: { size: number; modifiedMs: number; mediaType?: string },
  ): Promise<boolean> {
    // A run reading copies in may be writing this one; the next sync reads it in instead.
    if (this.load().nodes[uid]?.kind !== "file" || this.draining || this.adopting.has(uid)) return false;
    this.adopting.add(uid);
    const sink = this.deps.blobs.open(uid);
    try {
      for await (const chunk of bytes) await sink.write(chunk);
      await sink.finish();
    } catch (e) {
      await sink.abort();
      throw e;
    } finally {
      this.adopting.delete(uid);
    }
    const node = this.load().nodes[uid];
    if (!node) {
      this.deps.blobs.remove(uid);
      return false;
    }
    Object.assign(node, { revisionUid, kept: revisionUid, size: info.size, modifiedMs: info.modifiedMs });
    if (info.mediaType) node.mediaType = info.mediaType;
    this.deps.blobs.describe(uid, { name: node.name, mediaType: node.mediaType, size: info.size });
    this.save();
    return true;
  }

  /** How many files have their copy here. */
  keptCount(): number {
    return Object.values(this.load().nodes).filter((n) => n.kind === "file" && n.kept).length;
  }

  /** The entries of a listing, each marked when it is kept offline. */
  mark<T extends { uid: string }>(items: T[]): (T & { offline?: true })[] {
    const nodes = this.load().nodes;
    return items.map((i) => (i.uid in nodes ? { ...i, offline: true as const } : i));
  }

  /** The Offline folder: its top holds what was pinned, each folder below as it is on Drive. */
  listing(folderUid: string): MyFilesListing {
    const { pins, nodes } = this.load();
    if (folderUid === OFFLINE_FOLDER) {
      const items = pins.flatMap((uid) => (nodes[uid] ? [plain(nodes[uid])] : []));
      return { folderUid, path: [{ uid: "", name: "" }, { uid: OFFLINE_FOLDER, name: "" }], items: sorted(items) };
    }
    const uid = folderUid.slice(IN_OFFLINE.length);
    const folder = nodes[uid];
    if (!folder || folder.kind !== "folder") throw new Error("NOT_FOUND");
    const chain: Kept[] = [];
    for (let at: Kept | undefined = folder; at && chain.length < DEEPEST; at = pins.includes(at.uid) ? undefined : nodes[at.parentUid]) {
      chain.unshift(at);
    }
    const items = Object.values(nodes)
      .filter((n) => n.parentUid === uid && n.uid !== uid)
      .map(plain);
    return {
      folderUid,
      path: [{ uid: "", name: "" }, { uid: OFFLINE_FOLDER, name: "" }, ...chain.map((n) => ({ uid: IN_OFFLINE + n.uid, name: n.name }))],
      items: sorted(items),
    };
  }

  status(): MyFilesOfflineStatus {
    const running = this.syncing !== null || this.draining;
    return { pinned: [...this.load().pins], running, ...(running ? this.progress : this.finished) };
  }

  /** Keeps files and folders offline, and starts reading them in; returns at once. */
  pin(uids: string[]): MyFilesOfflineStatus {
    const list = this.load();
    const added = uids.filter((uid) => uid && !isOfflineView(uid) && !list.pins.includes(uid));
    if (added.length > 0) {
      list.pins.push(...added);
      for (const uid of added) this.batch.add(uid);
      this.save();
      void this.sync();
    }
    this.deps.log?.(`[myfiles offline] pinned ${added.length} of ${uids.length}\n`);
    return this.status();
  }

  /** Stops keeping files and folders offline, and gives back every copy nothing else holds. */
  unpin(uids: string[]): MyFilesOfflineStatus {
    const list = this.load();
    const gone = new Set(uids);
    const before = list.pins.length;
    list.pins = list.pins.filter((p) => !gone.has(p));
    if (list.pins.length !== before) {
      this.prune();
      this.save();
    }
    this.deps.log?.(`[myfiles offline] unpinned ${before - list.pins.length} of ${uids.length}\n`);
    return this.status();
  }

  /** Stops the run in flight; what it was making available offline is unpinned. */
  cancel(): MyFilesOfflineStatus {
    const batch = [...this.batch];
    this.batch.clear();
    this.abort.abort();
    this.abort = new AbortController();
    return this.unpin(batch);
  }

  /** Forgets every pin, as freeing up everything kept offline does; the copies are swept by the caller. */
  clear(): void {
    this.abort.abort();
    this.abort = new AbortController();
    this.list = { v: 1, pins: [], nodes: {} };
    this.batch.clear();
    this.save();
  }

  /** Drops what is held in memory, as the account locks; the sealed list stays for the next unlock. */
  reset(): void {
    this.abort.abort();
    this.abort = new AbortController();
    this.list = null;
    this.batch.clear();
  }

  /** Takes out what no pin holds any more, and its copy. */
  private prune(): void {
    const list = this.load();
    const pins = new Set(list.pins);
    const held = (uid: string): boolean => {
      for (let at = list.nodes[uid], depth = 0; at && depth <= DEEPEST; at = list.nodes[at.parentUid], depth++) {
        if (pins.has(at.uid)) return true;
      }
      return false;
    };
    for (const uid of Object.keys(list.nodes)) {
      if (held(uid)) continue;
      if (list.nodes[uid].kind === "file") this.deps.blobs.remove(uid);
      delete list.nodes[uid];
    }
  }

  /**
   * Reads every pin from Drive again: a folder's new files join, removed ones and their copies
   * go, renames follow, and a file with a newer revision gets that revision's copy. A pin is
   * dropped only once its folder on Drive is read without it. Nothing changes when Drive cannot be reached.
   */
  sync(): Promise<void> {
    if (this.syncing) {
      this.again = true;
      return this.syncing;
    }
    this.finished = { done: 0, total: 0, failed: 0, bytesDone: 0, bytesTotal: 0 };
    this.syncing = (async () => {
      try {
        do {
          this.again = false;
          await this.readPins();
        } while (this.again);
      } finally {
        this.syncing = null;
      }
      await this.drain();
    })();
    return this.syncing;
  }

  private async readPins(): Promise<void> {
    const drive = this.deps.drive();
    if (!drive) return;
    const signal = this.abort.signal;
    const list = this.load();
    if (list.pins.length === 0 && Object.keys(list.nodes).length === 0) return;
    const fresh: Record<string, Kept> = {};
    const gonePins: string[] = [];
    let capped = false;
    for (const pin of [...list.pins]) {
      let top: OfflineEntry;
      try {
        top = await drive.entry(pin);
      } catch (e) {
        if (String((e as Error)?.message ?? e) === PIN_GONE || (await this.confirmedGone(drive, pin, signal))) gonePins.push(pin);
        else this.keepAsIs(pin, fresh);
        continue;
      }
      if (isNativeFile(top)) {
        gonePins.push(pin);
        continue;
      }
      fresh[top.uid] = { ...top, kept: list.nodes[top.uid]?.kept };
      if (top.kind !== "folder") continue;
      const queue: { uid: string; depth: number }[] = [{ uid: top.uid, depth: 0 }];
      while (queue.length > 0 && !signal.aborted) {
        const { uid, depth } = queue.shift()!;
        let children: MyFilesEntry[];
        try {
          children = await drive.children(uid, signal);
        } catch {
          this.keepAsIs(uid, fresh);
          continue;
        }
        for (const child of children) {
          if (Object.keys(fresh).length >= OFFLINE_ITEMS_MAX) {
            capped = true;
            break;
          }
          if (isNativeFile(child)) continue;
          fresh[child.uid] = { ...child, parentUid: uid, kept: list.nodes[child.uid]?.kept };
          if (child.kind === "folder" && depth + 1 < DEEPEST) queue.push({ uid: child.uid, depth: depth + 1 });
        }
      }
    }
    if (signal.aborted) return;
    // Read again now: pins and copies may have changed while Drive was read.
    const now = this.load();
    const pins = now.pins.filter((p) => !gonePins.includes(p));
    for (const node of Object.values(fresh)) node.kept = now.nodes[node.uid]?.kept;
    if (capped) {
      this.deps.log?.(`[myfiles offline] more than ${OFFLINE_ITEMS_MAX} items, the rest kept as it was\n`);
      for (const [uid, node] of Object.entries(now.nodes)) if (!(uid in fresh)) fresh[uid] = node;
    }
    for (const uid of Object.keys(now.nodes)) {
      if (!(uid in fresh) && now.nodes[uid].kind === "file" && !pins.includes(uid)) this.deps.blobs.remove(uid);
    }
    for (const pin of pins) if (!(pin in fresh) && now.nodes[pin]) this.keepAsIs(pin, fresh);
    this.list = withoutNative({ v: 1, pins, nodes: fresh });
    this.prune();
    this.save();
  }

  /** Whether a pin Drive did not give back is really gone: its folder was read and no longer holds it. */
  private async confirmedGone(drive: OfflineDrive, pin: string, signal: AbortSignal): Promise<boolean> {
    const parentUid = this.load().nodes[pin]?.parentUid;
    if (!parentUid) return false;
    try {
      return !(await drive.children(parentUid, signal)).some((c) => c.uid === pin);
    } catch {
      return false;
    }
  }

  /** What was kept under `uid` stays as it was when it could not be read again. */
  private keepAsIs(uid: string, into: Record<string, Kept>): void {
    const { nodes } = this.load();
    const under = (at: Kept | undefined): boolean => {
      for (let n = at, depth = 0; n && depth <= DEEPEST; n = nodes[n.parentUid], depth++) if (n.uid === uid) return true;
      return false;
    };
    for (const node of Object.values(nodes)) if (under(node)) into[node.uid] = node;
  }

  /** Reads in, one at a time, every kept file whose copy is missing or of an older revision; each is tried once a run. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    const drive = this.deps.drive();
    if (!drive) return;
    this.draining = true;
    const signal = this.abort.signal;
    const tried = new Set<string>();
    const waiting = () =>
      Object.values(this.load().nodes).filter(
        (n) =>
          n.kind === "file" &&
          n.revisionUid &&
          !isProtonNative(n.mediaType) &&
          !tried.has(n.uid) &&
          !this.adopting.has(n.uid) &&
          (n.kept !== n.revisionUid || !this.deps.blobs.has(n.uid)),
      );
    const count = () => {
      const rest = waiting();
      this.progress.total = this.progress.done + rest.length;
      this.progress.bytesTotal = this.progress.bytesDone + rest.reduce((sum, n) => sum + (n.size ?? 0), 0);
      return rest;
    };
    try {
      for (let next = count()[0]; next && !signal.aborted; next = count()[0]) {
        tried.add(next.uid);
        const revisionUid = next.revisionUid!;
        const sink = this.deps.blobs.open(next.uid);
        const counted: OfflineSink = {
          write: (chunk) => {
            this.progress.bytesDone += chunk.byteLength;
            return sink.write(chunk);
          },
          finish: () => sink.finish(),
          abort: () => sink.abort(),
        };
        try {
          await drive.download(next.uid, revisionUid, counted, signal);
          const now = this.load().nodes[next.uid];
          if (!now || now.revisionUid !== revisionUid || signal.aborted) throw new Error("CHANGED");
          await sink.finish();
          now.kept = revisionUid;
          this.deps.blobs.describe(next.uid, { name: now.name, mediaType: now.mediaType, size: now.size });
          this.save();
          await drive.picture?.(next.uid).catch(() => undefined);
        } catch (e) {
          await sink.abort();
          this.progress.failed++;
          this.deps.log?.(`[myfiles offline] a file failed: ${(e as Error)?.name ?? "error"}\n`);
        }
        this.progress.done++;
      }
    } finally {
      this.draining = false;
      this.batch.clear();
      this.deps.log?.(`[myfiles offline] run done: ${this.progress.done - this.progress.failed}/${this.progress.done} kept\n`);
      this.finished = { ...this.progress, total: Math.max(this.progress.total, this.progress.done) };
      this.progress = { done: 0, total: 0, failed: 0, bytesDone: 0, bytesTotal: 0 };
    }
  }
}
