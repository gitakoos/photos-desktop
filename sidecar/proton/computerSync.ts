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

// Folders of this computer kept in sync both ways with a folder on Drive: one of this computer's
// own, or another computer's kept here. Every run looks at both sides whole and at the base the
// last run left (computerSyncPlan.ts), then does what the plan says; the disk's watcher, Drive's
// events, a timer and the computer waking up only ask for a run.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, isAbsolute, parse, resolve, sep } from "node:path";

import { NodeType } from "@protontech/drive-sdk";

import { deviceKindFor, deviceNameFor, deviceTypeFor, parseDeviceUid, thisDevice } from "./computerDevice.ts";
import { conflictName, conflictTag, digestWanted, heldDeletes, moveDigestWanted, planSync, rekey, type BaseNode, type DriveNode, type LocalNode, type Op } from "./computerSyncPlan.ts";
import { parseBase, serializeBase, type BaseFiles } from "./computerSyncState.ts";
import {
  CONFLICTS_KEPT,
  DIFFERS_KEPT,
  emptyProgress,
  type FolderProblem,
  type FolderProgress,
  type HeldBatch,
  type RunPhase,
  type SyncConflict,
  type SyncedFolder,
  type SyncedFolderList,
} from "./computerSyncStore.ts";
import { keptHostPath, sameFolderOnDisk, watchPlanOf, type WatchPlan } from "./computerSyncPortal.ts";
import { FolderWatchers, WakeWatch, type FolderSignature, type Timers, type WatchFolder } from "./computerSyncWatch.ts";
import { openDownloader } from "./downloadSlots.ts";
import { isSameName, NAME_TAKEN, NOT_FOUND } from "./myFilesBrowse.ts";
import type { DeviceEntry } from "./myFilesDevices.ts";
import { activeRevisionOf } from "./nodes.ts";
import { SDK_STALL_MS, withStallGuard } from "./stallGuard.ts";
import { builtInSkip, IGNORE_FILE, SyncIgnore, systemMade, type EntryKind } from "./syncIgnore.ts";
import { isTransient } from "./transient.ts";

/** What a refused call answers with, for the window to put in words. */
export const NO_DEVICE = "NO_DEVICE";
export const ALREADY_SYNCED = "ALREADY_SYNCED";
export const OVERLAPS = "OVERLAPS";
export const NOT_EMPTY = "NOT_EMPTY";
export const BAD_NAME = "BAD_NAME";
export const NOT_COPIED = "NOT_COPIED";

const DEEPEST = 256;
/** How far apart a file's time here and on Drive may be and still count as the same: disks keep it to two seconds at worst. */
export const TIME_SLACK_MS = 2000;

export type LocalFile = { rel: string; path: string; size: number; modified: Date };
/**
 * What a walk found: folders and files that sync, how many could not be read, the folders among
 * them whose contents could not all be read (`unknown`), and the folders holding something of the
 * person's own that the rules leave out (`keepsMore`), so neither is ever taken as emptied.
 */
export type LocalWalk = { dirs: string[]; files: LocalFile[]; unreadable: number; unknown: string[]; keepsMore: Set<string> };

const childRel = (rel: string, name: string) => (rel ? `${rel}/${name}` : name);
export const parentRel = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const lastPart = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);

/** Whether names on this system's disks match whatever their case. */
export const ignoresCase = (platform: NodeJS.Platform): boolean => platform === "win32" || platform === "darwin";

/**
 * The folders (parents first) and files under `root` that sync, each folder's `.protonignore`
 * read before what lies in it. Links are never followed; a folder that cannot be read counts as unreadable.
 */
export async function walkLocal(
  root: string,
  rules: SyncIgnore,
  signal?: AbortSignal,
  onFile?: (file: LocalFile) => void,
): Promise<LocalWalk> {
  const out: LocalWalk = { dirs: [], files: [], unreadable: 0, unknown: [], keepsMore: new Set() };
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (signal?.aborted) throw new Error("cancelled");
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!entries) {
      out.unreadable++;
      out.unknown.push(rel);
      return;
    }
    const own = entries.find((e) => e.name === IGNORE_FILE && e.isFile());
    if (own) rules.setFile(rel, await readFile(`${dir}${sep}${IGNORE_FILE}`, "utf8").catch(() => null));
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (signal?.aborted) throw new Error("cancelled");
      const kind: EntryKind | null = entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "dir" : entry.isFile() ? "file" : null;
      if (!kind) continue;
      const rel2 = childRel(rel, entry.name);
      if (rules.ignores(rel2, kind)) {
        if (!systemMade(entry.name, kind)) out.keepsMore.add(rel);
        continue;
      }
      const path = `${dir}${sep}${entry.name}`;
      if (kind === "dir") {
        out.dirs.push(rel2);
        if (depth < DEEPEST) await walk(path, rel2, depth + 1);
        else out.unknown.push(rel2);
      } else {
        const info = await stat(path).catch(() => null);
        if (info) {
          const file = { rel: rel2, path, size: info.size, modified: info.mtime };
          out.files.push(file);
          onFile?.(file);
        } else {
          out.unreadable++;
          out.unknown.push(rel2);
        }
      }
    }
  };
  await walk(root, "", 0);
  return out;
}

/**
 * Every folder and file under `root` that syncs, with each file's size and time, as one digest,
 * and how many entries were read; null when the folder cannot be read.
 */
export async function folderSignature(root: string, platform: NodeJS.Platform): Promise<{ text: string; entries: number } | null> {
  const walk = await walkLocal(root, new SyncIgnore(ignoresCase(platform))).catch(() => null);
  if (!walk || walk.unknown.includes("")) return null;
  const digest = createHash("sha1");
  for (const rel of walk.dirs) digest.update(`d\0${rel}\0`);
  for (const f of walk.files) digest.update(`f\0${f.rel}\0${f.size}\0${f.modified.getTime()}\0`);
  digest.update(`u\0${walk.unknown.join("\0")}`);
  return { text: digest.digest("hex"), entries: walk.dirs.length + walk.files.length + walk.unknown.length };
}

/**
 * One level of a folder, as the folder dialog shows it to pick what to leave out: no links, nothing
 * always left out. `ruled`: a written rule leaves it out, the folder's own given as `rules` and
 * those of the `.protonignore` files of the folders on the way down.
 */
export type LocalEntry = { name: string; kind: "dir" | "file"; size?: number; ruled?: true };

/** `rel` under `root` as a path, or null for one that would step outside it. */
export function insideRoot(root: string, rel: string): string | null {
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (parts.some((p) => p === "." || p === "..")) return null;
  return parts.length ? `${resolve(root)}${sep}${parts.join(sep)}` : resolve(root);
}

const byKindThenName = (a: LocalEntry, b: LocalEntry) =>
  a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.kind === "dir" ? -1 : 1;

export async function listLocal(root: string, rel: string, rules: string | null = null, platform: NodeJS.Platform = process.platform): Promise<LocalEntry[]> {
  const dir = isAbsolute(root) ? insideRoot(root, rel) : null;
  if (!dir) throw new Error(NOT_FOUND);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) throw new Error(NOT_FOUND);
  const written = await writtenRules(root, rel, rules, platform);
  const out: LocalEntry[] = [];
  for (const entry of entries) {
    const kind: EntryKind | null = entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "dir" : entry.isFile() ? "file" : null;
    if (!kind || kind === "link" || builtInSkip(entry.name, kind)) continue;
    const ruled = written?.ignores(childRel(rel.split(/[\\/]/).filter(Boolean).join("/"), entry.name), kind) ? { ruled: true as const } : {};
    if (kind === "dir") out.push({ name: entry.name, kind, ...ruled });
    else {
      const info = await stat(`${dir}${sep}${entry.name}`).catch(() => null);
      out.push({ name: entry.name, kind, ...(info ? { size: info.size } : {}), ...ruled });
    }
  }
  return out.sort(byKindThenName);
}

