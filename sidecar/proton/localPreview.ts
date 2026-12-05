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

// The pictures shown for a photo Drive keeps no preview of, made from the picture the scan drew of its original.

import sharp from "sharp";

import { hostNotice } from "./hostCall.ts";
import { localPreviewGet, localPreviewHas, localPreviewPut } from "./store.ts";
import { thumbnailPair } from "./upload.ts";

/** The current revision of each photo asked for, by uid; a photo not answered is not known. */
export type Revisions = (uids: string[]) => Promise<Map<string, string>>;

/** Keeps the grid thumbnail and large preview an upload would make of `picture`, under `revision`; never throws. */
export async function keepLocalPreview(uid: string, revision: string, picture: Buffer): Promise<void> {
  try {
    for (const { type, thumbnail } of await thumbnailPair(sharp(picture, { failOn: "none" }).rotate())) {
      localPreviewPut(uid, type, revision, Buffer.from(thumbnail));
    }
  } catch {
    return; // the photo shows no picture, as before
  }
  // The window asks for this photo's tile and circles again: an empty one on screen fills in.
  if (localPreviewHas(uid, 1)) hostNotice("previewsKept", { uids: [uid] });
}

/** The kept previews of `uids` at `type` still of the current revision; with none to read (offline), the ones kept. */
export async function localPreviews(uids: string[], type: number, revisions: Revisions | null): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const kept = uids.filter((uid) => localPreviewHas(uid, type));
  if (kept.length === 0) return out;
  let now: Map<string, string> | null = null;
  try {
    now = revisions ? await revisions(kept) : null;
  } catch {
    now = null;
  }
  for (const uid of kept) {
    const bytes = localPreviewGet(uid, type, now?.get(uid) ?? null);
    if (bytes) out.set(uid, bytes);
  }
  return out;
}
