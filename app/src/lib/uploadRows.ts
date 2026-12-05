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

import type { UploadItem } from "../hooks/useUploads";
import type { SyncedFolder } from "./computers";
import type { MyFilesUploadItem, MyFilesUploadStatus } from "./myFiles";

export type UploadSource = "photos" | "myfiles";
export type UploadFilter = "all" | UploadSource;
export const UPLOAD_FILTERS: readonly UploadFilter[] = ["all", "photos", "myfiles"];

export type UploadDestination =
  | { kind: "photos" }
  | { kind: "album"; name: string }
  | { kind: "myfiles"; folderUid: string; path: string }
  | { kind: "computer"; folder: string; path: string };

/** One file on the Upload page, from either queue, with where it goes. */
export type UploadRow = Omit<UploadItem, "album"> & { key: string; source: UploadSource; destination: UploadDestination };

const toPhotosRow = (it: UploadItem, i: number): UploadRow => {
  const { album, ...rest } = it;
  return { ...rest, key: `p${i}`, source: "photos", destination: album ? { kind: "album", name: album } : { kind: "photos" } };
};

const toMyFilesRow = (it: MyFilesUploadItem, i: number): UploadRow => ({
  name: it.name,
  status: it.status,
  ...(it.status === "uploading" ? { size: it.size, sent: it.sent } : {}),
  key: `m${i}`,
  source: "myfiles",
  destination: { kind: "myfiles", folderUid: it.folderUid, path: it.folderPath },
});

/** The file a synced folder is sending to Drive now, if it is sending one. */
const toSyncRow = (folder: SyncedFolder): UploadRow[] => {
  const now = folder.current;
  if (!now?.up) return [];
  const cut = now.rel.lastIndexOf("/");
  return [
    {
      name: now.rel.slice(cut + 1),
      status: "uploading",
      size: now.size,
      sent: now.done,
      key: `s${folder.id}`,
      source: "myfiles",
      destination: { kind: "computer", folder: folder.name, path: cut < 0 ? "" : now.rel.slice(0, cut) },
    },
  ];
};

/** Both queues as one list, the photos' first, each in its own order, then what synced folders send. */
export function uploadRows(photos: readonly UploadItem[], myFiles: readonly MyFilesUploadItem[], synced: readonly SyncedFolder[] = []): UploadRow[] {
  return [...photos.map(toPhotosRow), ...myFiles.map(toMyFilesRow), ...synced.flatMap(toSyncRow)];
}

export const rowShown = (row: UploadRow, filter: UploadFilter): boolean => filter === "all" || row.source === filter;

export type UploadTotals = { total: number; done: number; skipped: number; failed: number };

/** The counts the page sums up, over the queues the filter shows. */
export function uploadTotals(photos: UploadTotals, myFiles: MyFilesUploadStatus | null, filter: UploadFilter): UploadTotals {
  const none = { total: 0, done: 0, skipped: 0, failed: 0 };
  const p = filter === "myfiles" ? none : photos;
  const m = filter === "photos" || !myFiles ? none : { total: myFiles.total, done: myFiles.done, skipped: 0, failed: myFiles.failed };
  return { total: p.total + m.total, done: p.done + m.done, skipped: p.skipped + m.skipped, failed: p.failed + m.failed };
}

/** A My files destination as the row names it: the folder path under My files, or My files itself. */
export const myFilesPlace = (root: string, path: string): string => (path ? `${root} / ${path.split("/").join(" / ")}` : root);
