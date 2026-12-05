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

// A zip file's entries read from its central directory alone: nothing is decompressed and
// nothing is extracted, so a zip bomb costs no more than its directory, which is capped too.

/** One entry of a zip: a folder when its path ends in a slash. */
export type ZipEntry = { path: string; size: number; compressedSize: number; modifiedMs: number | null; folder: boolean };

/** A zip's entries in the order it lists them, the first `ZIP_ENTRY_CAP` of them. */
export type ZipListing = { entries: ZipEntry[]; total: number; truncated: boolean };

/** A file that is not a zip, or whose directory does not read as one. */
export const NOT_A_ZIP = "NOT_A_ZIP";

/** The most entries listed. */
export const ZIP_ENTRY_CAP = 10_000;
/** The most of the central directory read. */
export const ZIP_DIRECTORY_CAP = 16 * 1024 * 1024;

/** Bytes `length` from `offset`; fewer only at the file's end. */
export type RangeRead = (offset: number, length: number) => Promise<Uint8Array>;

const END = 0x06054b50;
const END_SIZE = 22;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END = 0x06064b50;
const ENTRY = 0x02014b50;
const ENTRY_SIZE = 46;
/** The end record and the longest comment it may carry. */
const TAIL = END_SIZE + 0xffff;

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 0x1000000;
const u64 = (b: Uint8Array, at: number) => u32(b, at) + u32(b, at + 4) * 0x100000000;

function locateEnd(tail: Uint8Array): number {
  for (let at = tail.length - END_SIZE; at >= 0; at--) {
    if (u32(tail, at) === END && at + END_SIZE + u16(tail, at + 20) <= tail.length) return at;
  }
  return -1;
}

/** Where the central directory starts and how long it is, Zip64 included. */
async function directoryOf(read: RangeRead, size: number): Promise<{ offset: number; length: number; total: number }> {
  const tailStart = Math.max(0, size - TAIL);
  const tail = await read(tailStart, size - tailStart);
  const end = locateEnd(tail);
  if (end < 0) throw new Error(NOT_A_ZIP);
  let total = u16(tail, end + 10);
  let length = u32(tail, end + 12);
  let offset = u32(tail, end + 16);
  if (total === 0xffff || length === 0xffffffff || offset === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || u32(tail, locator) !== ZIP64_LOCATOR) throw new Error(NOT_A_ZIP);
    const at = u64(tail, locator + 8);
    if (at + 56 > size) throw new Error(NOT_A_ZIP);
    const record = await read(at, 56);
    if (record.length < 56 || u32(record, 0) !== ZIP64_END) throw new Error(NOT_A_ZIP);
    total = u64(record, 32);
    length = u64(record, 40);
    offset = u64(record, 48);
  }
  if (offset + length > size) throw new Error(NOT_A_ZIP);
  return { offset, length, total };
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const latin = new TextDecoder("windows-1252");

/** A name as stored: UTF-8 when flagged or when it reads as such, the old single-byte code page otherwise. */
function decodeName(bytes: Uint8Array, flaggedUtf8: boolean): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return flaggedUtf8 ? new TextDecoder().decode(bytes) : latin.decode(bytes);
  }
}

/** Control characters, and the direction and invisible marks that could make a shown name read as another. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]/g;
const clean = (path: string) => path.replace(HIDDEN, "").replace(/\\/g, "/");

/** A DOS date and time, in the zip maker's local time; null when it holds no date. */
function dosTime(date: number, time: number): number | null {
  if (date === 0) return null;
  const at = new Date((date >> 9) + 1980, ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2);
  return Number.isNaN(at.getTime()) ? null : at.getTime();
}

type Extras = { size?: number; compressedSize?: number; modifiedMs?: number; path?: string };

function readExtras(extra: Uint8Array, wide: { size: boolean; compressed: boolean }): Extras {
  const out: Extras = {};
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = u16(extra, at);
    const length = u16(extra, at + 2);
    const body = extra.subarray(at + 4, Math.min(extra.length, at + 4 + length));
    if (id === 0x0001) {
      let p = 0;
      if (wide.size && p + 8 <= body.length) {
        out.size = u64(body, p);
        p += 8;
      }
      if (wide.compressed && p + 8 <= body.length) out.compressedSize = u64(body, p);
    } else if (id === 0x5455 && body.length >= 5 && body[0] & 1) {
      out.modifiedMs = u32(body, 1) * 1000;
    } else if (id === 0x7075 && body.length > 5 && body[0] === 1) {
      try {
        out.path = utf8.decode(body.subarray(5));
      } catch {
        /* a broken Unicode name leaves the stored one */
      }
    }
    at += 4 + length;
  }
  return out;
}

/** Lists a zip of `size` bytes from its central directory, read through `read`. */
export async function listZip(read: RangeRead, size: number): Promise<ZipListing> {
  if (size < END_SIZE) throw new Error(NOT_A_ZIP);
  const directory = await directoryOf(read, size);
  const wanted = Math.min(directory.length, ZIP_DIRECTORY_CAP);
  const bytes = wanted > 0 ? await read(directory.offset, wanted) : new Uint8Array(0);
  const entries: ZipEntry[] = [];
  let at = 0;
  let cut = directory.length > wanted;
  while (at + ENTRY_SIZE <= bytes.length && u32(bytes, at) === ENTRY) {
    if (entries.length >= ZIP_ENTRY_CAP) {
      cut = true;
      break;
    }
    const flags = u16(bytes, at + 8);
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const next = at + ENTRY_SIZE + nameLength + extraLength + commentLength;
    if (next > bytes.length) {
      cut = true;
      break;
    }
    const compressed = u32(bytes, at + 20);
    const plain = u32(bytes, at + 24);
    const nameAt = at + ENTRY_SIZE;
    const extras = readExtras(bytes.subarray(nameAt + nameLength, nameAt + nameLength + extraLength), {
      size: plain === 0xffffffff,
      compressed: compressed === 0xffffffff,
    });
    const path = clean(extras.path ?? decodeName(bytes.subarray(nameAt, nameAt + nameLength), (flags & 0x800) !== 0));
    entries.push({
      path,
      size: extras.size ?? plain,
      compressedSize: extras.compressedSize ?? compressed,
      modifiedMs: extras.modifiedMs ?? dosTime(u16(bytes, at + 14), u16(bytes, at + 12)),
      folder: path.endsWith("/"),
    });
    at = next;
  }
  if (entries.length === 0 && directory.total > 0) throw new Error(NOT_A_ZIP);
  return { entries, total: Math.max(directory.total, entries.length), truncated: cut || entries.length < directory.total };
}

/** A `RangeRead` over bytes held whole. */
export const bytesRead =
  (bytes: Uint8Array): RangeRead =>
  async (offset, length) =>
    bytes.subarray(offset, Math.min(bytes.length, offset + length));
