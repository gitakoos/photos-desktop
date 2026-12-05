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

import type { AlbumLayout } from "./albumView";
import { fileIconOf, fileTypeOf, type FileIconKind } from "./filePreview";
import { typeOf } from "./myFiles";

/** A trashed item as the Trash view sorts and filters it. */
export type TrashRow = { name: string; type: string; mediaType: string | null; captureTime: number; size?: number };

export type TrashKind = "photos" | "videos" | "documents" | "other" | "folders";
export type TrashFilter = "all" | TrashKind;
export const TRASH_FILTERS: readonly TrashFilter[] = ["all", "photos", "videos", "documents", "other", "folders"];

export type TrashSortKey = "name" | "date" | "size" | "type";
export type TrashSort = { by: TrashSortKey; asc: boolean };
export const TRASH_SORT_KEYS: readonly TrashSortKey[] = ["name", "date", "size", "type"];

export type TrashPrefs = { sort: TrashSort; filter: TrashFilter; layout: AlbumLayout };
export const DEFAULT_TRASH_PREFS: TrashPrefs = { sort: { by: "date", asc: false }, filter: "all", layout: "grid" };

export const TRASH_SORT_LABELS: Record<TrashSortKey, string> = {
  name: "myFilesView.sortName",
  date: "trash.sortDate",
  size: "myFilesView.sortSize",
  type: "myFilesView.sortType",
};

export const TRASH_FILTER_LABELS: Record<TrashFilter, string> = {
  all: "myFilesView.filterAll",
  photos: "myFilesView.filterPhotos",
  videos: "myFilesView.filterVideos",
  documents: "trash.filterDocuments",
  other: "myFilesView.filterOther",
  folders: "trash.filterFolders",
};

/** The stored Trash view choices, each part that is not one this build knows read as the default. */
export function readTrashPrefs(v: unknown): TrashPrefs {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Record<keyof TrashPrefs, unknown>>;
  const sort = (o.sort && typeof o.sort === "object" ? o.sort : {}) as Partial<Record<keyof TrashSort, unknown>>;
  return {
    sort: {
      by: TRASH_SORT_KEYS.includes(sort.by as TrashSortKey) ? (sort.by as TrashSortKey) : DEFAULT_TRASH_PREFS.sort.by,
      asc: typeof sort.asc === "boolean" ? sort.asc : DEFAULT_TRASH_PREFS.sort.asc,
    },
    filter: TRASH_FILTERS.includes(o.filter as TrashFilter) ? (o.filter as TrashFilter) : DEFAULT_TRASH_PREFS.filter,
    layout: o.layout === "list" ? "list" : "grid",
  };
}

const DOCUMENT_ICONS = new Set<FileIconKind>(["pdf", "doc", "text", "markdown", "sheet", "slides", "protonDoc", "protonSheet"]);

/** Whether an item is a folder or an album, which hold others rather than being a file. */
export const isContainer = (row: Pick<TrashRow, "type">): boolean => row.type === "folder" || row.type === "album";

/** Which filter group a trashed item falls in. */
export function trashKind(row: TrashRow): TrashKind {
  if (isContainer(row)) return "folders";
  const entry = { name: row.name, mediaType: row.mediaType ?? undefined };
  const { key } = fileTypeOf(entry);
  if (key === "fileType.video" || key === "fileType.aVideo") return "videos";
  if (key === "fileType.image" || key === "fileType.anImage") return "photos";
  return DOCUMENT_ICONS.has(fileIconOf(entry)) ? "documents" : "other";
}

/** The filters worth offering: All, and each group that holds something. */
export function trashFiltersFor(rows: readonly TrashRow[]): TrashFilter[] {
  const present = new Set(rows.map(trashKind));
  return TRASH_FILTERS.filter((f) => f === "all" || present.has(f));
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareRows(a: TrashRow, b: TrashRow, by: TrashSortKey): number {
  switch (by) {
    case "date":
      return a.captureTime - b.captureTime;
    case "size":
      return (a.size ?? 0) - (b.size ?? 0);
    case "type":
      return collator.compare(typeOf(a.name), typeOf(b.name));
    default:
      return 0;
  }
}

/**
 * What the Trash view shows under a filter and a sort: folders and albums first, by name, then
 * the rest by the sort, the name settling a tie. Turning the sort round turns both groups round.
 */
export function shownTrash<T extends TrashRow>(rows: readonly T[], filter: TrashFilter, sort: TrashSort): T[] {
  const dir = sort.asc ? 1 : -1;
  const kept = filter === "all" ? [...rows] : rows.filter((r) => trashKind(r) === filter);
  const containers = kept.filter(isContainer).sort((a, b) => dir * collator.compare(a.name, b.name));
  const files = kept
    .filter((r) => !isContainer(r))
    .sort((a, b) => dir * (compareRows(a, b, sort.by) || collator.compare(a.name, b.name)));
  return [...containers, ...files];
}
