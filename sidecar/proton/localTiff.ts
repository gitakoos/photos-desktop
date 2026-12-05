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

import { open, rm } from "node:fs/promises";
import { basename, extname, isAbsolute, relative } from "node:path";

import sharp from "sharp";

import { hasDngSignature, TRANSCODED_QUALITY, VIEW_DIR } from "./download.ts";

/** The names the host gives a decoded local picture in the view folder. */
const VIEW_NAME = /^local-[0-9a-f]{32}\.jpg$/;

async function isDngFile(path: string): Promise<boolean> {
  const handle = await open(path, "r");
  try {
    return await hasDngSignature(async (offset, length) => {
      const out = Buffer.alloc(length);
      const { bytesRead } = await handle.read(out, 0, length, offset);
      return out.subarray(0, bytesRead);
    });
  } finally {
    await handle.close();
  }
}

/** A local TIFF's first page as an upright sRGB JPEG at `dest`, at most `maxEdge` long; a DNG behind the name is refused. */
export async function localTiffJpeg(
  path: string,
  dest: string,
  maxEdge: number | null,
  viewDir: string = VIEW_DIR,
): Promise<{ width: number; height: number }> {
  if (!isAbsolute(path) || !/^\.tiff?$/i.test(extname(path))) throw new Error("not a TIFF on this computer");
  if (relative(viewDir, dest) !== basename(dest) || !VIEW_NAME.test(basename(dest))) throw new Error("not a view file");
  if (maxEdge !== null && !(Number.isInteger(maxEdge) && maxEdge > 0)) throw new Error("not an edge");
  if (await isDngFile(path)) throw new Error("a DNG behind a TIFF name");
  try {
    // Past sharp's pixel limit only when the host scales the picture down to its own ceiling.
    let image = sharp(path, { failOn: "none", ...(maxEdge === null ? {} : { limitInputPixels: false }) }).rotate();
    if (maxEdge !== null) image = image.resize(maxEdge, maxEdge, { fit: "inside", withoutEnlargement: true });
    // Optimised coding holds every coefficient of the picture at once: over 1 GB more at the ceiling.
    const info = await image.jpeg({ quality: TRANSCODED_QUALITY, optimiseCoding: false }).toFile(dest);
    return { width: info.width, height: info.height };
  } catch (e) {
    await rm(dest, { force: true });
    throw e;
  }
}
