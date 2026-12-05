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

// The Computers page's calls and the words it shows for each computer.

import { invoke } from "@tauri-apps/api/core";

import { rpc } from "./rpc";

export type DeviceKind = "windows" | "macos" | "linux" | "other";

/** A computer as the sidecar lists it; `name` is "" when Drive's name could not be read. */
export type DeviceEntry = {
  uid: string;
  name: string;
  kind: DeviceKind;
  rootFolderUid: string;
  createdMs?: number;
  lastSyncMs?: number;
};

export type FolderState = "waiting" | "syncing" | "synced" | "paused" | "error" | "offline" | "held";
export type FolderProblem = "upload_failed" | "local_missing" | "drive_missing" | "device_missing" | "failed";

export type FolderProgress = {
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  same: number;
  differs: number;
  failed: number;
};

/** A file changed on both sides: Drive's kept the name, this computer's became `copy`. */
export type SyncConflict = { rel: string; copy: string; atMs: number };

/** The file a run is sending or fetching now. */
export type SyncTransfer = { rel: string; size: number; done: number; up: boolean };

/** A folder of this computer kept in sync with a folder on Drive: its own, or another computer's (`foreign`). */
export type SyncedFolder = {
  id: string;
  name: string;
  localPath: string;
  /** The folder's real path, when `localPath` is the document portal's view of it inside the Flatpak. */
  hostPath?: string;
  driveFolderUid: string;
  state: FolderState;
  problem?: FolderProblem;
  progress: FolderProgress;
  differs: string[];
  lastMs?: number;
  foreign?: boolean;
  sourceName?: string;
  conflicts: SyncConflict[];
  /** Deletes held back for a yes: on which side they would happen, and how many files. */
  held?: { side: "here" | "drive"; count: number };
  current?: SyncTransfer;
};

export type ComputerSyncOverview = { devices: DeviceEntry[]; thisPc: DeviceEntry | null; pcName: string; folders: SyncedFolder[] };

/** A local folder's size as the add dialog shows it; `complete` is false when counting stopped early. */
export type FolderInspect = { files: number; bytes: number; complete: boolean; rules: string | null };

/** `ruled`: a written rule leaves it out. */
export type LocalEntry = { name: string; kind: "dir" | "file"; size?: number; ruled?: true };

export const computersApi = {
  list: (signal?: AbortSignal) => rpc<DeviceEntry[]>("myFilesDevices", {}, { signal }),
  overview: (signal?: AbortSignal) => rpc<ComputerSyncOverview>("computerSyncOverview", {}, { signal }),
  status: () => rpc<SyncedFolder[]>("computerSyncStatus"),
  addThisPc: () => rpc<DeviceEntry>("computerSyncAddDevice"),
  useAsThisPc: (uid: string) => rpc<DeviceEntry>("computerSyncUseDevice", { uid }),
  renameDevice: (uid: string, name: string) => rpc<DeviceEntry>("computerSyncRenameDevice", { uid, name }),
  removeDevice: (uid: string, copyFirst: boolean) => rpc<{ copiedInto?: string }>("computerSyncRemoveDevice", { uid, copyFirst }),
  copyToMyFiles: (uid: string, targetUid: string | undefined) => rpc<{ started: true }>("computerCopyToMyFiles", { uid, targetUid }),
  addFolder: (path: string, rules: string | null, hostPath?: string) => rpc<SyncedFolder>("computerSyncAddFolder", { path, rules, hostPath }),
  setHostPath: (id: string, hostPath: string) => rpc<SyncedFolder | null>("computerSyncSetHostPath", { id, hostPath }),
  /** The real path behind a folder the file chooser handed out through the document portal; null for any other. */
  hostPathOf: (path: string) => (isPortalPath(path) ? invoke<string | null>("portal_host_path", { path }).catch(() => null) : Promise.resolve(null)),
  setRules: (id: string, rules: string) => rpc<SyncedFolder | null>("computerSyncSetRules", { id, rules }),
  inspect: (path: string) => rpc<FolderInspect>("computerSyncInspect", { path }),
  listLocal: (path: string, rel: string, rules: string | null = null) => rpc<LocalEntry[]>("computerSyncList", { path, rel, rules }),
  pause: (id: string) => rpc<SyncedFolder | null>("computerSyncPause", { id }),
  resume: (id: string) => rpc<SyncedFolder | null>("computerSyncResume", { id }),
  remove: (id: string) => rpc<boolean>("computerSyncRemove", { id }),
  addOwn: (driveFolderUid: string, path: string, hostPath?: string) => rpc<SyncedFolder>("computerSyncAddOwn", { driveFolderUid, path, hostPath }),
  addForeign: (deviceUid: string, driveFolderUid: string, path: string, hostPath?: string) =>
    rpc<SyncedFolder>("computerSyncAddForeign", { deviceUid, driveFolderUid, path, hostPath }),
  resolve: (id: string, rel: string, keep: "drive" | "local" | "both") => rpc<SyncedFolder | null>("computerSyncResolve", { id, rel, keep }),
  held: (id: string, apply: boolean) => rpc<SyncedFolder | null>("computerSyncHeld", { id, apply }),
};

