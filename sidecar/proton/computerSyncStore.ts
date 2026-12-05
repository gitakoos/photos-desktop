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

// The folders of this computer kept in sync with its folder on Drive, and what each last came to.
// Kept sealed with the account's other data, so a sign-out forgets them; the device's own uid is
// kept apart (`computerDevice.ts`), so the same account signing in again finds this computer.

import { keptHostPath } from "./computerSyncPortal.ts";

export type FolderProblem = "upload_failed" | "local_missing" | "drive_missing" | "device_missing" | "failed";

/** A file changed on both sides: Drive's kept its name, this computer's became `copy`. */
export type SyncConflict = { rel: string; copy: string; atMs: number };

/** Deletes held back for a yes in the app: on which side they would happen, how many files, and their keys. */
export type HeldBatch = { side: "here" | "drive"; count: number; keys: string[] };

/** How far a run over a folder came: files and bytes to send, and what it left as it was. */
export type FolderProgress = {
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  /** Files already on Drive with the same name, size and time. */
  same: number;
  /** Files Drive holds under the same name with other contents, left for the two sides to settle. */
  differs: number;
  failed: number;
};

export type RunPhase = "synced" | "error" | "offline" | "held";

export type LastRun = { phase: RunPhase; atMs: number; problem?: FolderProblem; progress: FolderProgress };

export type SyncedFolder = {
  id: string;
  localPath: string;
  /** For a folder reached through the document portal: its real path, as the person knows it. */
  hostPath?: string;
  /** The folder's name on Drive, under the device's root. */
  name: string;
  driveFolderUid: string;
  deviceUid: string;
  paused: boolean;
  addedMs: number;
  /** Null until a run over the folder finished, and while one has not finished since it was added or resumed. */
  last: LastRun | null;
  /** Paths, relative to the folder, that hold a file on one side and a folder on the other; at most DIFFERS_KEPT. */
  differs: string[];
  /** Another computer's folder kept in sync here; `sourceName` is that computer's name. */
  foreign?: boolean;
  sourceName?: string;
  conflicts: SyncConflict[];
  /** Deletes waiting for a yes; the folder does not run until they get one or are put back. */
  held: HeldBatch | null;
  /** Deletes said yes to, for the next run: at most one batch for each side. */
  approved: HeldBatch[];
};

export const DIFFERS_KEPT = 200;
export const CONFLICTS_KEPT = 500;
const HELD_KEYS_KEPT = 100_000;

const PROBLEMS: readonly FolderProblem[] = ["upload_failed", "local_missing", "drive_missing", "device_missing", "failed"];

export const emptyProgress = (): FolderProgress => ({ filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesDone: 0, same: 0, differs: 0, failed: 0 });

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

function progressOf(raw: any): FolderProgress {
  const p = raw && typeof raw === "object" ? raw : {};
  return {
    filesTotal: count(p.filesTotal),
    filesDone: count(p.filesDone),
    bytesTotal: count(p.bytesTotal),
    bytesDone: count(p.bytesDone),
    same: count(p.same),
    differs: count(p.differs),
    failed: count(p.failed),
  };
}

function lastOf(raw: any): LastRun | null {
  if (!raw || !["synced", "error", "offline", "held"].includes(raw.phase)) return null;
  const problem = PROBLEMS.includes(raw.problem) ? (raw.problem as FolderProblem) : undefined;
  return { phase: raw.phase, atMs: count(raw.atMs), ...(problem ? { problem } : {}), progress: progressOf(raw.progress) };
}

function conflictsOf(raw: any): SyncConflict[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c: any) => c && typeof c.rel === "string" && c.rel && typeof c.copy === "string" && c.copy)
    .slice(0, CONFLICTS_KEPT)
    .map((c: any) => ({ rel: c.rel, copy: c.copy, atMs: count(c.atMs) }));
}

function batchOf(raw: any): HeldBatch | null {
  if (!raw || (raw.side !== "here" && raw.side !== "drive") || !Array.isArray(raw.keys)) return null;
  const keys = raw.keys.filter((k: unknown) => typeof k === "string").slice(0, HELD_KEYS_KEPT);
  return { side: raw.side, count: count(raw.count), keys };
}