/** The written rules that apply down to `rel`: `top` in place of the folder's own file, then each subfolder's file on the way. */
async function writtenRules(root: string, rel: string, top: string | null, platform: NodeJS.Platform): Promise<SyncIgnore | null> {
  if (top === null) return null;
  const rules = new SyncIgnore(ignoresCase(platform));
  rules.setFile("", top);
  const parts = rel.split(/[\\/]/).filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    const base = parts.slice(0, i).join("/");
    const path = insideRoot(root, base);
    if (!path) return rules;
    rules.setFile(base, await readFile(`${path}${sep}${IGNORE_FILE}`, "utf8").catch(() => null));
  }
  return rules;
}

export type FolderInspect = { files: number; bytes: number; complete: boolean; rules: string | null };

/** How much a folder holds, as far as a short look gets, and its `.protonignore`. */
export async function inspectFolder(root: string, maxFiles = 200_000, maxMs = 8000, now: () => number = Date.now): Promise<FolderInspect> {
  if (!isAbsolute(root) || !(await lstat(root).catch(() => null))?.isDirectory()) throw new Error(NOT_FOUND);
  const until = now() + maxMs;
  const out = { files: 0, bytes: 0, complete: true };
  const stop = new AbortController();
  const rules = new SyncIgnore(true);
  const counted = await walkLocal(root, rules, stop.signal, (file) => {
    out.files++;
    out.bytes += file.size;
    if (out.files >= maxFiles || now() > until) {
      out.complete = false;
      stop.abort();
    }
  }).then(
    () => true,
    () => false,
  );
  if (!counted) out.complete = false;
  return { ...out, rules: await readRules(root) };
}

export async function readRules(root: string): Promise<string | null> {
  return readFile(`${resolve(root)}${sep}${IGNORE_FILE}`, "utf8").catch(() => null);
}

/** Writes the folder's `.protonignore`; makes none for no rules, and leaves one alone that already says the same. */
export async function writeRules(root: string, text: string): Promise<void> {
  const now = await readRules(root);
  if (now === text || (now === null && !text.trim())) return;
  await writeFile(`${resolve(root)}${sep}${IGNORE_FILE}`, text, "utf8");
}

export type DriveChild = { uid: string; kind: "folder" | "file"; size?: number; modifiedMs?: number };

const normalPath = (p: string, caseInsensitive: boolean): string => {
  const full = resolve(p);
  const trimmed = full.length > parse(full).root.length ? full.replace(/[\\/]+$/, "") : full;
  return caseInsensitive ? trimmed.toLowerCase() : trimmed;
};

export const samePath = (a: string, b: string, caseInsensitive: boolean): boolean =>
  normalPath(a, caseInsensitive) === normalPath(b, caseInsensitive);

/** A digest of a Drive folder and the path of the folder here synced with it; the path itself is never written out. */
export function folderOrigin(driveFolderUid: string, path: string, caseInsensitive: boolean): string {
  return createHash("sha256").update(`${driveFolderUid}\0${normalPath(path, caseInsensitive)}`).digest("hex").slice(0, 32);
}

/** Whether two folders are the same one or one lies inside the other. */
export function pathsOverlap(a: string, b: string, caseInsensitive: boolean): boolean {
  const x = normalPath(a, caseInsensitive);
  const y = normalPath(b, caseInsensitive);
  const within = (inner: string, outer: string) => inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
  return x === y || within(x, y) || within(y, x);
}

/** The name a chosen folder gets on Drive: its own, or for a whole disk its letter. */
export function driveNameFor(localPath: string): string {
  const full = resolve(localPath);
  const own = basename(full);
  if (own) return own;
  const letter = parse(full).root.replace(/[:\\/]/g, "");
  return letter || "Root";
}

/** Writes a Drive file's current contents to `path`, which must not exist yet; a failed download leaves nothing behind. */
export async function downloadNodeTo(client: any, uid: string, path: string, signal: AbortSignal, progress: (got: number) => void): Promise<void> {
  const file = await open(path, "wx");
  try {
    const { downloader } = await openDownloader(client, uid, signal);
    let got = 0;
    const sink = new WritableStream<Uint8Array>({
      write: async (chunk) => {
        await file.write(chunk);
        got += chunk.byteLength;
        progress(got);
      },
    });
    await downloader.downloadToStream(sink).completion();
    await file.close();
  } catch (e) {
    await file.close().catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    throw e;
  }
}

async function driveChildren(client: any, uid: string, signal?: AbortSignal): Promise<Map<string, DriveChild>> {
  const out = new Map<string, DriveChild>();
  for await (const node of withStallGuard(client.iterateFolderChildren(uid, undefined, signal), SDK_STALL_MS, "iterateFolderChildren(computer sync)")) {
    if (signal?.aborted) throw new Error("cancelled");
    const n: any = node;
    if (!n || typeof n.uid !== "string" || n.trashTime || (n.type !== "file" && n.type !== "folder")) continue;
    const name = n.name?.ok ? String(n.name.value) : "";
    if (!name) continue;
    if (n.type === "folder") {
      out.set(name, { uid: n.uid, kind: "folder" });
      continue;
    }
    const rev = activeRevisionOf(n);
    const size = Number(rev?.claimedSize ?? NaN);
    const at = rev?.claimedModificationTime ?? n.modificationTime;
    const modifiedMs = at ? new Date(at).getTime() : NaN;
    out.set(name, {
      uid: n.uid,
      kind: "file",
      ...(Number.isFinite(size) ? { size } : {}),
      ...(Number.isFinite(modifiedMs) ? { modifiedMs } : {}),
    });
  }
  return out;
}

/** How many files and folders lie under a Drive folder, however deep, whatever their names. */
async function nodesUnder(client: any, uid: string, signal?: AbortSignal): Promise<number> {
  let count = 0;
  const queue = [uid];
  while (queue.length > 0) {
    const at = queue.shift()!;
    for await (const node of withStallGuard(client.iterateFolderChildren(at, undefined, signal), SDK_STALL_MS, "iterateFolderChildren(computer copy)")) {
      if (signal?.aborted) throw new Error("cancelled");
      const n: any = node;
      if (!n || typeof n.uid !== "string" || n.trashTime || (n.type !== "file" && n.type !== "folder")) continue;
      count++;
      if (n.type === "folder") queue.push(n.uid);
    }
  }
  return count;
}

