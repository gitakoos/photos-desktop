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

import type { PhotoMenuKey } from "./photoMenu";

/** Every action a photo is offered somewhere: its menu rows, plus the viewer's editor and the faces and labels in its details. */
export type PhotoAction = PhotoMenuKey | "edit" | "faces";

/**
 * What would take a hidden photo out of Hidden. Hidden is a list of photos kept on this account, so
 * anything that puts the photo, or a new photo made from it, where the list does not reach is left
 * out: an album or a share others see, an edited copy, GIF or collage saved to the timeline, labels
 * and faces that search and People read. Taking a photo out of a hidden album stays offered, as on
 * the phone. Compress on Drive leaves hidden photos alone anyway.
 */
const LEAVES_HIDDEN: ReadonlySet<PhotoAction> = new Set<PhotoAction>([
  "album",
  "labels",
  "faces",
  "edit",
  "makeGif",
  "makeCollage",
  "compress",
  "share",
  "downloadZip",
]);

/** Whether a hidden photo is offered this action; one that is not is left out, never greyed. */
export const offeredWhenHidden = (action: PhotoAction): boolean => !LEAVES_HIDDEN.has(action);

/** Whether `action` is offered at all: always for a photo that is not hidden, by the rule above for one that is. */
export const offeredFor = (hidden: boolean, action: PhotoAction): boolean => !hidden || offeredWhenHidden(action);

type MenuRows<T> = Partial<Record<PhotoMenuKey, T | false | null | undefined>>;

/** A photo menu's rows, with what a hidden photo is not offered taken out when `hidden`. */
export function photoRowsFor<T>(hidden: boolean, rows: MenuRows<T>): MenuRows<T> {
  if (!hidden) return rows;
  return Object.fromEntries(Object.entries(rows).filter(([key]) => offeredWhenHidden(key as PhotoMenuKey))) as MenuRows<T>;
}
