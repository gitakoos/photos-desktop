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

// A photo's place written into its own file or taken out of it, never touching the picture.

import { Buffer } from "node:buffer";

import { embedGps, gpsTiff, headerSegments, type GpsPlace } from "./embedGps.ts";
import { placeTiffDrop, stripPlace, withPngExif } from "./metaEdit.ts";
import { editTiff } from "./metaTiff.ts";

/** The file with its place changed; `how` says whether the new place is in it or only the old one is out. */
export type PlacedFile = { bytes: Buffer; how: "gps-set" | "gps-out" };

type Box = { type: string; at: number; start: number; end: number };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ISO_FIRST_BOXES = new Set(["ftyp", "moov", "wide", "free", "mdat", "skip"]);
/** The tags in a movie's `udta` that hold where it was filmed. */
const MOVIE_PLACE_ATOMS = new Set(["©xyz", "loci"]);
/** The boxes of a movie that can hold tags, walked down; the sample tables are never entered. */
const MOVIE_CONTAINERS = new Set(["moov", "trak", "udta"]);
/** XMP names of a place in any namespace, left behind only where the file's XMP could not be edited. */
const XMP_PLACE = [":GPSLatitude", ":GPSLongitude", ":GpsLatitude", ":GpsLongitude", ":GpsLongtitude", "Iptc4xmpExt:LocationShown", "Iptc4xmpExt:LocationCreated"];
/** Track formats that record where the camera was, frame by frame: GoPro, Google's camera motion, DJI. */
const TELEMETRY_FORMATS = new Set(["gpmd", "camm", "djmd", "dbgi"]);
/** Timed metadata formats, which carry a place when their keys or schema name one. */
const TIMED_META_FORMATS = new Set(["mebx", "mett", "metx", "urim"]);
/** Subtitle formats, in which drones write their position as text beside each frame. */
const SUBTITLE_FORMATS = new Set(["tx3g", "text", "wvtt", "stpp", "c608"]);
const MPF_ENTRIES = 0xb002;

const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
const isPng = (b: Buffer) => b.length > 8 && b.subarray(0, 8).equals(PNG_SIGNATURE);
const isGif = (b: Buffer) => ["GIF87a", "GIF89a"].includes(b.toString("latin1", 0, 6));
const isIsoMedia = (b: Buffer) => b.length >= 8 && ISO_FIRST_BOXES.has(b.toString("latin1", 4, 8));
const isExifSegment = (buf: Buffer, s: { marker: number; start: number }) => s.marker === 0xe1 && buf.toString("latin1", s.start + 4, s.start + 10) === "Exif\0\0";

/** `input` with its place set to `place` (null takes it out), or null when a place would stay in it. */
export function placeInFile(input: Buffer, place: GpsPlace | null): PlacedFile | null {
  const placed = placeByType(input, place);
  if (!placed || XMP_PLACE.some((name) => placed.bytes.includes(name, 0, "latin1"))) return null;
  return placed;
}

function placeByType(input: Buffer, place: GpsPlace | null): PlacedFile | null {
  const removing = place === null;
  if (isJpeg(input)) {
    const bytes = jpegWithPlace(input, place);
    return bytes && { bytes, how: removing ? "gps-out" : "gps-set" };
  }
  if (isPng(input)) {
    const stripped = stripPlace(input, removing);
    if (!stripped) return null;
    if (!place) return { bytes: stripped, how: "gps-out" };
    const bytes = withPngExif(stripped, (held) => gpsTiff(held, place));
    return bytes && { bytes, how: "gps-set" };
  }
  if (isGif(input)) return { bytes: input, how: "gps-out" };
  if (isIsoMedia(input)) {
    const bytes = isoWithoutPlace(input, removing);
    return bytes && { bytes, how: "gps-out" };
  }
  return null;
}

// ---- JPEG ----

type MpfImage = { offsetAt: number; at: number; size: number };

