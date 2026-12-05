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

import sharp from "sharp";

import { editTiff } from "./metaTiff.ts";

const EXIF_ID = Buffer.from("Exif\0\0", "latin1");
const ORIENTATION = 0x0112;
const IMAGE_WIDTH = 0x0100;
const IMAGE_HEIGHT = 0x0101;
const PIXEL_X = 0xa002;
const PIXEL_Y = 0xa003;
const APP1_MAX = 0xffff - 2;

/**
 * What of an original's EXIF an edit of it keeps: everything (date, place, camera) but the
 * orientation, which the edit has already applied, the sizes it no longer has, and the old
 * thumbnail. Null when the original carries none, or none that can be read.
 */
export function carriedExif(raw: Buffer | null | undefined): Buffer | null {
  if (!raw || raw.length < 8) return null;
  const tiff = raw.subarray(0, 6).equals(EXIF_ID) ? raw.subarray(6) : raw;
  return editTiff(tiff, {}, { main: [ORIENTATION, IMAGE_WIDTH, IMAGE_HEIGHT], exif: [PIXEL_X, PIXEL_Y], thumbnail: true });
}

/** The EXIF of a picture file as sharp reads it, carried as `carriedExif` keeps it. */
export async function exifOf(picture: Buffer): Promise<Buffer | null> {
  const meta = await sharp(picture, { failOn: "none" })
    .metadata()
    .catch(() => null);
  return carriedExif(meta?.exif);
}

/** A JPEG with `tiff` as its EXIF, in place of any it had; the JPEG as it was when it cannot hold it. */
export function jpegWithExif(jpeg: Buffer, tiff: Buffer | null): Buffer {
  if (!tiff || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const body = Buffer.concat([EXIF_ID, tiff]);
  if (body.length > APP1_MAX) return jpeg;
  const kept: Buffer[] = [];
  let at = 2;
  // The header segments up to the first that is not one: an EXIF block among them is left out.
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff && jpeg[at + 1] >= 0xe0 && jpeg[at + 1] <= 0xef) {
    const length = jpeg.readUInt16BE(at + 2);
    const end = at + 2 + length;
    if (end > jpeg.length) return jpeg;
    const isExif = jpeg[at + 1] === 0xe1 && jpeg.subarray(at + 4, at + 10).equals(EXIF_ID);
    if (!isExif) kept.push(jpeg.subarray(at, end));
    at = end;
  }
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = 0xe1;
  head.writeUInt16BE(body.length + 2, 2);
  const segments = [...kept];
  // After a JFIF header, which readers expect first; ahead of everything else.
  segments.splice(kept[0]?.[1] === 0xe0 ? 1 : 0, 0, Buffer.concat([head, body]));
  return Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(at)]);
}

/** The edited picture in `format`, carrying the original's EXIF as `carriedExif` keeps it. */
export async function encodeWithExif(jpeg: Buffer, format: "jpeg" | "png" | "webp" | "tiff", tiff: Buffer | null): Promise<Buffer> {
  const withExif = jpegWithExif(jpeg, tiff);
  if (format === "jpeg") return withExif;
  const out = sharp(withExif);
  return (tiff ? out.keepExif() : out).toFormat(format).toBuffer();
}
