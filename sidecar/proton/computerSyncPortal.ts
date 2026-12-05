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

// A folder picked through the file chooser inside the Flatpak arrives as the document portal's
// view of it (`/run/user/<uid>/doc/<id>/<name>`). Reads and writes go through that view, but a
// change made to the real folder outside it raises no event there, so the folder is watched at
// its real path when the sandbox reaches the same folder there, and otherwise looked over on a
// short timer.

import { readdirSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

/** Whether `path` lies under the document portal's mount, as the file chooser hands folders out. */
export function isPortalPath(path: string, runtimeDir: string | undefined = process.env.XDG_RUNTIME_DIR): boolean {
  if (/^\/run\/(flatpak|user\/\d+)\/doc\//.test(path)) return true;
  return !!runtimeDir && path.startsWith(`${runtimeDir.replace(/\/+$/, "")}/doc/`);
}

/** The real path kept for a folder: only for a portal path, and only an absolute one. */
export function keptHostPath(localPath: string, hostPath: unknown): string | undefined {
  return typeof hostPath === "string" && hostPath && isAbsolute(hostPath) && !isPortalPath(hostPath) && isPortalPath(localPath) ? hostPath : undefined;
}

/** How a folder is watched: at which path, and whether it is also looked over on a timer. */
export type WatchPlan = { path: string; scan: boolean };

export function watchPlanOf(folder: { localPath: string; hostPath?: string }, sameFolder: (a: string, b: string) => boolean): WatchPlan {
  if (!isPortalPath(folder.localPath)) return { path: folder.localPath, scan: false };
  if (folder.hostPath && sameFolder(folder.hostPath, folder.localPath)) return { path: folder.hostPath, scan: false };
  return { path: folder.localPath, scan: true };
}

/**
 * Whether two paths show the same folder: the same names in it and the same modification time.
 * The sandbox has its own `/tmp`, home and system folders, so a path of the same spelling may
 * be another folder; the portal numbers its own inodes, so those cannot be compared.
 */
export function sameFolderOnDisk(a: string, b: string): boolean {
  try {
    const sa = statSync(a);
    const sb = statSync(b);
    if (!sa.isDirectory() || !sb.isDirectory() || Math.floor(sa.mtimeMs) !== Math.floor(sb.mtimeMs)) return false;
    const na = readdirSync(a).sort();
    const nb = readdirSync(b).sort();
    return na.length === nb.length && na.every((n, i) => n === nb[i]);
  } catch {
    return false;
  }
}