/** The images a JPEG's MPF index lists after the first, with where their offsets are kept; null when unreadable. */
function mpfImages(buf: Buffer): MpfImage[] | null {
  const segments = headerSegments(buf);
  if (!segments) return null;
  const mpf = segments.find((s) => s.marker === 0xe2 && buf.toString("latin1", s.start + 4, s.start + 8) === "MPF\0");
  if (!mpf) return [];
  const base = mpf.start + 8;
  const order = buf.toString("latin1", base, base + 2);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const r16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const r32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const ifd = base + r32(base + 4);
  const count = r16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (r16(entry) !== MPF_ENTRIES) continue;
    const images: MpfImage[] = [];
    const listAt = base + r32(entry + 8);
    for (let n = 0; n < r32(entry + 4) / 16; n++) {
      const at = listAt + n * 16;
      const offset = r32(at + 8);
      if (offset > 0) images.push({ offsetAt: at + 8, at: base + offset, size: r32(at + 4) });
    }
    return images;
  }
  return [];
}

/** Rewrites the MPF offsets of `buf` so the listed images are found at `at` once more. */
function setMpfOffsets(buf: Buffer, images: { at: number }[]): boolean {
  const listed = mpfImages(buf);
  const mpf = headerSegments(buf)?.find((s) => s.marker === 0xe2 && buf.toString("latin1", s.start + 4, s.start + 8) === "MPF\0");
  if (!listed || !mpf || listed.length !== images.length) return false;
  const base = mpf.start + 8;
  const le = buf.toString("latin1", base, base + 2) === "II";
  listed.forEach((image, i) => (le ? buf.writeUInt32LE(images[i]!.at - base, image.offsetAt) : buf.writeUInt32BE(images[i]!.at - base, image.offsetAt)));
  return true;
}

/** A JPEG with its place set, the images its MPF index lists after it kept the same size with their GPS blanked. */
function jpegWithPlace(input: Buffer, place: GpsPlace | null): Buffer | null {
  const images = mpfImages(input);
  if (!images) return null;
  const tailAt = Math.min(input.length, ...images.map((i) => i.at));
  const main = stripPlace(input.subarray(0, tailAt), place === null);
  const edited = main && embedGps(main, place);
  if (!edited) return null;
  if (images.length === 0) return blankAppendedMovies(edited) ? edited : null;
  const tail = Buffer.from(input.subarray(tailAt));
  for (const image of images) {
    if (image.at + image.size > input.length || !blankJpegGps(tail.subarray(image.at - tailAt, image.at - tailAt + image.size), place === null)) return null;
  }
  const out = Buffer.concat([edited, tail]);
  return setMpfOffsets(out, images.map((i) => ({ at: i.at - tailAt + edited.length }))) && blankAppendedMovies(out) ? out : null;
}

/** Blanks, in place, the place tags of a movie appended to a picture (a motion photo); false when it records a place it cannot blank. */
function blankAppendedMovies(buf: Buffer): boolean {
  for (let at = buf.indexOf("ftyp", 6, "latin1"); at >= 0; at = buf.indexOf("ftyp", at + 4, "latin1")) {
    const size = buf.readUInt32BE(at - 4);
    const brand = buf.toString("latin1", at + 4, at + 8);
    if (size < 16 || size > 4096 || ![...brand].every((c) => c >= " " && c <= "~")) continue;
    for (const b of boxesIn(buf, at - 4, buf.length, true) ?? []) {
      if (b.type === "moov" && (recordsPlaceInTracks(buf, b) || !blankMovie(buf, b))) return false;
    }
  }
  return true;
}

/** Blanks the GPS directory in the EXIF of the JPEG in `image`, in place; false when it cannot be read. */
function blankJpegGps(image: Buffer, makerNote: boolean): boolean {
  const segments = headerSegments(image);
  if (!segments) return false;
  for (const s of segments.filter((x) => isExifSegment(image, x))) {
    if (!blankTiffGps(image.subarray(s.start + 10, s.end), makerNote)) return false;
  }
  return true;
}

/** Blanks the GPS directory of the TIFF block in `block`, in place and the same size. */
function blankTiffGps(block: Buffer, makerNote: boolean): boolean {
  const held = Buffer.from(block);
  const edited = editTiff(held, {}, placeTiffDrop(makerNote));
  if (!edited || edited.length > held.length) return false;
  if (edited !== held) {
    block.fill(0);
    edited.copy(block);
  }
  return true;
}

// ---- ISO media ----

