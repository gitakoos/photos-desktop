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

import { createHmac } from "node:crypto";
import { crc32 } from "node:zlib";
import type { OpenedSeekable } from "./downloadSlots.ts";
import { diag } from "./diag.ts";
import { checkAuth, unlock, unlockedChunks, ZIP_ENTRY_BROKEN, type Unlocked } from "./zipEntry.ts";
import type { BoxSource } from "./mp4Date.ts";
import type { RangeRead, ZipRecord } from "./zipListing.ts";

/** A zip held open for range reads until `close`; `refused` once a block of it did not check out. */
export type HeldZip = { read: RangeRead; size: number; close: () => void; refused: () => boolean };

/** One entry of a zip as a stream of its plain bytes that can be read from any place. */
export type ZipEntryStream = OpenedSeekable & {
  /** True once the entry's own check (CRC or AES code) failed, or a block of the zip did not check out. */
  refused(): boolean;
  /** False when a place far from the last one read is reached by decoding again from the start. */
  direct: boolean;
};

const STORED = 0;
/** Decodes from the start kept going at once for an entry read only in order: the one playing and one for a jump. */
const CURSORS = 2;
/** How far ahead of the in-order check pieces read out of order are kept for it. */
const CHECK_AHEAD = 64 * 1024 * 1024;

type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

const broken = () => new Error(ZIP_ENTRY_BROKEN);
const isCheckFailure = (e: unknown) => /^ZIP_(ENTRY_BROKEN|PASSWORD_WRONG)$/.test(String((e as { message?: unknown })?.message ?? ""));

/** An entry of `held` opened for reads anywhere in it, its password checked first; closing it closes `held`. */
export async function openZipEntryStream(held: HeldZip, record: ZipRecord, password: string | undefined): Promise<ZipEntryStream> {
  const lock = await unlock(held.read, record, password);
  let failed = false;
  const fail = () => (failed = true);
  const direct = lock.method === STORED && lock.decryptAt !== null;
  const reader = direct ? directReader(held, record, lock, fail) : decodedReader(held, record, lock, fail);
  let position = 0;
  return {
    size: record.size,
    direct,
    stream: {
      seek(at: number) {
        position = at;
      },
      async read(count: number) {
        if (failed || held.refused()) throw broken();
        const length = Math.min(count, record.size - position);
        if (length <= 0) return { value: new Uint8Array(), done: true };
        const value = await reader.read(position, length);
        position += value.length;
        return { value, done: value.length === 0 };
      },
    },
    close: () => {
      reader.close();
      held.close();
    },
    refused: () => failed || held.refused(),
  };
}

/** Feeds an in-order check with pieces read in any order, as far as they join up; `finish` once all are in. */
export class InOrderCheck {
  private at = 0;
  private waiting = new Map<number, Uint8Array>();
  private held = 0;

  constructor(
    private size: number,
    private update: (bytes: Uint8Array) => void,
    private finish: () => Promise<void>,
    private onFailed: () => void,
  ) {}

  /** How far it has checked (for tests). */
  checked(): number {
    return this.at;
  }

  feed(offset: number, bytes: Uint8Array): void {
    if (this.at >= this.size || offset + bytes.length <= this.at) return;
    if (offset > this.at) {
      if (this.waiting.has(offset) || offset - this.at + bytes.length > CHECK_AHEAD) return;
      this.waiting.set(offset, bytes);
      this.held += bytes.length;
      return;
    }
    this.take(offset, bytes);
    for (let next = this.nextWaiting(); next; next = this.nextWaiting()) this.take(next[0], next[1]);
    if (this.at >= this.size) {
      this.waiting.clear();
      this.held = 0;
      this.finish().catch(this.onFailed);
    }
  }

  private take(offset: number, bytes: Uint8Array): void {
    this.update(bytes.subarray(this.at - offset));
    this.at = offset + bytes.length;
  }

  /** A waiting piece that reaches the check, after those wholly behind it are let go. */
  private nextWaiting(): [number, Uint8Array] | null {
    for (const [offset, bytes] of this.waiting) {
      if (offset > this.at) continue;
      this.waiting.delete(offset);
      this.held -= bytes.length;
      if (offset + bytes.length > this.at) return [offset, bytes];
    }
    return null;
  }
}

