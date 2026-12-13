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

import { menuOf } from "./menuGroups";

/** Every row a photo's right-click menu can hold, in every view that shows photos. */
export type PhotoMenuKey =
  | "open"
  | "album"
  | "removeFromAlbum"
  | "cover"
  | "labels"
  | "favorite"
  | "editDate"
  | "editPlace"
  | "editText"
  | "stripMeta"
  | "rename"
  | "compress"
  | "makeGif"
  | "makeCollage"
  | "share"
  | "offline"
  | "download"
  | "downloadZip"
  | "reveal"
  | "hide"
  | "unhide"
  | "trash";

/** The groups in reading order, as the My files menu sets its own apart: view, organize, edit, take along, hide, trash. */
export const PHOTO_MENU_GROUPS: readonly (readonly PhotoMenuKey[])[] = [
  ["open"],
  ["album", "removeFromAlbum", "cover", "labels", "favorite"],
  ["editDate", "editPlace", "editText", "stripMeta", "rename", "compress", "makeGif", "makeCollage"],
  ["share", "offline", "download", "downloadZip", "reveal"],
  ["hide", "unhide"],
  ["trash"],
];

/** A photo menu from the rows a view offers; a row it leaves out does not apply there and is not drawn. */
export function photoMenu<T extends { separator?: boolean }>(
  rows: Partial<Record<PhotoMenuKey, T | false | null | undefined>>,
): T[] {
  return menuOf<T>(PHOTO_MENU_GROUPS.map((group) => group.map((key) => rows[key])));
}