/** The boxes laid one after another in `buf` between `from` and `to`; null when one runs past `to`, unless `lenient` stops there. */
function boxesIn(buf: Buffer, from: number, to: number, lenient = false): Box[] | null {
  const out: Box[] = [];
  let pos = from;
  while (pos + 8 <= to) {
    let size = buf.readUInt32BE(pos);
    let header = 8;
    if (size === 1) {
      if (pos + 16 > to) return lenient ? out : null;
      size = Number(buf.readBigUInt64BE(pos + 8));
      header = 16;
    } else if (size === 0) {
      size = to - pos;
    }
    if (size < header || pos + size > to) return lenient ? out : null;
    out.push({ type: buf.toString("latin1", pos + 4, pos + 8), at: pos, start: pos + header, end: pos + size });
    pos += size;
  }
  return out;
}

/** The first child of `parent` of type `type`. */
function childOf(buf: Buffer, parent: Box | undefined, type: string, skip = 0): Box | undefined {
  return parent ? boxesIn(buf, parent.start + skip, parent.end)?.find((b) => b.type === type) : undefined;
}

/** Where a meta box's children start: it is a full box in MP4 and HEIF, a plain one in QuickTime. */
function metaChildren(buf: Buffer, meta: Box): number {
  return buf.toString("latin1", meta.start + 4, meta.start + 8) === "hdlr" ? meta.start : meta.start + 4;
}

/** A same-size copy of an ISO media file with its movie place tags and HEIF EXIF GPS blanked; null when unreadable. */
function isoWithoutPlace(input: Buffer, makerNote: boolean): Buffer | null {
  const out = Buffer.from(input);
  try {
    const top = boxesIn(out, 0, out.length);
    if (!top) return null;
    for (const b of top) {
      if (b.type === "moov" && (recordsPlaceInTracks(out, b) || !blankMovie(out, b))) return null;
      if (b.type === "meta" && !(blankMeta(out, b) && blankHeifExif(out, b, makerNote))) return null;
    }
  } catch {
    return null;
  }
  return out;
}

/** Whether a track of the movie records a place frame by frame, which cannot be taken out without re-encoding. */
function recordsPlaceInTracks(out: Buffer, moov: Box): boolean {
  for (const trak of (boxesIn(out, moov.start, moov.end) ?? []).filter((b) => b.type === "trak")) {
    const stsd = childOf(out, childOf(out, childOf(out, childOf(out, trak, "mdia"), "minf"), "stbl"), "stsd");
    if (!stsd) continue;
    const formats = boxesIn(out, stsd.start + 8, stsd.end);
    if (!formats) return true;
    for (const f of formats) {
      if (TELEMETRY_FORMATS.has(f.type)) return true;
      if (TIMED_META_FORMATS.has(f.type) && /gps|location/i.test(out.toString("latin1", f.start, f.end))) return true;
      if (SUBTITLE_FORMATS.has(f.type) && (out.includes("latitude", 0, "latin1") || out.includes("GPS(", 0, "latin1"))) return true;
    }
  }
  return false;
}

/** Blanks the place tags under a movie container: its `udta` place atoms turn into `free`. */
function blankMovie(out: Buffer, container: Box): boolean {
  const children = boxesIn(out, container.start, container.end);
  if (!children) return false;
  for (const b of children) {
    if (MOVIE_CONTAINERS.has(b.type) && !blankMovie(out, b)) return false;
    if (b.type === "meta" && !blankMeta(out, b)) return false;
    if (container.type === "udta" && MOVIE_PLACE_ATOMS.has(b.type)) {
      out.write("free", b.at + 4, "latin1");
      out.fill(0, b.start, b.end);
    }
  }
  return true;
}

/** Blanks the values of a meta box's location keys (`mdta`) and of its `©xyz` items (`mdir`). */
function blankMeta(out: Buffer, meta: Box): boolean {
  const children = boxesIn(out, metaChildren(out, meta), meta.end);
  if (!children) return false;
  const keys: string[] = [];
  for (const k of children.filter((b) => b.type === "keys")) {
    const entries = boxesIn(out, k.start + 8, k.end);
    if (!entries) return false;
    for (const e of entries) keys.push(out.toString("utf8", e.start, e.end));
  }
  for (const list of children.filter((b) => b.type === "ilst")) {
    const items = boxesIn(out, list.start, list.end);
    if (!items) return false;
    for (const item of items) {
      const key = item.type === "©xyz" ? item.type : keys[out.readUInt32BE(item.at + 4) - 1];
      if (!key || !/location|©xyz/i.test(key)) continue;
      const values = boxesIn(out, item.start, item.end);
      if (!values) return false;
      for (const d of values) {
        if (d.type !== "data" || d.end - d.start < 8) continue;
        // The type indicator 1 is UTF-8 text, blanked to spaces; any other value is zeroed.
        const text = (out.readUInt32BE(d.start) & 0xffffff) === 1;
        out.fill(text ? 0x20 : 0, d.start + 8, d.end);
      }
    }
  }
  return true;
}