function approvedOf(raw: any): HeldBatch[] {
  const batches = (Array.isArray(raw) ? raw : [raw]).map(batchOf).filter((b): b is HeldBatch => b !== null);
  return (["here", "drive"] as const).flatMap((side) => batches.filter((b) => b.side === side).slice(-1));
}

function folderOf(raw: any): SyncedFolder | null {
  if (!raw || typeof raw !== "object") return null;
  const id = text(raw.id);
  const localPath = text(raw.localPath);
  const driveFolderUid = text(raw.driveFolderUid);
  const deviceUid = text(raw.deviceUid);
  if (!id || !localPath || !driveFolderUid || !deviceUid) return null;
  return {
    id,
    localPath,
    ...(keptHostPath(localPath, raw.hostPath) ? { hostPath: raw.hostPath as string } : {}),
    name: text(raw.name),
    driveFolderUid,
    deviceUid,
    paused: raw.paused === true,
    addedMs: count(raw.addedMs),
    last: lastOf(raw.last),
    differs: Array.isArray(raw.differs) ? raw.differs.filter((d: unknown) => typeof d === "string").slice(0, DIFFERS_KEPT) : [],
    ...(raw.foreign === true ? { foreign: true, sourceName: text(raw.sourceName) } : {}),
    conflicts: conflictsOf(raw.conflicts),
    held: batchOf(raw.held),
    approved: approvedOf(raw.approved),
  };
}

/** The folder list as written; anything unreadable in it is dropped, never thrown. */
export function parseSyncedFolders(bytes: Buffer | string | null): SyncedFolder[] {
  if (!bytes) return [];
  try {
    const raw = JSON.parse(bytes.toString());
    const list = Array.isArray(raw?.folders) ? raw.folders : [];
    const seen = new Set<string>();
    const out: SyncedFolder[] = [];
    for (const item of list) {
      const folder = folderOf(item);
      if (!folder || seen.has(folder.id)) continue;
      seen.add(folder.id);
      out.push(folder);
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeSyncedFolders(folders: readonly SyncedFolder[]): Buffer {
  return Buffer.from(JSON.stringify({ version: 1, folders }), "utf8");
}

/** `read` answers undefined while the store cannot be read, which is never taken for an empty list. */
export type SealedFile = { read: () => Buffer | null | undefined; write: (plain: Buffer) => void };

/** The list in memory, written through on every change. */
export class SyncedFolderList {
  private folders: SyncedFolder[] | null = null;

  constructor(private readonly file: SealedFile) {}

  all(): SyncedFolder[] {
    if (!this.folders) {
      const raw = this.file.read();
      if (raw === undefined) return [];
      this.folders = parseSyncedFolders(raw);
    }
    return this.folders.map((f) => ({ ...f, differs: [...f.differs], conflicts: [...f.conflicts], approved: f.approved.map((a) => ({ ...a, keys: [...a.keys] })) }));
  }


  /** Whether the list could be read; false while the store is locked. */
  readable(): boolean {
    return this.folders !== null || this.file.read() !== undefined;
  }

  get(id: string): SyncedFolder | null {
    return this.all().find((f) => f.id === id) ?? null;
  }

  put(folder: SyncedFolder): void {
    if (!this.readable()) throw new Error("store locked");
    const list = this.all();
    const at = list.findIndex((f) => f.id === folder.id);
    if (at >= 0) list[at] = folder;
    else list.push(folder);
    this.save(list);
  }

  update(id: string, change: (folder: SyncedFolder) => SyncedFolder): SyncedFolder | null {
    if (!this.readable()) return null;
    const list = this.all();
    const at = list.findIndex((f) => f.id === id);
    if (at < 0) return null;
    list[at] = change(list[at]);
    this.save(list);
    return list[at];
  }

  remove(id: string): boolean {
    const list = this.all();
    const kept = list.filter((f) => f.id !== id);
    if (kept.length === list.length) return false;
    this.save(kept);
    return true;
  }

  private save(list: SyncedFolder[]): void {
    this.folders = list;
    this.file.write(serializeSyncedFolders(list));
  }
}
