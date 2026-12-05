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

// The photo and video types this app takes in, one row per extension, with the media type sent to
// Drive for it: the SDK's own string wherever the SDK names one, so a RAW is tagged RAW by the server
// and every client reads the same type. The Android app keeps the same table, and the host
// (file_types.rs) and the window (lib/fileTypes.ts) keep copies that their tests hold to this one.

import { closeSync, openSync, readSync } from "node:fs";
import { headMatches, needsHead } from "./mediaHead.ts";

export { headMatches, isMpegTsHead, isPanasonicRawHead, needsHead, SNIFFED_EXTENSIONS } from "./mediaHead.ts";

/** Extension (lowercase, no dot) and media type, in the format the copies are checked against. */
export const FILE_TYPES: readonly (readonly [string, string])[] = [
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["jpe", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["avif", "image/avif"],
  ["heic", "image/heic"],
  ["heif", "image/heif"],
  ["hif", "image/heif"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["bmp", "image/bmp"],
  ["jxl", "image/jxl"],
  ["dng", "image/x-adobe-dng"],
  ["cr2", "image/x-canon-cr2"],
  ["cr3", "image/x-canon-cr3"],
  ["crw", "image/x-canon-crw"],
  ["nef", "image/x-nikon-nef"],
  ["nrw", "image/x-nikon-nrw"],
  ["arw", "image/x-sony-arw"],
  ["sr2", "image/x-sony-sr2"],
  ["srf", "image/x-sony-srf"],
  ["raf", "image/x-fuji-raf"],
  ["orf", "image/x-olympus-orf"],
  ["rw2", "image/x-panasonic-rw2"],
  ["raw", "image/x-panasonic-raw"],
  ["pef", "image/x-pentax-pef"],
  ["ptx", "image/x-pentax-ptx"],
  ["srw", "image/x-samsung-srw"],
  ["erf", "image/x-epson-erf"],
  ["dcr", "image/x-kodak-dcr"],
  ["k25", "image/x-kodak-k25"],
  ["kdc", "image/x-kodak-kdc"],
  ["mrw", "image/x-minolta-mrw"],
  ["x3f", "image/x-sigma-x3f"],
  ["iiq", "image/x-phaseone-iiq"],
  ["3fr", "image/x-hasselblad-3fr"],
  ["fff", "image/x-hasselblad-fff"],
  ["mef", "image/x-mamiya-mef"],
  ["rwl", "image/x-leica-rwl"],
  ["mp4", "video/mp4"],
  ["m4v", "video/x-m4v"],
  ["mov", "video/quicktime"],
  ["qt", "video/quicktime"],
  ["webm", "video/webm"],
  ["mkv", "video/x-matroska"],
  ["3gp", "video/3gpp"],
  ["3gpp", "video/3gpp"],
  ["3g2", "video/3gpp2"],
  ["avi", "video/x-msvideo"],
  ["wmv", "video/x-ms-wmv"],
  ["asf", "video/x-ms-asf"],
  ["mpg", "video/mpeg"],
  ["mpeg", "video/mpeg"],
  ["mpe", "video/mpeg"],
  ["flv", "video/x-flv"],
  ["ogv", "video/ogg"],
  ["ts", "video/mp2t"],
  ["mts", "video/mp2t"],
  ["m2ts", "video/mp2t"],
];

/** The camera RAW stills: tagged RAW, and pictured from the JPEG preview each one embeds. */
export const RAW_EXTENSIONS: ReadonlySet<string> = new Set([
  "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "sr2", "srf", "raf", "orf", "rw2", "raw", "pef", "ptx",
  "srw", "erf", "dcr", "k25", "kdc", "mrw", "x3f", "iiq", "3fr", "fff", "mef", "rwl",
]);

/** The stills sharp decodes itself; every other photo here is pictured by the host. */
export const SHARP_DECODES: ReadonlySet<string> = new Set(["jpg", "jpeg", "jpe", "png", "webp", "gif", "avif", "tif", "tiff"]);

const BY_EXTENSION = new Map(FILE_TYPES.map(([ext, mime]) => [ext, mime]));

/** The extension of a file name or path, lowercase and without its dot; "" when it has none. */
export function extensionOf(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** The media type sent to Drive for a file of this name, or null for a type this app does not take. */
export function fileMediaType(name: string): string | null {
  return BY_EXTENSION.get(extensionOf(name)) ?? null;
}

/** Google Takeout's motion photo track (`.MP`, an MPEG-4 video beside its still): an import brings it in as a video. */
const IMPORT_ONLY = new Map([["mp", "video/mp4"]]);

/** The media type an import sends for a file of this name: the table's, or an import-only type's; null for neither. */
export function importMediaType(name: string): string | null {
  return fileMediaType(name) ?? IMPORT_ONLY.get(extensionOf(name)) ?? null;
}

export const isRawName = (name: string): boolean => RAW_EXTENSIONS.has(extensionOf(name));
export const isVideoName = (name: string): boolean => fileMediaType(name)?.startsWith("video/") ?? false;

/** The bytes a content check reads: two 192-byte packets, the most any check needs. */
export const HEAD_BYTES = 392;

/** The first `HEAD_BYTES` of a file, or null when it cannot be read. */
function readHead(path: string): Uint8Array | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, head, 0, HEAD_BYTES, 0);
    return head.subarray(0, n);
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Whether the file at `path` is a photo or video this app takes: by its extension, and for an
 * extension source code shares, by its first bytes as well.
 */
export function isMediaFile(path: string, head: (path: string) => Uint8Array | null = readHead): boolean {
  if (!fileMediaType(path)) return false;
  if (!needsHead(path)) return true;
  const bytes = head(path);
  return !!bytes && headMatches(path, bytes);
}

/** Whether an import takes the file at `path`: a photo or video of the table, or an import-only type. */
export function isImportMediaFile(path: string, head: (path: string) => Uint8Array | null = readHead): boolean {
  return isMediaFile(path, head) || (fileMediaType(path) === null && importMediaType(path) !== null);
}
