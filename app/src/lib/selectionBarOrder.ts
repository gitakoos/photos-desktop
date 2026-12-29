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

/**
 * The selection bar's order, the same on every page: the page's main action first (Restore in the
 * trash, Unhide in Hidden), then organize, edit, take along and remove, the destructive ones last.
 * What does not fit goes into More from the end, so the main action is the last to leave.
 */
export const SELECTION_BAR_ORDER = [
  "restore",
  "unhide",
  "mergePeople",
  "addToAlbum",
  "share",
  "labels",
  "editDate",
  "editPlace",
  "makeGif",
  "makeCollage",
  "compress",
  "setCover",
  "download",
  "downloadZip",
  "freeUp",
  "offlineAdd",
  "offlineRemove",
  "removeFromAlbum",
  "removeFromPerson",
  "notPerson",
  "hide",
  "trash",
  "deleteForever",
] as const;

export type SelectionBarKey = (typeof SELECTION_BAR_ORDER)[number];

/** The actions a page offers, in the bar's order. */
export function inBarOrder<T extends { key: SelectionBarKey }>(actions: T[]): T[] {
  return [...actions].sort((a, b) => SELECTION_BAR_ORDER.indexOf(a.key) - SELECTION_BAR_ORDER.indexOf(b.key));
}
