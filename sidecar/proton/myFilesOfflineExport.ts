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

import { mkdir, open, rm, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import { freeOnDisk } from "./myFilesBrowse.ts";
import { safeName } from "./myFilesImport.ts";

const NOT_FOUND = "NOT_FOUND";
const NAMES_TRIED_MAX = 10_000;

export type OfflineExportDeps = {
  /** The edit waiting for a file (`MyFilesPendingEdits`), read before the kept copy. */
  pending: {
    pending(uid: string): { name: string } | null;
    copyTo(uid: string, dest: string, cancelled?: () => boolean): Promise<number>;
  };
  /** The kept copy's entry (`MyFilesOffline.kept`); null for a file with no copy here. */
  kept(uid: string): { name: string } | null;
  /** Writes the kept copy's plaintext over `dest`, removing it when it fails. */
  copyKept(uid: string, dest: string, cancelled?: () => boolean): Promise<number>;
  /** A folder kept offline (`MyFilesOffline.entry`); null for anything else. */
  folder?(uid: string): { name: string } | null;
  /** What a kept folder holds (`MyFilesOffline.children`). */
  children?(folderUid: string): { uid: string; kind: string; name: string }[];
};

export type OfflineExported = { uid: string; path: string; name: string; size: number; edited: boolean };
export type OfflineExportResult = OfflineExported | { uid: string; error: string };

/** Creates an empty file under a name `dir` has not got yet, named as downloads are, so nothing there is written over. */
async function claimFreeName(dir: string, name: string): Promise<{ path: string; name: string }> {
  const used = new Set<string>();
  for (let n = 0; n < NAMES_TRIED_MAX; n++) {
    const free = freeOnDisk(dir, name, false, used);
    const path = join(dir, free);
    try {
      await (await open(path, "wx")).close();
      return { path, name: free };
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
    }
  }
  throw new Error("NAME_TAKEN");
}

/** Creates a folder under a name `dir` has not got yet, so nothing there is merged into. */
async function claimFreeFolder(dir: string, name: string): Promise<{ path: string; name: string }> {
  const used = new Set<string>();
  for (let n = 0; n < NAMES_TRIED_MAX; n++) {
    const free = freeOnDisk(dir, name, true, used);
    const path = join(dir, free);
    try {
      await mkdir(path);
      return { path, name: free };
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
      used.add(free.toLowerCase());
    }
  }
  throw new Error("NAME_TAKEN");
}

/** Copies a file kept offline into `destDir`: its waiting edit when there is one, else its kept copy. */
export async function exportOfflineFile(
  uid: string,
  destDir: string,
  deps: OfflineExportDeps,
  cancelled?: () => boolean,
): Promise<OfflineExported> {
  const dir = resolve(destDir);
  if (!isAbsolute(destDir) || !(await stat(dir).catch(() => null))?.isDirectory()) throw new Error(NOT_FOUND);
  const edit = deps.pending.pending(uid);
  const kept = edit ? null : deps.kept(uid);
  const source = edit ?? kept;
  if (!source) throw new Error(NOT_FOUND);
  const target = await claimFreeName(dir, safeName(source.name));
  try {
    const size = edit ? await deps.pending.copyTo(uid, target.path, cancelled) : await deps.copyKept(uid, target.path, cancelled);
    return { uid, path: target.path, name: target.name, size, edited: !!edit };
  } catch (e) {
    await rm(target.path, { force: true }).catch(() => undefined);
    throw e;
  }
}

const DEEPEST = 64;

/**
 * Each file in turn, and each folder kept offline as a new folder of its own with everything under
 * it, as it is kept here; one that fails is answered with its error and the rest go on. A file
 * inside a folder is answered as one given on its own.
 */
export async function exportOfflineFiles(
  uids: string[],
  destDir: string,
  deps: OfflineExportDeps,
  cancelled?: () => boolean,
): Promise<OfflineExportResult[]> {
  const results: OfflineExportResult[] = [];
  const one = async (uid: string, dir: string, depth: number): Promise<void> => {
    if (cancelled?.()) return;
    const folder = deps.pending.pending(uid) ? null : deps.folder?.(uid);
    if (!folder) {
      try {
        results.push(await exportOfflineFile(uid, dir, deps, cancelled));
      } catch (e) {
        results.push({ uid, error: String((e as Error)?.message ?? e) });
      }
      return;
    }
    let made: { path: string };
    try {
      made = await claimFreeFolder(resolve(dir), safeName(folder.name));
    } catch (e) {
      results.push({ uid, error: String((e as Error)?.message ?? e) });
      return;
    }
    if (depth >= DEEPEST) return;
    for (const child of deps.children?.(uid) ?? []) await one(child.uid, made.path, depth + 1);
  };
  const dir = resolve(destDir);
  if (!isAbsolute(destDir) || !(await stat(dir).catch(() => null))?.isDirectory()) throw new Error(NOT_FOUND);
  for (const uid of uids) await one(uid, dir, 0);
  return results;
}
