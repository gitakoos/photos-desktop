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

// A Pages, Numbers or Keynote file shown by the picture of its first page that the file keeps.
// The documents themselves are in a private format, so only that picture is read.

import { pictureType } from "./odt";
import { ZIP_LIMITS, openZip, type SafeZip } from "./zip";

export const IWORK_PREVIEW_MAX = 16 * 1024 * 1024;

const PREVIEW_PATHS = ["preview.jpg", "QuickLook/Preview.jpg", "QuickLook/Thumbnail.jpg", "preview-web.jpg", "QuickLook/Thumbnail.png"];

/** The one folder every entry sits in, as a path prefix; empty when the entries are not all under one. */
export function singleRoot(names: string[]): string {
  const first = names[0]?.split("/")[0];
  if (!first || !names.every((name) => name.startsWith(`${first}/`))) return "";
  return `${first}/`;
}

/** The largest picture of the document kept inside the file, or null when it has none. */
export async function iworkPreview(zipBytes: Uint8Array): Promise<Blob | null> {
  let zip: SafeZip;
  try {
    zip = await openZip(zipBytes, { ...ZIP_LIMITS, total: PREVIEW_PATHS.length * IWORK_PREVIEW_MAX });
  } catch {
    return null;
  }
  let best: { bytes: Uint8Array; type: string } | null = null;
  const root = singleRoot(zip.names());
  for (const path of PREVIEW_PATHS.map((name) => root + name)) {
    if (!zip.has(path)) continue;
    let bytes: Uint8Array;
    try {
      bytes = await zip.bytes(path, IWORK_PREVIEW_MAX);
    } catch {
      continue;
    }
    const type = pictureType(bytes);
    if ((type === "image/jpeg" || type === "image/png") && (!best || bytes.length > best.bytes.length)) best = { bytes, type };
  }
  return best ? new Blob([best.bytes as Uint8Array<ArrayBuffer>], { type: best.type }) : null;
}
