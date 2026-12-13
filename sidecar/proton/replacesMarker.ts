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

// Revision xattr `"PhotosForProton": { "Replaces": "<link id>" }`; acted on only while the replaced photo is trashed and this one is not.
/* eslint-disable @typescript-eslint/no-explicit-any */

export const MARKER_KEY = "PhotosForProton";
export const REPLACES_KEY = "Replaces";

/** A node uid's link id, the part after `~`; the uid itself when it has none. */
export function linkOf(uid: string): string {
  return uid.slice(uid.indexOf("~") + 1);
}

/** A copy of claimed metadata without the mark, for metadata carried over to another photo. */
export function withoutReplacesMarker(claimed: any): Record<string, unknown> {
  const base: Record<string, unknown> = claimed && typeof claimed === "object" ? { ...claimed } : {};
  delete base[MARKER_KEY];
  return base;
}

/** Claimed metadata for a photo that takes the place of `replacedUid`, whatever mark it had before. */
export function withReplacesMarker(claimed: any, replacedUid: string): Record<string, unknown> {
  const base = withoutReplacesMarker(claimed);
  const link = linkOf(replacedUid);
  return link ? { ...base, [MARKER_KEY]: { [REPLACES_KEY]: link } } : base;
}

/** The link id of the photo a node's claimed metadata says it replaced, or null. */
export function replacedLinkOf(claimed: any): string | null {
  const mark = claimed && typeof claimed === "object" ? claimed[MARKER_KEY] : null;
  const link = mark && typeof mark === "object" ? mark[REPLACES_KEY] : null;
  return typeof link === "string" && link.length > 0 ? link : null;
}
