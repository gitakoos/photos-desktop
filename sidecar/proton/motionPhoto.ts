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

// The short clip inside a motion photo.
//
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

// A motion photo is one still with a short MP4 clip stored in the same file. Whether a file holds
// one, and where, is decided from the file's head and tail only:
//
// - A JPEG's XMP (in its first XMP_SCAN_BYTES) gives the clip's length, counted back from the end of
//   the file: the Motion Photo container item whose semantic is MotionPhoto, or the older MicroVideo
//   offset.
// - A HEIC, HEIF or AVIF is a run of boxes; their headers alone lead to the top-level `mpvd` box that
//   holds the clip, and its XMP item is found through the `meta` box.
// - A Samsung SEF trailer at the end of the file (in a JPEG, or in the HEIF `sefd` box) indexes its
//   `MotionPhoto_Data` record: the clip itself, or the offset and size of the clip.
// - An MP4 whose closing `moov` box ends the file (or ends where a Samsung trailer starts) shows a
//   clip appended with no metadata at all.
//
// The rest of a JPEG is searched for the clip's first `ftyp` box only when one of these says a clip
// is there but its declared place holds none. The phone decides with the same rule.

/** Where the clip sits in the file, as the bytes `start` up to `end`. */
export type MotionClip = { start: number; end: number };

/** Random access to the bytes of one file, read a piece at a time. */
type ByteSource = { size: number; read(position: number, length: number): Buffer };

/** How much of a JPEG's head is searched for the XMP packet. */
const XMP_SCAN_BYTES = 512 * 1024;

/** How much of an XMP packet is read once its start is found. */
const XMP_PACKET_BYTES = 256 * 1024;

/** The largest HEIF `meta` box read whole to find the XMP item. */
const META_MAX_BYTES = 1024 * 1024;

/** How much of the file's end is searched for the closing `moov` box of an appended clip. */
export const TAIL_BYTES = 256 * 1024;

/** The largest piece of the file held in memory by a search. */
export const CHUNK_BYTES = 64 * 1024;

/** How many blocks of a Samsung trailer are stepped over from the end to reach its directory. */
const SEF_MAX_BLOCKS = 16;

/** The media types whose files can hold a clip. */
const MOTION_MEDIA = new Set([
  "image/jpeg",
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
  "image/avif",
]);

const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "avif", "avis"]);

const FTYP = Buffer.from("ftyp", "latin1");
const MOOV = Buffer.from("moov", "latin1");
const XMP_OPEN = Buffer.from("<x:xmpmeta", "latin1");
const XMP_CLOSE = "</x:xmpmeta>";
const SAMSUNG_CLIP_RECORD = "MotionPhoto_Data";