/** Whether a path is the document portal's view of a file or folder, as the file chooser hands them out inside the Flatpak. */
export function isPortalPath(path: string): boolean {
  return /^\/run\/(flatpak|user\/\d+)\/doc\//.test(path);
}

/** A synced folder's path as the person knows it: its real one, never the portal's; the folder's own name when the real one is not known. */
export function shownFolderPath(localPath: string, hostPath?: string | null): string {
  if (hostPath) return hostPath;
  return isPortalPath(localPath) ? localPath.slice(localPath.replace(/\/+$/, "").lastIndexOf("/") + 1).replace(/\/+$/, "") : localPath;
}

/** The computer of this kind already named as this one is, which may be this one added before. */
export function sameNamedComputer(devices: readonly DeviceEntry[], pcName: string, kind: DeviceKind): DeviceEntry | null {
  const wanted = pcName.trim().toLowerCase();
  return devices.find((d) => d.kind === kind && d.name.trim().toLowerCase() === wanted) ?? null;
}

/** The account's computers with this one first. */
export function thisPcFirst(devices: readonly DeviceEntry[], thisPc: DeviceEntry | null): DeviceEntry[] {
  if (!thisPc) return [...devices];
  const mine = devices.find((d) => d.uid === thisPc.uid) ?? thisPc;
  return [mine, ...devices.filter((d) => d.uid !== thisPc.uid)];
}

/** Whether any folder is waiting for a run or in one, so its status is worth asking again. */
export const anyMoving = (folders: readonly SyncedFolder[]): boolean => folders.some((f) => f.state === "waiting" || f.state === "syncing");

/** The conflicts of every folder, and the folders holding deletes back, for the banners. */
export function needsAttention(folders: readonly SyncedFolder[]): { conflicts: number; held: SyncedFolder[] } {
  return { conflicts: folders.reduce((n, f) => n + f.conflicts.length, 0), held: folders.filter((f) => f.state === "held" && !!f.held) };
}

const PROBLEM_KEYS: Record<FolderProblem, { key: string; linux?: string }> = {
  upload_failed: { key: "computers.problemUploadFailed" },
  local_missing: { key: "computers.problemLocalMissing", linux: "computers.problemLocalMissingLinux" },
  drive_missing: { key: "computers.problemDriveMissing" },
  device_missing: { key: "computers.problemDeviceMissing", linux: "computers.problemDeviceMissingLinux" },
  failed: { key: "computers.problemFailed" },
};

/** The line a synced folder shows under its name. */
export function folderStatusText(folder: SyncedFolder, t: (key: string, vars?: Record<string, string | number>) => string, windows: boolean): string {
  switch (folder.state) {
    case "waiting":
      return t("computers.stateWaiting");
    case "syncing":
      return folder.progress.filesTotal > 0
        ? t("computers.stateSyncing", { done: Math.min(folder.progress.filesDone + 1, folder.progress.filesTotal), total: folder.progress.filesTotal })
        : t("computers.stateChecking");
    case "paused":
      return t("computers.statePaused");
    case "synced":
      return t("computers.stateSynced");
    case "offline":
      return t("computers.stateOffline");
    case "held":
      return t("computers.stateHeld");
    case "error": {
      const words = PROBLEM_KEYS[folder.problem ?? "failed"] ?? PROBLEM_KEYS.failed;
      return t("computers.stateError", { message: t(!windows && words.linux ? words.linux : words.key) });
    }
  }
}

/** A synced folder's status, and how many of its files Drive holds with other contents, when any. */
export function folderSyncLine(folder: SyncedFolder, t: (key: string, vars?: Record<string, string | number>) => string, windows: boolean): string {
  const parts = [folderStatusText(folder, t, windows)];
  if (folder.conflicts.length > 0) parts.push(t("computers.conflictCount", { count: folder.conflicts.length }));
  if (folder.differs.length > 0) parts.push(t("computers.differs", { count: folder.differs.length }));
  return parts.join(" · ");
}

/** The text key for a folder that could not be added. */
export function addFolderErrorKey(e: unknown): string {
  const text = String((e as { message?: unknown })?.message ?? e);
  if (text.includes("ALREADY_SYNCED")) return "computers.errAlreadySynced";
  if (text.includes("OVERLAPS")) return "computers.errOverlaps";
  if (text.includes("NOT_FOUND")) return "computers.errNotFound";
  if (text.includes("NOT_EMPTY")) return "computers.errNotEmpty";
  return "computers.addFolderFailed";
}

const KIND_LABELS: Record<DeviceKind, string> = {
  windows: "computers.windows",
  macos: "computers.macos",
  linux: "computers.linux",
  other: "computers.other",
};

/** The locale key naming a computer's system. */
export const kindLabel = (kind: DeviceKind): string => KIND_LABELS[kind] ?? KIND_LABELS.other;

/** A computer's name, or the words for one whose name Drive could not give. */
export const computerName = (device: Pick<DeviceEntry, "name">, t: (key: string) => string): string =>
  device.name || t("computers.unnamed");
