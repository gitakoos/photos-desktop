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

// A HEIC, HEIF, JPEG XL or BMP still the webview or sharp cannot draw, turned into an upright JPEG at
// its own size by the app's ffmpeg: the HEVC decoded, the tiles put together, the container's turn applied.

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FrameTool, removeQuietly } from "./scanFrames.ts";

const HEIF_MEDIA = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);
const HEIF_EXT = new Set(["heic", "heif", "hif"]);
const OTHER_STILL_MEDIA = new Map([
  ["image/jxl", "jxl"],
  ["image/bmp", "bmp"],
  ["image/x-ms-bmp", "bmp"],
]);
const OTHER_STILL_EXT = new Set(["jxl", "bmp"]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function mediaTypeOnly(mediaType: string | null | undefined): string {
  return (mediaType ?? "").toLowerCase().split(";")[0].trim();
}

/** Whether a photo is a HEIC or HEIF still, by its media type or else its name. */
export function isHeif(mediaType: string | null | undefined, name = ""): boolean {
  return HEIF_MEDIA.has(mediaTypeOnly(mediaType)) || HEIF_EXT.has(extensionOf(name));
}

/**
 * The extension a still the app's ffmpeg draws is staged under (a HEIC or HEIF, a JPEG XL, a BMP),
 * by its media type or else its name; null for any other photo.
 */
export function ffmpegStillExtension(mediaType: string | null | undefined, name = ""): string | null {
  const ext = extensionOf(name);
  if (isHeif(mediaType, name)) return HEIF_EXT.has(ext) ? ext : "heic";
  const mt = mediaTypeOnly(mediaType);
  if (OTHER_STILL_EXT.has(ext)) return ext;
  return OTHER_STILL_MEDIA.get(mt) ?? null;
}

/**
 * The still in `source` (its bytes, or the file holding them) as an upright JPEG at its own size.
 * Throws `UNSUPPORTED` when ffmpeg is missing or cannot draw it. Bytes are written to a file of their
 * own in `dir`, named with `ext`, while ffmpeg reads them, deleted whatever the answer.
 */
export async function heifJpeg(
  source: Buffer | string,
  tool: FrameTool = FrameTool.fromEnv(),
  dir = join(tmpdir(), "pfp-heif"),
  ext = "heic",
): Promise<Buffer> {
  let file = typeof source === "string" ? source : null;
  let staged: string | null = null;
  try {
    if (file === null) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      staged = join(dir, `${randomUUID()}.${ext}`);
      writeFileSync(staged, source as Buffer);
      file = staged;
    }
    const jpeg = await tool.still(file);
    if (!jpeg) throw new Error("UNSUPPORTED");
    return jpeg;
  } finally {
    if (staged) removeQuietly(staged);
  }
}