/** Blanks the GPS directory inside each EXIF item of a HEIF meta box, in place; false when one cannot be read. */
function blankHeifExif(out: Buffer, meta: Box, makerNote: boolean): boolean {
  const children = boxesIn(out, meta.start + 4, meta.end);
  if (!children) return false;
  const iinf = children.find((b) => b.type === "iinf");
  if (!iinf) return true;
  const ids = exifItemIds(out, iinf);
  if (!ids) return false;
  if (ids.length === 0) return true;
  const iloc = children.find((b) => b.type === "iloc");
  if (!iloc) return false;
  const idat = children.find((b) => b.type === "idat");
  for (const id of ids) {
    const extent = itemExtent(out, iloc, idat, id);
    if (!extent) return false;
    const [at, length] = extent;
    if (length < 4 || at + length > out.length) return false;
    const tiffAt = at + 4 + out.readUInt32BE(at);
    if (tiffAt + 8 > at + length || !blankTiffGps(out.subarray(tiffAt, at + length), makerNote)) return false;
  }
  return true;
}

/** The ids of the items an `iinf` box names as EXIF; null when it cannot be read. */
function exifItemIds(out: Buffer, iinf: Box): number[] | null {
  const from = iinf.start + (out[iinf.start] === 0 ? 6 : 8);
  const entries = boxesIn(out, from, iinf.end);
  if (!entries) return null;
  const ids: number[] = [];
  for (const e of entries) {
    if (e.type !== "infe") continue;
    const version = out[e.start]!;
    if (version < 2) continue;
    const id = version === 2 ? out.readUInt16BE(e.start + 4) : out.readUInt32BE(e.start + 4);
    const typeAt = e.start + (version === 2 ? 8 : 10);
    if (out.toString("latin1", typeAt, typeAt + 4) === "Exif") ids.push(id);
  }
  return ids;
}

/** Where item `id` lies by `iloc`, as offset and length; null for one in pieces, inside another item, or not listed. */
function itemExtent(out: Buffer, iloc: Box, idat: Box | undefined, id: number): [number, number] | null {
  const version = out[iloc.start]!;
  let p = iloc.start + 4;
  const sizes = out.readUInt16BE(p);
  p += 2;
  const offsetSize = sizes >> 12;
  const lengthSize = (sizes >> 8) & 15;
  const baseSize = (sizes >> 4) & 15;
  const indexSize = version === 1 || version === 2 ? sizes & 15 : 0;
  const next = (size: number) => {
    const value = size === 8 ? Number(out.readBigUInt64BE(p)) : size === 4 ? out.readUInt32BE(p) : 0;
    p += size;
    return value;
  };
  const count = version < 2 ? out.readUInt16BE(p) : out.readUInt32BE(p);
  p += version < 2 ? 2 : 4;
  for (let i = 0; i < count; i++) {
    const itemId = version < 2 ? out.readUInt16BE(p) : out.readUInt32BE(p);
    p += version < 2 ? 2 : 4;
    let method = 0;
    if (version === 1 || version === 2) {
      method = out.readUInt16BE(p) & 15;
      p += 2;
    }
    p += 2;
    const base = next(baseSize);
    const extentCount = out.readUInt16BE(p);
    p += 2;
    const extents: [number, number][] = [];
    for (let e = 0; e < extentCount; e++) {
      p += indexSize;
      const offset = next(offsetSize);
      extents.push([offset, next(lengthSize)]);
    }
    if (itemId !== id) continue;
    if (extents.length !== 1 || method > 1 || (method === 1 && !idat)) return null;
    const [offset, length] = extents[0]!;
    const at = (method === 1 ? idat!.start : 0) + base + offset;
    const end = method === 1 ? idat!.end : out.length;
    return [at, length > 0 ? length : end - at];
  }
  return null;
}