/** A name a file or folder can have on this system's disks. */
export function localNameOk(name: string, platform: NodeJS.Platform): boolean {
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\0")) return false;
  if (platform !== "win32") return true;
  if (/[<>:"\\|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name)) return false;
  return !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name);
}

export type DriveTree = {
  nodes: Map<string, DriveNode>;
  /** Folders with something in them that could not be read or placed: nothing under them counts as gone. */
  unknown: string[];
  /** Names Drive holds that this system cannot. */
  unplaceable: string[];
  uids: Set<string>;
};

/** Everything under a folder on Drive, by key; a child whose name will not decrypt leaves its folder unknown. */
export async function driveTree(
  client: any,
  topUid: string,
  keyOf: (rel: string) => string,
  platform: NodeJS.Platform,
  signal?: AbortSignal,
): Promise<DriveTree> {
  const out: DriveTree = { nodes: new Map(), unknown: [], unplaceable: [], uids: new Set([topUid]) };
  const queue: { uid: string; rel: string; depth: number }[] = [{ uid: topUid, rel: "", depth: 0 }];
  while (queue.length > 0) {
    const { uid, rel, depth } = queue.shift()!;
    for await (const node of withStallGuard(client.iterateFolderChildren(uid, undefined, signal), SDK_STALL_MS, "iterateFolderChildren(computer sync)")) {
      if (signal?.aborted) throw new Error("cancelled");
      const n: any = node;
      if (!n || typeof n.uid !== "string" || n.trashTime || (n.type !== "file" && n.type !== "folder")) continue;
      out.uids.add(n.uid);
      const name = n.name?.ok ? String(n.name.value) : "";
      if (!name) {
        out.unknown.push(rel);
        continue;
      }
      const childRel2 = childRel(rel, name);
      if (!localNameOk(name, platform)) {
        out.unplaceable.push(childRel2);
        continue;
      }
      const key = keyOf(childRel2);
      if (out.nodes.has(key)) {
        out.unknown.push(rel);
        continue;
      }
      if (n.type === "folder") {
        out.nodes.set(key, { rel: childRel2, kind: "dir", uid: n.uid });
        if (depth < DEEPEST) queue.push({ uid: n.uid, rel: childRel2, depth: depth + 1 });
        else out.unknown.push(childRel2);
        continue;
      }
      const rev = activeRevisionOf(n);
      const size = Number(rev?.claimedSize ?? NaN);
      const at = rev?.claimedModificationTime ?? n.modificationTime;
      const mtimeMs = at ? new Date(at).getTime() : NaN;
      out.nodes.set(key, {
        rel: childRel2,
        kind: "file",
        uid: n.uid,
        rev: typeof rev?.uid === "string" ? rev.uid : "",
        ...(Number.isFinite(size) ? { size } : {}),
        ...(Number.isFinite(mtimeMs) ? { mtimeMs } : {}),
        ...(typeof rev?.claimedDigests?.sha1 === "string" ? { sha1: rev.claimedDigests.sha1 } : {}),
      });
    }
  }
  return out;
}

/** A local file's SHA-1 as hex, or undefined when it cannot be read. */
export function sha1Of(path: string, signal: AbortSignal): Promise<string | undefined> {
  return new Promise((done) => {
    const hash = createHash("sha1");
    const stream = createReadStream(path, { signal });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", () => done(undefined));
    stream.on("end", () => done(hash.digest("hex")));
  });
}

export type FolderState = "waiting" | "syncing" | "synced" | "paused" | "error" | "offline" | "held";

/** The file a run is sending or fetching now. */
export type Transfer = { rel: string; size: number; done: number; up: boolean };

export type SyncedFolderView = {
  id: string;
  name: string;
  localPath: string;
  /** The folder's real path, when `localPath` is the document portal's view of it. */
  hostPath?: string;
  driveFolderUid: string;
  state: FolderState;
  problem?: FolderProblem;
  progress: FolderProgress;
  /** Paths that hold a file on one side and a folder on the other. */
  differs: string[];
  lastMs?: number;
  foreign?: boolean;
  sourceName?: string;
  conflicts: SyncConflict[];
  held?: { side: "here" | "drive"; count: number };
  current?: Transfer;
};

export type ComputerSyncOverview = {
  /** The account's computers, as the Computers page lists them. */
  devices: DeviceEntry[];
  /** This computer among them, null until it is added. */
  thisPc: DeviceEntry | null;
  /** The name it is added under. */
  pcName: string;
  folders: SyncedFolderView[];
};

export type Uploaded = { uid: string; rev: string };

export type ComputerSyncDeps = {
  client: any;
  folders: SyncedFolderList;
  /** The uid this computer was added under, kept for the account. */
  device: { read: () => string | null; write: (uid: string) => void };
  /** Which Drive folder each folder here was synced with (`folderOrigin` lines), kept like the device uid. */
  origins?: { read: () => string | null; write: (text: string) => void };
  devices: (signal?: AbortSignal) => Promise<DeviceEntry[]>;
  /**
   * Uploads a file under its own name into a Drive folder; NAME_TAKEN when Drive holds the name
   * already. With `replaceUid` it goes up as the next revision of that file instead. Answers the
   * node and its new revision.
   */
  upload: (parentUid: string, file: LocalFile, signal: AbortSignal, progress: (sent: number) => void, replaceUid?: string) => Promise<Uploaded | void>;
  /** Writes a Drive file's current contents to `path`, a file that does not exist yet. */
  download: (uid: string, path: string, signal: AbortSignal, progress: (got: number) => void) => Promise<void>;
  /** Sends a file or folder here to the Recycle Bin or the trash; never deletes it for good. */
  recycle: (path: string) => Promise<void>;
  base: BaseFiles;
  /** Told when Drive's folders changed here. */
  changed: () => void;
  /** Told when a folder has new conflicts or held deletes, for the app to say so. */
  attention?: (what: { name: string; conflicts: number; held: HeldBatch | null }) => void;
  hostName: string;
  platform: NodeJS.Platform;
  now?: () => number;
  newId?: () => string;
  random?: () => number;
  log?: (line: string) => void;
  watch?: WatchFolder;
  timers?: Timers;
  /** Whether two paths show the same folder; the disk is asked when not given. */
  sameFolder?: (a: string, b: string) => boolean;
  /** What a look over a folder found, for a folder looked over on a timer; a walk of it when not given. */
  signature?: FolderSignature;
  /** How a folder is watched; from where its path lies when not given. */
  watchPlan?: (folder: SyncedFolder) => WatchPlan;
  /** Between full looks at every folder, besides what the watchers and events ask for. */
  everyMs?: number;
};

const SHOWN_DIFFERS = 20;
const ORIGINS_KEPT = 500;
const OFFLINE_RETRY_MS = 60_000;
const EVERY_MS = 10 * 60_000;
const SAVE_EVERY = 50;

type Running = { id: string; abort: AbortController; progress: FolderProgress; current?: Transfer };

const isGone = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

export class ComputerSync {
  readonly client: any;
  private readonly now: () => number;
  private readonly newId: () => string;
  private queue: string[] = [];
  private running: Running | null = null;
  private stopped = false;
  private started = false;
  /** This computer as last read from Drive; undefined before the first read. */
  private me: DeviceEntry | null | undefined = undefined;
  private known: DeviceEntry[] | null = null;
  private adding: Promise<DeviceEntry> | null = null;
  private readonly watchers: FolderWatchers;
  private readonly wake: WakeWatch;
  private everyTimer: unknown = null;
  private retryTimer: unknown = null;
  /** Every Drive node of the synced folders as last listed, for Drive's events to be matched against. */
  private driveUids = new Set<string>();
  /** Folders a conflict or held deletes are being settled for: none of them runs meanwhile. */
  private readonly exclusives = new Map<string, Promise<void>>();

  constructor(private readonly deps: ComputerSyncDeps) {
    this.client = deps.client;
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.watchers = new FolderWatchers((id) => this.enqueue(id), deps.watch, deps.timers, deps.log, deps.signature ?? ((path) => folderSignature(path, deps.platform)));
    this.wake = new WakeWatch(() => this.runAll(), 30_000, deps.timers);
  }

  /**
   * Starts keeping the folders in sync: watches each, and runs each once now, so a change made
   * while the app was closed is found. Nothing happens again once started.
   */
  start(): void {
    if (this.started || this.stopped) return;
    if (!this.deps.folders.readable()) return;
    this.started = true;
    this.rewatch();
    this.wake.start();
    this.scheduleEvery();
    this.runAll();
  }

  /** The account's computers read again, this one among them; the first read starts the sync. */
  async overview(signal?: AbortSignal): Promise<ComputerSyncOverview> {
    const devices = await this.readDevices(signal);
    this.start();
    return { devices, thisPc: this.me ?? null, pcName: this.pcName(), folders: this.status() };
  }

  status(): SyncedFolderView[] {
    return this.deps.folders.all().map((f) => this.view(f));
  }

  /** Every folder runs again: the network came back, the computer woke, or Drive changed. */
  runAll(): void {
    for (const f of this.deps.folders.all()) if (!f.paused && !f.held) this.enqueue(f.id);
  }

  /** Whether a Drive event names a node of a synced folder. */
  concerns(nodeUid: string | undefined, parentUid: string | undefined): boolean {
    return (!!nodeUid && this.driveUids.has(nodeUid)) || (!!parentUid && this.driveUids.has(parentUid));
  }

  /** Drive said something changed: each folder holding one of `uids` runs again. */
  driveChanged(): void {
    this.runAll();
  }

  /** Adds this computer to the account's computers on Drive, once; a second call answers the same one. */
  addThisPc(): Promise<DeviceEntry> {
    if (!this.adding) {
      this.adding = this.makeDevice().finally(() => {
        this.adding = null;
      });
    }
    return this.adding;
  }

  /** Takes one of the account's computers of this kind as this one, as after a reinstall; every folder runs again for it. */
  async useAsThisPc(uid: string): Promise<DeviceEntry> {
    const device = (await this.readDevices()).find((d) => d.uid === uid);
    if (!device || device.kind !== deviceKindFor(this.deps.platform)) throw new Error(NOT_FOUND);
    this.deps.device.write(device.uid);
    this.me = device;
    this.deps.changed();
    this.runAll();
    return device;
  }

  async renameDevice(uid: string, name: string): Promise<DeviceEntry> {
    const wanted = deviceNameFor(name, "");
    if (!wanted) throw new Error(BAD_NAME);
    if (!(await this.readDevices()).some((d) => d.uid === uid)) throw new Error(NOT_FOUND);
    await this.client.renameDevice(uid, wanted);
    this.deps.changed();
    const after = (await this.readDevices().catch(() => [])).find((d) => d.uid === uid);
    return after ?? { ...(this.known?.find((d) => d.uid === uid) as DeviceEntry), name: wanted };
  }

  /**
   * Removes one of the account's computers, and with it its folders on Drive for good; the files
   * on the computers themselves stay. Its folders synced here stop first. With `copyFirst` its
   * folders are copied into a new folder of My files, and nothing is removed unless all of it was copied.
   */
  async removeDevice(uid: string, copyFirst: boolean): Promise<{ copiedInto?: string }> {
    const device = (await this.readDevices()).find((d) => d.uid === uid);
    if (!device) throw new Error(NOT_FOUND);
    const copiedInto = copyFirst ? await this.copyIntoMyFiles(device) : undefined;
    for (const f of this.deps.folders.all()) if (f.deviceUid === uid) this.remove(f.id);
    await this.client.deleteDevice(uid);
    if (this.me?.uid === uid) this.deps.device.write("");
    await this.readDevices().catch(() => null);
    this.deps.changed();
    return copiedInto ? { copiedInto } : {};
  }

  /** The top folders and files of a computer copied into a new folder of My files named after it; NOT_COPIED unless all of it was. */
  private async copyIntoMyFiles(device: DeviceEntry): Promise<string> {
    if (!device.rootFolderUid) throw new Error(NOT_FOUND);
    const top: { uid: string; name: string; folder: boolean }[] = [];
    for await (const node of withStallGuard(this.client.iterateFolderChildren(device.rootFolderUid), SDK_STALL_MS, "iterateFolderChildren(computer copy)")) {
      const n: any = node;
      if (!n || typeof n.uid !== "string" || n.trashTime || (n.type !== "file" && n.type !== "folder")) continue;
      if (!n.name?.ok || !n.name.value) throw new Error(NOT_COPIED);
      top.push({ uid: n.uid, name: String(n.name.value), folder: n.type === "folder" });
    }
    const rootUid = String((await this.client.getMyFilesRootFolder()).uid);
    const made = await this.makeFolder(rootUid, deviceNameFor(device.name, "Computer"), true);
    for (const item of top) {
      let copy: string | undefined;
      for await (const r of withStallGuard(this.client.copyNodes([{ uid: item.uid, name: item.name }], made.uid), SDK_STALL_MS, "copyNodes(computer)")) {
        const result: any = r;
        if (!result?.ok) throw result?.error instanceof Error ? result.error : new Error(NOT_FOUND);
        if (typeof result.newUid === "string") copy = result.newUid;
      }
      if (!copy) throw new Error(NOT_COPIED);
      if (item.folder && (await nodesUnder(this.client, copy)) !== (await nodesUnder(this.client, item.uid))) throw new Error(NOT_COPIED);
    }
    return made.name;
  }

  /**
   * Adds a folder of this computer; `rules`, when given, becomes its `.protonignore` before anything
   * is sent. `hostPath` is the folder's real path when `localPath` is the document portal's view of it.
   * A Drive folder of the same name is taken only when it was synced with this same folder before.
   */
  async addFolder(localPath: string, rules: string | null = null, hostPath?: string): Promise<SyncedFolderView> {
    const full = await this.checkedFolder(localPath);
    const real = keptHostPath(full, hostPath);
    const me = await this.readMe();
    if (!me) throw new Error(NO_DEVICE);
    this.checkOverlap(real ?? full);
    if (rules !== null) await writeRules(full, rules);
    const wanted = driveNameFor(full);
    const taken = new Set(this.deps.folders.all().map((f) => f.driveFolderUid));
    const there = (await driveChildren(this.client, me.rootFolderUid)).get(wanted);
    let driveFolderUid: string;
    let name = wanted;
    if (there?.kind === "folder" && !taken.has(there.uid) && this.origins().has(folderOrigin(there.uid, real ?? full, ignoresCase(this.deps.platform)))) {
      driveFolderUid = there.uid;
    } else {
      const made = await this.makeFolder(me.rootFolderUid, wanted, !!there);
      driveFolderUid = made.uid;
      name = made.name;
    }
    return this.putFolder({ localPath: full, ...(real ? { hostPath: real } : {}), name, driveFolderUid, deviceUid: me.uid });
  }

  /**
   * Keeps a folder of another computer in sync with an empty folder here. Refuses a folder here
   * that holds anything, so nothing of this computer's is ever mixed into another's.
   */
  async addForeign(deviceUid: string, driveFolderUid: string, localPath: string, hostPath?: string): Promise<SyncedFolderView> {
    const full = await this.checkedFolder(localPath);
    const real = keptHostPath(full, hostPath);
    const devices = await this.readDevices();
    const device = devices.find((d) => d.uid === deviceUid);
    if (!device || deviceUid === this.me?.uid) throw new Error(NOT_FOUND);
    if ((await readdir(full).catch(() => [null])).length > 0) throw new Error(NOT_EMPTY);
    if (this.deps.folders.all().some((f) => f.driveFolderUid === driveFolderUid)) throw new Error(ALREADY_SYNCED);
    this.checkOverlap(real ?? full);
    const top: any = await this.client.getNode(driveFolderUid);
    if (!top || top.trashTime || top.type !== "folder") throw new Error(NOT_FOUND);
    const name = top.name?.ok ? String(top.name.value) : driveNameFor(full);
    return this.putFolder({ localPath: full, ...(real ? { hostPath: real } : {}), name, driveFolderUid, deviceUid, foreign: true, sourceName: device.name });
  }

  /**
   * Syncs a folder of this computer on Drive, one no longer synced, with a folder here again: the
   * folder it came from or any other, its files kept on both sides.
   */
  async addOwnAgain(driveFolderUid: string, localPath: string, hostPath?: string): Promise<SyncedFolderView> {
    const full = await this.checkedFolder(localPath);
    const real = keptHostPath(full, hostPath);
    const me = await this.readMe();
    if (!me) throw new Error(NO_DEVICE);
    if (this.deps.folders.all().some((f) => f.driveFolderUid === driveFolderUid)) throw new Error(ALREADY_SYNCED);
    this.checkOverlap(real ?? full);
    const top: any = await this.client.getNode(driveFolderUid);
    if (!top || top.trashTime || top.type !== "folder" || top.parentUid !== me.rootFolderUid) throw new Error(NOT_FOUND);
    const name = top.name?.ok ? String(top.name.value) : driveNameFor(full);
    return this.putFolder({ localPath: full, ...(real ? { hostPath: real } : {}), name, driveFolderUid, deviceUid: me.uid });
  }

  /** Notes the real path of a folder reached through the document portal, and watches it there when the sandbox reaches it. */
  setHostPath(id: string, hostPath: string): SyncedFolderView | null {
    const folder = this.deps.folders.update(id, (f) => {
      const real = keptHostPath(f.localPath, hostPath);
      return real ? { ...f, hostPath: real } : f;
    });
    if (!folder) return null;
    if (this.started) this.rewatch();
    return this.view(folder);
  }

  /** Writes a synced folder's `.protonignore`; a run goes over the folder again with it. */
  async setRules(id: string, rules: string): Promise<SyncedFolderView | null> {
    const folder = this.deps.folders.get(id);
    if (!folder) return null;
    await writeRules(folder.localPath, rules);
    if (!folder.paused) this.enqueue(id);
    return this.view(this.deps.folders.get(id) ?? folder);
  }

  pause(id: string): SyncedFolderView | null {
    const folder = this.deps.folders.update(id, (f) => ({ ...f, paused: true }));
    if (!folder) return null;
    this.drop(id);
    return this.view(folder);
  }

  resume(id: string): SyncedFolderView | null {
    const folder = this.deps.folders.update(id, (f) => ({ ...f, paused: false, last: null }));
    if (!folder) return null;
    this.enqueue(id);
    return this.view(folder);
  }

  /** Stops syncing the folder; the folder here and the folder on Drive both stay as they are. */
  remove(id: string): boolean {
    this.drop(id);
    const gone = this.deps.folders.remove(id);
    if (gone) {
      this.deps.base.remove(id);
      this.rewatch();
    }
    return gone;
  }

  /** The held deletes go ahead. */
  async applyHeld(id: string): Promise<SyncedFolderView | null> {
    const folder = this.deps.folders.update(id, (f) =>
      f.held ? { ...f, approved: [...f.approved.filter((a) => a.side !== f.held!.side), f.held], held: null, last: null } : f,
    );
    if (!folder) return null;
    this.enqueue(id);
    return this.view(folder);
  }

  /** The held deletes are undone: what was deleted on one side comes back from the other. */
  async restoreHeld(id: string): Promise<SyncedFolderView | null> {
    return this.exclusive(id, async (folder) => {
      if (!folder.held) return;
      const base = this.loadBase(folder.id);
      if (!base) throw new Error("store locked");
      for (const key of folder.held.keys) {
        for (const k of [...base.keys()]) if (k === key || k.startsWith(`${key}/`)) base.delete(k);
      }
      this.saveBase(folder.id, base);
      this.deps.folders.update(id, (f) => ({ ...f, held: null, approved: [], last: null }));
    });
  }

  /**
   * Settles a conflict: "drive" keeps Drive's version and deletes the copy on both sides; "local"
   * puts this computer's copy back under the name, as the file's next revision on Drive; "both"
   * keeps the copy as a file of its own.
   */
  async resolveConflict(id: string, rel: string, keep: "drive" | "local" | "both"): Promise<SyncedFolderView | null> {
    return this.exclusive(id, async (folder) => {
      const conflict = folder.conflicts.find((c) => c.rel === rel);
      if (!conflict) return;
      if (keep !== "both") {
        const base = this.loadBase(folder.id);
        if (!base) throw new Error("store locked");
        const copyPath = insideRoot(folder.localPath, conflict.copy);
        const namePath = insideRoot(folder.localPath, conflict.rel);
        if (!copyPath || !namePath) throw new Error(NOT_FOUND);
        const copyKey = this.keyOf(conflict.copy);
        const copyNode = base.get(copyKey);
        if (keep === "drive") {
          this.watchers.ownWrite(folder.id, conflict.copy);
          if (await lstat(copyPath).catch(() => null)) await this.deps.recycle(copyPath);
        } else {
          if (!(await lstat(copyPath).catch(() => null))) throw new Error(NOT_FOUND);
          this.watchers.ownWrite(folder.id, conflict.rel);
          this.watchers.ownWrite(folder.id, conflict.copy);
          if (await lstat(namePath).catch(() => null)) await this.deps.recycle(namePath);
          await rename(copyPath, namePath);
        }
        if (copyNode) {
          await this.trash([copyNode.uid]);
          base.delete(copyKey);
        }
        this.saveBase(folder.id, base);
      }
      this.deps.folders.update(id, (f) => ({ ...f, conflicts: f.conflicts.filter((c) => c.rel !== rel) }));
    });
  }

  stop(): void {
    this.stopped = true;
    this.queue = [];
    this.running?.abort.abort();
    this.watchers.closeAll();
    this.wake.stop();
    const timers = this.deps.timers;
    for (const t of [this.everyTimer, this.retryTimer]) {
      if (t === null) continue;
      if (timers) timers.clear(t);
      else clearTimeout(t as ReturnType<typeof setTimeout>);
    }
    this.everyTimer = null;
    this.retryTimer = null;
    if (!this.running) this.kick();
  }

  private idleWaiters: (() => void)[] = [];

  /** Settles once no folder is waiting for a run or in one. */
  whenIdle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve();
    return new Promise((done) => this.idleWaiters.push(done));
  }

  private keyOf = (rel: string): string => (ignoresCase(this.deps.platform) ? rel.toLowerCase() : rel);

  private after(ms: number, fn: () => void): unknown {
    if (this.deps.timers) return this.deps.timers.set(fn, ms);
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  }

  private scheduleEvery(): void {
    this.everyTimer = this.after(this.deps.everyMs ?? EVERY_MS, () => {
      if (this.stopped) return;
      this.runAll();
      this.scheduleEvery();
    });
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null || this.stopped) return;
    this.retryTimer = this.after(OFFLINE_RETRY_MS, () => {
      this.retryTimer = null;
      for (const f of this.deps.folders.all()) if (!f.paused && f.last?.phase === "offline") this.enqueue(f.id);
    });
  }

  private rewatch(): void {
    if (this.stopped) return;
    const same = this.deps.sameFolder ?? sameFolderOnDisk;
    const plan = this.deps.watchPlan ?? ((f: SyncedFolder) => watchPlanOf(f, same));
    this.watchers.set(this.deps.folders.all().map((f) => ({ id: f.id, ...plan(f) })));
  }

  private async checkedFolder(localPath: string): Promise<string> {
    if (typeof localPath !== "string" || !isAbsolute(localPath)) throw new Error(NOT_FOUND);
    const full = resolve(localPath);
    const info = await lstat(full).catch(() => null);
    if (!info?.isDirectory()) throw new Error(NOT_FOUND);
    return full;
  }

  private checkOverlap(full: string): void {
    const caseless = ignoresCase(this.deps.platform);
    for (const f of this.deps.folders.all()) {
      const there = f.hostPath ?? f.localPath;
      if (pathsOverlap(there, full, caseless)) throw new Error(samePath(there, full, caseless) ? ALREADY_SYNCED : OVERLAPS);
    }
  }

  private origins(): Set<string> {
    return new Set((this.deps.origins?.read() ?? "").split(/\r?\n/).filter((line) => /^[0-9a-f]{32}$/.test(line)));
  }

  private noteOrigin(driveFolderUid: string, path: string): void {
    const line = folderOrigin(driveFolderUid, path, ignoresCase(this.deps.platform));
    const kept = [...this.origins()].filter((l) => l !== line);
    this.deps.origins?.write([...kept, line].slice(-ORIGINS_KEPT).join("\n") + "\n");
  }

  private putFolder(parts: Pick<SyncedFolder, "localPath" | "hostPath" | "name" | "driveFolderUid" | "deviceUid"> & { foreign?: boolean; sourceName?: string }): SyncedFolderView {
    const folder: SyncedFolder = {
      id: this.newId(),
      ...parts,
      paused: false,
      addedMs: this.now(),
      last: null,
      differs: [],
      conflicts: [],
      held: null,
      approved: [],
    };
    this.deps.folders.put(folder);
    if (!folder.foreign) this.noteOrigin(folder.driveFolderUid, folder.hostPath ?? folder.localPath);
    this.deps.changed();
    this.started = true;
    this.rewatch();
    this.enqueue(folder.id);
    return this.view(folder);
  }

  /** Runs `fn` on the folder with no run of it going and none starting, one at a time, then runs it again. */
  private async exclusive(id: string, fn: (folder: SyncedFolder) => Promise<void>): Promise<SyncedFolderView | null> {
    const before = this.exclusives.get(id);
    let release = () => {};
    const mine = new Promise<void>((done) => (release = done));
    const turn = (before ?? Promise.resolve()).then(() => mine);
    this.exclusives.set(id, turn);
    try {
      await before;
      this.drop(id);
      while (this.running?.id === id) await new Promise((r) => setTimeout(r, 20));
      const folder = this.deps.folders.get(id);
      if (!folder) return null;
      await fn(folder);
    } finally {
      release();
      if (this.exclusives.get(id) === turn) this.exclusives.delete(id);
      this.enqueue(id);
      this.kick();
    }
    const now = this.deps.folders.get(id);
    return now ? this.view(now) : null;
  }

  private pcName(): string {
    return deviceNameFor(this.deps.hostName, "Computer");
  }

  private async readDevices(signal?: AbortSignal): Promise<DeviceEntry[]> {
    const devices = await this.deps.devices(signal);
    this.known = devices;
    this.me = thisDevice(devices, parseDeviceUid(this.deps.device.read()));
    return devices;
  }

  private async readMe(signal?: AbortSignal): Promise<DeviceEntry | null> {
    await this.readDevices(signal);
    return this.me ?? null;
  }

  private async makeDevice(): Promise<DeviceEntry> {
    const known = await this.readMe();
    if (known) return known;
    const created: any = await this.client.createDevice(this.pcName(), deviceTypeFor(this.deps.platform));
    if (!created || typeof created.uid !== "string" || typeof created.rootFolderUid !== "string") throw new Error(NOT_FOUND);
    this.deps.device.write(created.uid);
    this.deps.changed();
    const listed = await this.readMe().catch(() => null);
    const entry: DeviceEntry = listed ?? {
      uid: created.uid,
      name: this.pcName(),
      kind: deviceKindFor(this.deps.platform),
      rootFolderUid: created.rootFolderUid,
    };
    this.me = entry;
    return entry;
  }

  /** A new folder under `parent`, under `name` or, when Drive holds it already, the next free name. */
  private async makeFolder(parent: string, name: string, nameTaken: boolean): Promise<{ uid: string; name: string }> {
    for (let attempt = 0; ; attempt++) {
      const free: string = nameTaken || attempt > 0 ? await this.client.getAvailableName(parent, name, NodeType.Folder) : name;
      try {
        return { uid: (await this.client.createFolder(parent, free)).uid as string, name: free };
      } catch (e) {
        if (!isSameName(e) || attempt > 0) throw e;
      }
    }
  }

  /** Whether the folder's computer is still on Drive; unknown before the computers were read. */
  private deviceThere(f: SyncedFolder): boolean | undefined {
    if (!this.known) return undefined;
    return f.foreign ? this.known.some((d) => d.uid === f.deviceUid) : !!this.me && f.deviceUid === this.me.uid;
  }

  private view(f: SyncedFolder): SyncedFolderView {
    const base = {
      id: f.id,
      name: f.name,
      localPath: f.localPath,
      ...(f.hostPath ? { hostPath: f.hostPath } : {}),
      driveFolderUid: f.driveFolderUid,
      differs: f.differs.slice(0, SHOWN_DIFFERS),
      conflicts: f.conflicts,
      ...(f.last?.atMs ? { lastMs: f.last.atMs } : {}),
      ...(f.foreign ? { foreign: true, sourceName: f.sourceName ?? "" } : {}),
    };
    const lastProgress = f.last?.progress ?? emptyProgress();
    if (this.deviceThere(f) === false) return { ...base, state: "error", problem: "device_missing", progress: lastProgress };
    if (f.paused) return { ...base, state: "paused", progress: lastProgress };
    if (this.running?.id === f.id) {
      return { ...base, state: "syncing", progress: { ...this.running.progress }, ...(this.running.current ? { current: { ...this.running.current } } : {}) };
    }
    if (f.held) return { ...base, state: "held", held: { side: f.held.side, count: f.held.count }, progress: lastProgress };
    if (!f.last || this.queue.includes(f.id)) return { ...base, state: "waiting", progress: lastProgress };
    return { ...base, state: f.last.phase, ...(f.last.problem ? { problem: f.last.problem } : {}), progress: f.last.progress };
  }

  private enqueue(id: string): void {
    if (this.stopped || this.queue.includes(id)) return;
    if (this.running?.id === id && !this.running.abort.signal.aborted) {
      this.queue.push(id);
      return;
    }
    this.queue.push(id);
    this.kick();
  }

  private drop(id: string): void {
    this.queue = this.queue.filter((q) => q !== id);
    if (this.running?.id === id) this.running.abort.abort();
  }

  private kick(): void {
    if (this.running) return;
    const at = this.stopped ? -1 : this.queue.findIndex((q) => !this.exclusives.has(q));
    if (at < 0) {
      if (this.stopped || this.queue.length === 0) for (const done of this.idleWaiters.splice(0)) done();
      return;
    }
    const [id] = this.queue.splice(at, 1);
    const folder = this.deps.folders.get(id);
    if (!folder || folder.paused || folder.held) {
      this.kick();
      return;
    }
    const run: Running = { id, abort: new AbortController(), progress: emptyProgress() };
    this.running = run;
    void this.runFolder(folder, run).finally(() => {
      if (this.running === run) this.running = null;
      this.kick();
    });
  }

  private loadBase(id: string): Map<string, BaseNode> | null {
    const raw = this.deps.base.read(id);
    if (raw === undefined) return null;
    return parseBase(raw, this.keyOf);
  }

  private saveBase(id: string, base: Map<string, BaseNode>): void {
    this.deps.base.write(id, serializeBase(base));
  }

  private async runFolder(folder: SyncedFolder, run: Running): Promise<void> {
    let phase: RunPhase = "synced";
    let problem: FolderProblem | undefined;
    let found: { differs: string[]; conflicts: SyncConflict[]; held: HeldBatch | null } = { differs: [], conflicts: [], held: null };
    try {
      const out = await this.reconcile(folder, run);
      found = out;
      problem = out.problem;
      if (out.held) phase = "held";
      else if (problem) phase = "error";
    } catch (e) {
      if (run.abort.signal.aborted) return;
      if (isTransient(e)) phase = "offline";
      else {
        phase = "error";
        problem = "failed";
        this.deps.log?.(`[computer-sync] run failed: ${e instanceof Error ? e.name : "unknown"}\n`);
      }
    }
    if (run.abort.signal.aborted) return;
    const before = this.deps.folders.get(folder.id);
    const newConflicts = found.conflicts.length;
    const updated = this.deps.folders.update(folder.id, (f) => ({
      ...f,
      last: { phase, atMs: this.now(), ...(problem ? { problem } : {}), progress: { ...run.progress } },
      differs: phase === "offline" ? f.differs : found.differs.slice(0, DIFFERS_KEPT),
      conflicts: [...f.conflicts, ...found.conflicts].slice(-CONFLICTS_KEPT),
      held: found.held,
      approved: phase === "synced" || phase === "error" ? [] : f.approved,
    }));
    if (phase === "offline") this.scheduleRetry();
    this.rewatch();
    if (updated && (newConflicts > 0 || (found.held && !before?.held))) {
      this.deps.attention?.({ name: updated.name, conflicts: updated.conflicts.length, held: found.held });
    }
    this.deps.log?.(
      `[computer-sync] run ${phase}: moved ${run.progress.filesDone}/${run.progress.filesTotal}, conflicts ${newConflicts}, failed ${run.progress.failed}\n`,
    );
  }

  /** One run over a folder: both sides read whole, the plan made, and done step by step. */
  private async reconcile(
    folder: SyncedFolder,
    run: Running,
  ): Promise<{ problem?: FolderProblem; differs: string[]; conflicts: SyncConflict[]; held: HeldBatch | null }> {
    const signal = run.abort.signal;
    const nothing = { differs: [], conflicts: [], held: null };
    if (!this.known) await this.readDevices(signal);
    if (this.deviceThere(folder) === false) {
      await this.readDevices(signal);
      if (this.deviceThere(folder) === false) return { ...nothing, problem: "device_missing" };
    }
    if (!(await lstat(folder.localPath).catch(() => null))?.isDirectory()) return { ...nothing, problem: "local_missing" };
    const top: any = await this.client.getNode(folder.driveFolderUid).catch((e: unknown) => {
      if (isTransient(e)) throw e;
      return null;
    });
    if (!top || top.trashTime || top.ok === false) return { ...nothing, problem: "drive_missing" };
    const base = this.loadBase(folder.id);
    if (!base) throw Object.assign(new Error("store locked"), { name: "StoreLocked" });

    const rules = new SyncIgnore(ignoresCase(this.deps.platform));
    const walk = await walkLocal(folder.localPath, rules, signal);
    const local = new Map<string, LocalNode>();
    for (const rel of walk.dirs) local.set(this.keyOf(rel), { rel, kind: "dir" });
    for (const f of walk.files) local.set(this.keyOf(f.rel), { rel: f.rel, kind: "file", size: f.size, mtimeMs: f.modified.getTime() });
    const tree = await driveTree(this.client, folder.driveFolderUid, this.keyOf, this.deps.platform, signal);
    for (const uid of tree.uids) this.driveUids.add(uid);
    const digests = new Set([...digestWanted(local, tree.nodes, base, TIME_SLACK_MS), ...moveDigestWanted(local, tree.nodes, base, TIME_SLACK_MS)]);
    for (const k of digests) {
      const l = local.get(k);
      if (l?.kind !== "file") continue;
      const sha1 = await sha1Of(insideRoot(folder.localPath, l.rel) ?? "", signal);
      if (sha1) local.set(k, { ...l, sha1 });
    }

    const plan = planSync({
      local,
      drive: tree.nodes,
      base,
      localUnknown: walk.unknown.map(this.keyOf),
      driveUnknown: tree.unknown.map(this.keyOf),
      localKeepsMore: new Set([...walk.keepsMore].map(this.keyOf)),
      driveKeepsMore: new Set(tree.unplaceable.map((rel) => this.keyOf(parentRel(rel)))),
      ignored: (rel, kind) => rules.ignores(rel, kind),
      keyOf: this.keyOf,
      slackMs: TIME_SLACK_MS,
      localWins: (rel) => rel === IGNORE_FILE,
    });
    const differs = [...plan.clashes, ...tree.unplaceable];
    const held = heldDeletes(plan, folder.approved);
    if (held) return { differs, conflicts: [], held };

    const transfers = plan.ops.filter((o) => o.op === "upload" || o.op === "download" || o.op === "conflict");
    run.progress.filesTotal = transfers.length;
    run.progress.bytesTotal = transfers.reduce((sum, o) => sum + this.opSize(o, local), 0);
    run.progress.failed = walk.unreadable;

    const dirUids = new Map<string, { rel: string; uid: string }>([["", { rel: "", uid: folder.driveFolderUid }]]);
    for (const [k, n] of tree.nodes) if (n.kind === "dir") dirUids.set(k, { rel: n.rel, uid: n.uid });
    const conflicts: SyncConflict[] = [];
    const ctx: ExecContext = { folder, run, base, dirUids, local, conflicts };
    let sinceSave = 0;
    let driveTouched = false;
    for (const op of plan.ops) {
      if (signal.aborted) throw new Error("cancelled");
      try {
        if (await this.apply(op, ctx)) driveTouched = true;
      } catch (e) {
        if (signal.aborted) throw e;
        if (isTransient(e)) {
          this.saveBase(folder.id, base);
          throw e;
        }
        run.progress.failed++;
        this.deps.log?.(`[computer-sync] ${op.op} failed: ${e instanceof Error ? e.message.slice(0, 80) : "unknown"}\n`);
      } finally {
        run.current = undefined;
      }
      if (++sinceSave >= SAVE_EVERY) {
        this.saveBase(folder.id, base);
        sinceSave = 0;
      }
    }
    this.saveBase(folder.id, base);
    if (driveTouched) this.deps.changed();
    return { differs, conflicts, held: null, ...(run.progress.failed > 0 ? { problem: "upload_failed" as const } : {}) };
  }

  private opSize(op: Op, local: Map<string, LocalNode>): number {
    if (op.op === "download" || op.op === "conflict") {
      const l = op.op === "conflict" ? local.get(this.keyOf(op.rel)) : undefined;
      return (op.size ?? 0) + (l?.kind === "file" ? l.size : 0);
    }
    if (op.op === "upload") {
      const l = local.get(this.keyOf(op.rel));
      return l?.kind === "file" ? l.size : 0;
    }
    return 0;
  }

  private parentUid(ctx: ExecContext, rel: string): string {
    const found = ctx.dirUids.get(this.keyOf(parentRel(rel)));
    if (!found) throw new Error(NOT_FOUND);
    return found.uid;
  }

  private async trash(uids: string[]): Promise<void> {
    for await (const r of withStallGuard(this.client.trashNodes(uids), SDK_STALL_MS, "trashNodes(computer sync)")) {
      const res: any = r;
      if (res && res.ok === false) throw new Error(typeof res.error === "string" ? res.error : "trash failed");
    }
  }

  private forgetUnder(base: Map<string, BaseNode>, key: string): void {
    for (const k of [...base.keys()]) if (k === key || k.startsWith(`${key}/`)) base.delete(k);
  }

  /** Does one step of the plan; answers whether it changed Drive. */
  private async apply(op: Op, ctx: ExecContext): Promise<boolean> {
    const { folder, base } = ctx;
    const root = folder.localPath;
    const at = (rel: string) => {
      const path = insideRoot(root, rel);
      if (!path) throw new Error(NOT_FOUND);
      return path;
    };
    switch (op.op) {
      case "forget":
        base.delete(op.key);
        return false;
      case "adopt":
        base.set(this.keyOf(op.node.rel), op.node);
        if (op.node.kind === "dir") ctx.dirUids.set(this.keyOf(op.node.rel), { rel: op.node.rel, uid: op.node.uid });
        return false;
      case "moveLocal": {
        const to = at(op.to);
        if (this.keyOf(op.from) !== this.keyOf(op.to) && (await lstat(to).catch(() => null))) throw new Error(NAME_TAKEN);
        await mkdir(at(parentRel(op.to)), { recursive: true });
        this.watchers.ownWrite(folder.id, op.from);
        this.watchers.ownWrite(folder.id, op.to);
        await rename(at(op.from), to);
        rekey(base, this.keyOf(op.from), this.keyOf(op.to), base.get(this.keyOf(op.from))?.rel ?? op.from, op.to);
        return false;
      }
      case "moveDrive": {
        const fromKey = this.keyOf(op.from);
        const toKey = this.keyOf(op.to);
        if (this.keyOf(parentRel(op.from)) !== this.keyOf(parentRel(op.to))) {
          const target = this.parentUid(ctx, op.to);
          for await (const r of withStallGuard(this.client.moveNodes([op.uid], target), SDK_STALL_MS, "moveNodes(computer sync)")) {
            const res: any = r;
            if (res && res.ok === false) throw new Error("move failed");
          }
        }
        if (lastPart(op.from) !== lastPart(op.to)) await this.client.renameNode(op.uid, lastPart(op.to));
        rekey(base, fromKey, toKey, base.get(fromKey)?.rel ?? op.from, op.to);
        rekey(ctx.dirUids, fromKey, toKey, ctx.dirUids.get(fromKey)?.rel ?? op.from, op.to);
        return true;
      }
      case "mkdirDrive": {
        const parent = this.parentUid(ctx, op.rel);
        const name = lastPart(op.rel);
        let uid: string;
        try {
          uid = (await this.client.createFolder(parent, name)).uid as string;
        } catch (e) {
          if (!isSameName(e)) throw e;
          const there = (await driveChildren(this.client, parent)).get(name);
          if (there?.kind !== "folder") throw e;
          uid = there.uid;
        }
        base.set(this.keyOf(op.rel), { rel: op.rel, kind: "dir", uid });
        ctx.dirUids.set(this.keyOf(op.rel), { rel: op.rel, uid });
        this.driveUids.add(uid);
        return true;
      }
      case "mkdirLocal": {
        this.watchers.ownWrite(folder.id, op.rel);
        await mkdir(at(op.rel), { recursive: true });
        base.set(this.keyOf(op.rel), { rel: op.rel, kind: "dir", uid: op.uid });
        return false;
      }
      case "upload": {
        const sent = await this.sendFile(ctx, op.rel, op.replaceUid);
        return sent;
      }
      case "download":
        await this.fetchFile(ctx, op.rel, op.uid, op.rev, op.replace, op.size, op.mtimeMs);
        return false;
      case "conflict": {
        const name = lastPart(op.rel);
        const copyRel = childRel(parentRel(op.rel), conflictName(name, new Date(this.now()), conflictTag(this.deps.random)));
        this.watchers.ownWrite(folder.id, op.rel);
        this.watchers.ownWrite(folder.id, copyRel);
        await rename(at(op.rel), at(copyRel));
        base.delete(this.keyOf(op.rel));
        ctx.local.set(this.keyOf(copyRel), { ...(ctx.local.get(this.keyOf(op.rel)) as LocalNode), rel: copyRel });
        ctx.conflicts.push({ rel: op.rel, copy: copyRel, atMs: this.now() });
        ctx.run.progress.filesTotal++;
        await this.fetchFile(ctx, op.rel, op.uid, op.rev, false, op.size, op.mtimeMs);
        await this.sendFile(ctx, copyRel);
        return true;
      }
      case "trashDrive": {
        if (op.kind === "file") {
          const b = base.get(this.keyOf(op.rel));
          if (b?.kind === "file" && b.uid !== op.uid) return false;
        }
        await this.trash([op.uid]);
        this.forgetUnder(base, this.keyOf(op.rel));
        return true;
      }
      case "recycleLocal": {
        const path = at(op.rel);
        const b = base.get(this.keyOf(op.rel));
        const info = await lstat(path).catch(() => null);
        if (!info) {
          this.forgetUnder(base, this.keyOf(op.rel));
          return false;
        }
        if (op.kind === "file" && b?.kind === "file" && (info.size !== b.size || Math.abs(info.mtimeMs - b.mtimeMs) > TIME_SLACK_MS)) return false;
        this.watchers.ownWrite(folder.id, op.rel);
        await this.deps.recycle(path);
        this.forgetUnder(base, this.keyOf(op.rel));
        return false;
      }
    }
  }

  /** Sends a file, and keeps it in the base only when it did not change while it went. */
  private async sendFile(ctx: ExecContext, rel: string, replaceUid?: string): Promise<boolean> {
    const path = insideRoot(ctx.folder.localPath, rel);
    if (!path) throw new Error(NOT_FOUND);
    const before = await stat(path).catch(() => null);
    if (!before?.isFile()) return false;
    const progress = ctx.run.progress;
    const start = progress.bytesDone;
    ctx.run.current = { rel, size: before.size, done: 0, up: true };
    let sent: Uploaded | void;
    try {
      sent = await this.deps.upload(
        this.parentUid(ctx, rel),
        { rel, path, size: before.size, modified: before.mtime },
        ctx.run.abort.signal,
        (n) => {
          const done = Math.min(n, before.size);
          progress.bytesDone = start + done;
          if (ctx.run.current) ctx.run.current.done = done;
        },
        replaceUid,
      );
    } catch (e) {
      if (e instanceof Error && e.message === NAME_TAKEN) return false;
      throw e;
    }
    progress.bytesDone = start + before.size;
    progress.filesDone++;
    // A file still being written keeps the size and time it was read at, so the next run sends the rest as its next revision instead of making a conflict of it.
    if (sent) {
      ctx.base.set(this.keyOf(rel), { rel, kind: "file", uid: sent.uid, rev: sent.rev, size: before.size, mtimeMs: before.mtimeMs });
      this.driveUids.add(sent.uid);
    }
    return true;
  }

  /**
   * Fetches a Drive file to a hidden temporary name beside it, gives it Drive's time, and puts it
   * in place; a file here that changed since the plan was made is left as it is, for the next run.
   */
  private async fetchFile(ctx: ExecContext, rel: string, uid: string, rev: string, replace: boolean, size?: number, mtimeMs?: number): Promise<void> {
    const path = insideRoot(ctx.folder.localPath, rel);
    if (!path) throw new Error(NOT_FOUND);
    const name = lastPart(rel);
    if (!localNameOk(name, this.deps.platform)) return;
    const was = ctx.base.get(this.keyOf(rel));
    const unchanged = async () => {
      const now = await lstat(path).catch((e) => (isGone(e) ? null : Promise.reject(e)));
      if (!replace) return !now;
      if (!now) return true;
      return was?.kind === "file" && now.size === was.size && Math.abs(now.mtimeMs - was.mtimeMs) <= TIME_SLACK_MS;
    };
    if (!(await unchanged())) return;
    const dir = insideRoot(ctx.folder.localPath, parentRel(rel))!;
    await mkdir(dir, { recursive: true });
    const temp = `${dir}${sep}.~pfp-${randomUUID().slice(0, 8)}.tmp`;
    const progress = ctx.run.progress;
    const start = progress.bytesDone;
    ctx.run.current = { rel, size: size ?? 0, done: 0, up: false };
    try {
      await this.deps.download(uid, temp, ctx.run.abort.signal, (n) => {
        progress.bytesDone = start + n;
        if (ctx.run.current) ctx.run.current.done = n;
      });
      if (mtimeMs !== undefined) await utimes(temp, new Date(mtimeMs), new Date(mtimeMs));
      if (!(await unchanged())) {
        await rm(temp, { force: true });
        return;
      }
      this.watchers.ownWrite(ctx.folder.id, rel);
      await rename(temp, path);
    } catch (e) {
      await rm(temp, { force: true }).catch(() => {});
      throw e;
    }
    progress.filesDone++;
    const info = await stat(path);
    ctx.base.set(this.keyOf(rel), { rel, kind: "file", uid, rev, size: info.size, mtimeMs: info.mtimeMs });
  }
}

type ExecContext = {
  folder: SyncedFolder;
  run: Running;
  base: Map<string, BaseNode>;
  dirUids: Map<string, { rel: string; uid: string }>;
  local: Map<string, LocalNode>;
  conflicts: SyncConflict[];
};
