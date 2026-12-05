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

// The window's copy of the sidecar's type table (sidecar/proton/fileTypes.ts), held to it row for
// row by its test: what the pickers offer and what the viewer treats as a video or a RAW.

/** Extension (lowercase, no dot) and the media type the upload sends for it. */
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

/** The camera RAW stills. */
export const RAW_EXTENSIONS: ReadonlySet<string> = new Set([
  "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "sr2", "srf", "raf", "orf", "rw2", "raw", "pef", "ptx",
  "srw", "erf", "dcr", "k25", "kdc", "mrw", "x3f", "iiq", "3fr", "fff", "mef", "rwl",
]);

/** Every extension the upload takes, without its dot, as a file dialog's filter wants them. */
export const UPLOAD_EXTENSIONS: readonly string[] = FILE_TYPES.map(([ext]) => ext);

const BY_EXTENSION = new Map(FILE_TYPES.map(([ext, mime]) => [ext, mime]));

/** The media type for an extension (lowercase, with or without its dot), or null for one not taken. */
export function mediaTypeForExtension(ext: string): string | null {
  return BY_EXTENSION.get(ext.replace(/^\./, "").toLowerCase()) ?? null;
}

export const isVideoExtension = (ext: string): boolean => mediaTypeForExtension(ext)?.startsWith("video/") ?? false;
export const isRawExtension = (ext: string): boolean => RAW_EXTENSIONS.has(ext.replace(/^\./, "").toLowerCase());

/** The media types of the RAW stills. */
export const RAW_MEDIA_TYPES: ReadonlySet<string> = new Set(
  FILE_TYPES.filter(([ext]) => RAW_EXTENSIONS.has(ext)).map(([, mime]) => mime),
);