// Each property is read in its attribute form (`Item:Length="123"`) and its element form (`<Item:Length>123</Item:Length>`).
const CONTAINER_ITEM = /<Container:Item\b[^>]*?(?:\/>|>[\s\S]*?<\/Container:Item>)/g;
const SEMANTIC_MOTION = /Item:Semantic(?:\s*=\s*["']|>\s*)MotionPhoto(?:["']|\s*<)/;
const ITEM_LENGTH = /Item:Length(?:\s*=\s*["']|>\s*)(\d+)/;
const MICRO_VIDEO_OFFSET = /MicroVideoOffset(?:\s*=\s*["']|>\s*)(\d+)/;
const MOTION_FLAG = /(?:MotionPhoto|MicroVideo)(?:\s*=\s*["']?|>\s*)1\b/;

/** A source over bytes already in memory. */
function bufferSource(b: Buffer): ByteSource {
  return {
    size: b.length,
    read: (position, length) =>
      position < 0 || position >= b.length || length <= 0 ? Buffer.alloc(0) : b.subarray(position, Math.min(b.length, position + length)),
  };
}

/** A source over an open file. */
function fileSource(fd: number): ByteSource {
  const size = fstatSync(fd).size;
  return {
    size,
    read(position, length) {
      if (position < 0 || position >= size || length <= 0) return Buffer.alloc(0);
      const buffer = Buffer.alloc(Math.min(length, size - position));
      let got = 0;
      while (got < buffer.length) {
        const n = readSync(fd, buffer, got, buffer.length - got, position + got);
        if (n <= 0) break;
        got += n;
      }
      return got === buffer.length ? buffer : buffer.subarray(0, got);
    },
  };
}

// ── XMP ──────────────────────────────────────────────────────────────────────────────────────

/** The XMP packet in a JPEG's first XMP_SCAN_BYTES, or null. */
function jpegXmp(source: ByteSource): string | null {
  const from = indexOf(source, XMP_OPEN, 0, Math.min(source.size, XMP_SCAN_BYTES));
  if (from < 0) return null;
  return packetAt(source.read(from, XMP_PACKET_BYTES), 0);
}

/** The XMP packet that starts at `from` in `bytes`, cut at its closing tag. */
function packetAt(bytes: Buffer, from: number): string {
  const text = bytes.toString("latin1", from, from + Math.min(bytes.length - from, XMP_PACKET_BYTES));
  const close = text.indexOf(XMP_CLOSE);
  return close < 0 ? text : text.slice(0, close);
}

/** Whether `packet` says the photo is a motion photo: a motion flag set to 1, or a MotionPhoto container item. */
function flagsMotion(packet: string | null): boolean {
  return packet !== null && (MOTION_FLAG.test(packet) || SEMANTIC_MOTION.test(packet));
}

/** A decimal too long for a safe integer still counts as a length, one longer than any file. */
function decimal(digits: string): number {
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : Number.MAX_SAFE_INTEGER;
}

/** The clip length `packet` declares: the container item first, the MicroVideo offset second. */
function declaredLength(packet: string | null): number | null {
  if (packet === null) return null;
  for (const item of packet.match(CONTAINER_ITEM) ?? []) {
    if (!SEMANTIC_MOTION.test(item)) continue;
    const length = ITEM_LENGTH.exec(item);
    if (length && decimal(length[1]) > 0) return decimal(length[1]);
  }
  const micro = MICRO_VIDEO_OFFSET.exec(packet);
  return micro && decimal(micro[1]) > 0 ? decimal(micro[1]) : null;
}

/** The length of the clip a JPEG's XMP declares, or null when it declares none. */
export function declaredClipLength(b: Buffer): number | null {
  return declaredLength(jpegXmp(bufferSource(b)));
}

/** The clip that ends at `end` and is `length` long, when an MP4 really starts there. */
function declaredClip(source: ByteSource, length: number | null, end: number): MotionClip | null {
  if (length === null || length >= end) return null;
  const start = end - length;
  return startsMp4(source, start) ? { start, end } : null;
}

type Child = { type: string; body: number; end: number };

/** The child boxes of the box body held in `bytes` from `from` to `to`, positioned within `bytes`. */
function childBoxes(bytes: Buffer, from: number, to: number): Child[] {
  const boxes: Child[] = [];
  let at = from;
  while (at + 8 <= to) {
    const size = u32(bytes, at);
    if (size < 8 || at + size > to) break;
    boxes.push({ type: bytes.toString("latin1", at + 4, at + 8), body: at + 8, end: at + size });
    at += size;
  }
  return boxes;
}

function cStringEnd(bytes: Buffer, from: number, to: number): number {
  let at = from;
  while (at < to && bytes[at] !== 0) at++;
  return at;
}

/** The id of the `mime` item whose content type is `application/rdf+xml`, from the `iinf` box of a `meta` body. */
function xmpItemId(meta: Buffer): number | null {
  const iinf = childBoxes(meta, 4, meta.length).find((c) => c.type === "iinf");
  if (!iinf) return null;
  const version = meta[iinf.body];
  const entriesAt = iinf.body + 4 + (version === 0 ? 2 : 4);
  for (const infe of childBoxes(meta, entriesAt, iinf.end)) {
    if (infe.type !== "infe" || infe.body + 4 > infe.end) continue;
    const infeVersion = meta[infe.body];
    if (infeVersion < 2) continue;
    let at = infe.body + 4;
    const id = infeVersion === 2 ? u16(meta, at) : u32(meta, at);
    at += infeVersion === 2 ? 2 : 4;
    at += 2;
    if (at + 4 > infe.end || meta.toString("latin1", at, at + 4) !== "mime") continue;
    at += 4;
    at = Math.min(cStringEnd(meta, at, infe.end) + 1, infe.end);
    const contentType = meta.toString("latin1", at, cStringEnd(meta, at, infe.end));
    if (contentType.startsWith("application/rdf+xml")) return id;
  }
  return null;
}

function sized(bytes: Buffer, at: number, size: number): number {
  if (size === 4) return u32(bytes, at);
  if (size === 8) return u32(bytes, at) * 2 ** 32 + u32(bytes, at + 4);
  return 0;
}

/** Where the first extent of item `itemId` sits in the file, and its length, from the `iloc` box of a `meta` body that starts at `metaBody`. */
function itemExtent(meta: Buffer, metaBody: number, itemId: number): [number, number] | null {
  const children = childBoxes(meta, 4, meta.length);
  const iloc = children.find((c) => c.type === "iloc");
  if (!iloc) return null;
  const idat = children.find((c) => c.type === "idat");
  const version = meta[iloc.body];
  let at = iloc.body + 4;
  if (at + 2 > iloc.end) return null;
  const offsetSize = meta[at] >> 4;
  const lengthSize = meta[at] & 0x0f;
  const baseOffsetSize = meta[at + 1] >> 4;
  const indexSize = version >= 1 ? meta[at + 1] & 0x0f : 0;
  at += 2;
  const count = version < 2 ? u16(meta, at) : u32(meta, at);
  at += version < 2 ? 2 : 4;
  for (let i = 0; i < count; i++) {
    if (at + 8 > iloc.end) return null;
    const id = version < 2 ? u16(meta, at) : u32(meta, at);
    at += version < 2 ? 2 : 4;
    let method = 0;
    if (version >= 1) {
      method = u16(meta, at) & 0x0f;
      at += 2;
    }
    at += 2;
    const base = sized(meta, at, baseOffsetSize);
    at += baseOffsetSize;
    const extents = u16(meta, at);
    at += 2;
    let first: [number, number] | null = null;
    for (let e = 0; e < extents; e++) {
      at += indexSize;
      const offset = sized(meta, at, offsetSize);
      at += offsetSize;
      const length = sized(meta, at, lengthSize);
      at += lengthSize;
      if (first === null) first = [base + offset, length];
    }
    if (at > iloc.end) return null;
    if (id !== itemId || first === null) continue;
    const [offset, length] = first;
    const readLength = length > 0 ? length : XMP_PACKET_BYTES;
    if (method === 0) return [offset, readLength];
    if (method === 1 && idat) return [metaBody + idat.body + offset, readLength];
    return null;
  }
  return null;
}

/**
 * The XMP packet of a HEIF: inside its `meta` box (the `idat` data), or in the item of mime type
 * `application/rdf+xml` that the `iinf` and `iloc` boxes place elsewhere in the file.
 */
function heifXmp(source: ByteSource, meta: Box): string | null {
  const length = meta.end - meta.body;
  if (length <= 4 || length > META_MAX_BYTES) return null;
  const bytes = source.read(meta.body, length);
  const inMeta = bytes.indexOf(XMP_OPEN);
  if (inMeta >= 0) return packetAt(bytes, inMeta);
  const itemId = xmpItemId(bytes);
  if (itemId === null) return null;
  const extent = itemExtent(bytes, meta.body, itemId);
  if (!extent) return null;
  const item = source.read(extent[0], Math.min(extent[1], XMP_PACKET_BYTES));
  const start = item.indexOf(XMP_OPEN);
  return start >= 0 ? packetAt(item, start) : null;
}

// ── Samsung trailer ──────────────────────────────────────────────────────────────────────────

/** A Samsung SEF trailer: where its data starts, and the clip its `MotionPhoto_Data` record gives, if any. */
type SamsungTrailer = { start: number; clip: MotionClip | null };

/**
 * The Samsung SEF trailer that ends the file. It ends with an 8-byte footer, a little-endian length
 * and `SEFT`, after the `SEFH` directory it closes; each directory entry gives a record's distance
 * back from the directory and its size. A record is a 4-byte type, a little-endian name length, the
 * name, then the data. The `MotionPhoto_Data` record holds the clip itself, or 12 bytes `mpv2`,
 * offset, size (big-endian) placing it elsewhere in the file at or past `imageStart`.
 */
function samsungTrailer(source: ByteSource, imageStart: number): SamsungTrailer | null {
  if (source.size < 14) return null;
  const last = source.read(source.size - 6, 6).toString("latin1");
  let blockEnd: number;
  if (last === "\0\0SEFT") blockEnd = source.size;
  else if (last === "QDIOBS") blockEnd = source.size - 2;
  else return null;
  for (let i = 0; i < SEF_MAX_BLOCKS; i++) {
    if (blockEnd < 8) return null;
    const footer = source.read(blockEnd - 8, 8);
    if (footer.length < 8) return null;
    const type = footer.toString("latin1", 4, 8);
    const length = footer.readUInt32LE(0);
    if (!/^\w{4}$/.test(type) || length < 4 || length >= 0x10000 || length + 8 >= blockEnd) return null;
    blockEnd -= length + 8;
    if (type === "SEFT") return samsungDirectory(source, blockEnd, length, imageStart);
  }
  return null;
}

function samsungDirectory(source: ByteSource, dirPos: number, length: number, imageStart: number): SamsungTrailer | null {
  const dir = source.read(dirPos, length);
  if (dir.length < 12 || dir.toString("latin1", 0, 4) !== "SEFH") return null;
  const count = dir.readUInt32LE(8);
  if (12 + 12 * count > dir.length) return null;
  let firstBlock = 0;
  let clip: MotionClip | null = null;
  for (let i = 0; i < count; i++) {
    const entry = 12 + 12 * i;
    const back = dir.readUInt32LE(entry + 4);
    const size = dir.readUInt32LE(entry + 8);
    if (back > dirPos || size > back || size < 8) return null;
    firstBlock = Math.max(firstBlock, back);
    clip ??= samsungClip(source, dirPos - back, size, imageStart);
  }
  return { start: dirPos - firstBlock, clip };
}

function samsungClip(source: ByteSource, record: number, size: number, imageStart: number): MotionClip | null {
  const head = source.read(record, 8 + SAMSUNG_CLIP_RECORD.length);
  if (head.length < 8) return null;
  const nameLength = head.readUInt32LE(4);
  if (nameLength !== SAMSUNG_CLIP_RECORD.length || 8 + nameLength > size) return null;
  if (head.toString("latin1", 8, 8 + SAMSUNG_CLIP_RECORD.length) !== SAMSUNG_CLIP_RECORD) return null;
  const data = record + 8 + nameLength;
  const dataSize = size - 8 - nameLength;
  if (dataSize === 12) {
    const pointer = source.read(data, 12);
    if (pointer.length === 12 && pointer.toString("latin1", 0, 4) === "mpv2") {
      const start = pointer.readUInt32BE(4);
      const length = pointer.readUInt32BE(8);
      if (start < imageStart || length === 0 || start + length > source.size || !startsMp4(source, start)) return null;
      return { start, end: start + length };
    }
  }
  return data >= imageStart && startsMp4(source, data) ? { start: data, end: data + dataSize } : null;
}

// ── MP4 and box structure ────────────────────────────────────────────────────────────────────

function isJpeg(source: ByteSource): boolean {
  if (source.size <= 4) return false;
  const head = source.read(0, 2);
  return head.length === 2 && head[0] === 0xff && head[1] === 0xd8;
}

/** Whether `at` holds the size and `ftyp` of an MP4 file's first box. */
function startsMp4(source: ByteSource, at: number): boolean {
  if (at < 0 || at + 12 > source.size) return false;
  const head = source.read(at, 8);
  if (head.length < 8 || head.toString("latin1", 4, 8) !== "ftyp") return false;
  const size = head.readUInt32BE(0);
  return size >= 16 && size <= 256 && at + size <= source.size;
}

/** Whether a `moov` box in the last TAIL_BYTES before `end` closes exactly at `end`, as an appended clip's does. */
function mp4EndsAt(source: ByteSource, end: number): boolean {
  const from = Math.max(0, end - TAIL_BYTES);
  let at = indexOf(source, MOOV, from + 4, end);
  while (at >= 0) {
    const sizeBytes = source.read(at - 4, 4);
    if (sizeBytes.length < 4) return false;
    const size = sizeBytes.readUInt32BE(0);
    if (size >= 8 && at - 4 + size === end) return true;
    at = indexOf(source, MOOV, at + 1, end);
  }
  return false;
}

/** The first MP4 start in the file past its first four bytes and before `end`. */
function scanForClip(source: ByteSource, end: number): number | null {
  let at = indexOf(source, FTYP, 4, end);
  while (at >= 0) {
    if (startsMp4(source, at - 4)) return at - 4;
    at = indexOf(source, FTYP, at + 4, end);
  }
  return null;
}

type Box = { type: string; body: number; end: number };

/** The ISO box at `at`, its end held to the file's end, or null when the bytes there are no box. */
function boxAt(source: ByteSource, at: number): Box | null {
  if (at < 0 || at + 8 > source.size) return null;
  const head = source.read(at, 16);
  if (head.length < 8) return null;
  const type = head.toString("latin1", 4, 8);
  if (!/^[\x20-\x7e]{4}$/.test(type)) return null;
  let size = head.readUInt32BE(0);
  let body = at + 8;
  if (size === 1) {
    if (at + 16 > source.size || head.length < 16) return null;
    size = Number(head.readBigUInt64BE(8));
    body = at + 16;
  } else if (size === 0) {
    size = source.size - at;
  }
  if (size < body - at) return null;
  return { type, body, end: Math.min(at + size, source.size) };
}

/** Whether the file opens with an `ftyp` box naming a HEIF or AVIF brand. */
function isHeif(source: ByteSource): boolean {
  const ftyp = boxAt(source, 0);
  if (!ftyp || ftyp.type !== "ftyp" || ftyp.end - ftyp.body < 8) return false;
  if (HEIF_BRANDS.has(source.read(8, 4).toString("latin1"))) return true;
  let at = ftyp.body + 8;
  while (at + 4 <= ftyp.end) {
    const piece = source.read(at, Math.min(CHUNK_BYTES, ftyp.end - at));
    if (piece.length < 4) return false;
    let i = 0;
    for (; i + 4 <= piece.length; i += 4) {
      if (HEIF_BRANDS.has(piece.toString("latin1", i, i + 4))) return true;
    }
    at += i;
  }
  return false;
}

/** The first position in `[from, until)` where `pattern` starts and fits whole, or -1. */
function indexOf(source: ByteSource, pattern: Buffer, from: number, until: number): number {
  let pos = Math.max(from, 0);
  const limit = Math.min(until, source.size);
  while (pos + pattern.length <= limit) {
    const piece = source.read(pos, Math.min(CHUNK_BYTES, limit - pos));
    if (piece.length < pattern.length) return -1;
    const hit = piece.indexOf(pattern);
    if (hit >= 0) return pos + hit;
    if (pos + piece.length >= limit) return -1;
    pos += piece.length - pattern.length + 1;
  }
  return -1;
}

const u16 = (b: Buffer, at: number) => (at + 2 > b.length ? 0 : b.readUInt16BE(at));
const u32 = (b: Buffer, at: number) => (at + 4 > b.length ? 0 : b.readUInt32BE(at));

// ── the clip ─────────────────────────────────────────────────────────────────────────────────

function jpegClip(source: ByteSource): MotionClip | null {
  const xmp = jpegXmp(source);
  const declared = declaredLength(xmp);
  const atEnd = declaredClip(source, declared, source.size);
  if (atEnd) return atEnd;
  const trailer = samsungTrailer(source, 2);
  if (trailer?.clip) return trailer.clip;
  const contentEnd = trailer?.start ?? source.size;
  if (trailer) {
    const beforeTrailer = declaredClip(source, declared, contentEnd);
    if (beforeTrailer) return beforeTrailer;
  }
  const clipSaysThere = declared !== null || flagsMotion(xmp) || mp4EndsAt(source, contentEnd);
  if (!clipSaysThere) return null;
  const start = scanForClip(source, contentEnd);
  return start === null ? null : { start, end: contentEnd };
}

function heifClip(source: ByteSource): MotionClip | null {
  const ftyp = boxAt(source, 0);
  if (!ftyp) return null;
  const imageStart = ftyp.end;
  let meta: Box | null = null;
  let at = 0;
  while (at < source.size) {
    const box = boxAt(source, at);
    if (!box) break;
    if (box.type === "mpvd" && startsMp4(source, box.body)) return { start: box.body, end: box.end };
    if (at > 0 && box.type === "ftyp" && startsMp4(source, at)) return { start: at, end: source.size };
    if (box.type === "meta" && meta === null) meta = box;
    at = box.end;
  }
  const trailer = samsungTrailer(source, imageStart);
  if (trailer?.clip) return trailer.clip;
  const declared = declaredLength(meta ? heifXmp(source, meta) : null);
  const atEnd = declaredClip(source, declared, source.size);
  if (atEnd) return atEnd;
  return trailer ? declaredClip(source, declared, trailer.start) : null;
}

function findIn(source: ByteSource): MotionClip | null {
  if (isJpeg(source)) return jpegClip(source);
  if (isHeif(source)) return heifClip(source);
  return null;
}

/**
 * Where the clip of a motion photo sits, or null when the file holds none.
 *
 * Only a JPEG, HEIC, HEIF or AVIF carries one, told apart by its bytes. A declared length or
 * offset is trusted only when an MP4 really starts there, so a wrong XMP never plays garbage.
 */
export function findMotionClip(b: Buffer): MotionClip | null {
  return findIn(bufferSource(b));
}

/** Whether a file of `mediaType` can hold a motion clip: a JPEG, HEIC, HEIF or AVIF. */
export const mayHoldMotionClip = (mediaType: string) => MOTION_MEDIA.has(mediaType.toLowerCase());

/** Where the clip of the photo at `path` sits, read from its head and tail; null when it holds none or cannot be read. */
function findMotionClipInFile(path: string): MotionClip | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    return findIn(fileSource(fd));
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Whether the photo at `path` carries a motion clip. Only a JPEG, HEIC, HEIF or AVIF is read; any other file is not one. */
export async function fileHasMotionClip(path: string, mediaType: string): Promise<boolean> {
  if (!mayHoldMotionClip(mediaType)) return false;
  return findMotionClipInFile(path) !== null;
}