type Reader = { read: ReadAt; close: () => void };

/** A stored entry, plain or AES: any range is a range of the zip, decrypted where it lies. */
function directReader(held: HeldZip, record: ZipRecord, lock: Unlocked, onFailed: () => void): Reader {
  const decryptAt = lock.decryptAt!;
  let check: InOrderCheck | null = null;
  if (lock.auth) {
    const mac = createHmac("sha1", lock.auth.key);
    const auth = lock.auth;
    check = new InOrderCheck(record.size, (b) => mac.update(b), () => checkAuth(held.read, auth, mac), onFailed);
  } else if (lock.checkCrc) {
    let crc = 0;
    check = new InOrderCheck(record.size, (b) => (crc = crc32(b, crc)), async () => {
      if (crc >>> 0 !== record.crc >>> 0) throw broken();
    }, onFailed);
  }
  return {
    read: async (offset, length) => {
      const packed = await held.read(lock.from + offset, length);
      if (packed.length < length) throw broken();
      const plain = decryptAt(offset, packed);
      check?.feed(offset, lock.auth ? packed : plain);
      return plain;
    },
    close: () => {},
  };
}

type Cursor = { at: number; rest: Uint8Array; chunks: AsyncGenerator<Uint8Array>; stop: AbortController; used: number };

/** A deflated or ZipCrypto entry, which decodes only in order: a read behind every decode starts one again from the start. */
function decodedReader(held: HeldZip, record: ZipRecord, lock: Unlocked, onFailed: () => void): Reader {
  const cursors: Cursor[] = [];
  let tick = 0;
  const drop = (cursor: Cursor) => {
    cursor.stop.abort();
    void cursor.chunks.return(undefined).catch(() => {});
  };
  const startAt = (offset: number): Cursor => {
    if (cursors.length >= CURSORS) {
      const oldest = cursors.reduce((a, b) => (a.used <= b.used ? a : b));
      cursors.splice(cursors.indexOf(oldest), 1);
      drop(oldest);
    }
    if (offset > 0) diag.log("drive", "zip_entry_decode_from_start", { offset });
    const stop = new AbortController();
    const cursor = { at: 0, rest: new Uint8Array(), chunks: unlockedChunks(held.read, record, lock, stop.signal), stop, used: 0 };
    cursors.push(cursor);
    return cursor;
  };
  return {
    read: async (offset, length) => {
      const behind = cursors.filter((c) => c.at <= offset);
      const cursor = behind.length ? behind.reduce((a, b) => (a.at >= b.at ? a : b)) : startAt(offset);
      cursor.used = ++tick;
      const out: Uint8Array[] = [];
      let got = 0;
      try {
        while (got < length) {
          if (cursor.rest.length === 0) {
            const next = await cursor.chunks.next();
            if (next.done) break;
            cursor.rest = next.value;
          }
          const n = cursor.at < offset ? Math.min(offset - cursor.at, cursor.rest.length) : Math.min(length - got, cursor.rest.length);
          if (cursor.at >= offset) out.push(cursor.rest.subarray(0, n));
          cursor.rest = cursor.rest.subarray(n);
          cursor.at += n;
          if (cursor.at > offset) got += n;
        }
      } catch (e) {
        cursors.splice(cursors.indexOf(cursor), 1);
        drop(cursor);
        if (isCheckFailure(e)) onFailed();
        throw e;
      }
      return Buffer.concat(out);
    },
    close: () => {
      for (const cursor of cursors.splice(0)) drop(cursor);
    },
  };
}

/** An entry stream read the way a file handle is, for the MP4 box reader. */
export function entryBoxSource(entry: ZipEntryStream): BoxSource {
  return {
    async read(buffer, offset, length, position) {
      await entry.stream.seek(position);
      const { value } = await entry.stream.read(length);
      buffer.set(value, offset);
      return { bytesRead: value.length };
    },
  };
}
