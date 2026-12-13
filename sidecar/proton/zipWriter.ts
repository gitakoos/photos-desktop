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

import { createCipheriv, createHmac, pbkdf2Sync, randomBytes, type Cipheriv, type Hmac } from "node:crypto";
import { open, rename, rm, type FileHandle } from "node:fs/promises";
import { crc32 } from "node:zlib";

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const UTF8_NAMES = 0x0800;
const ENCRYPTED = 0x0001;
const STORED = 0;
const AES_METHOD = 99;
const AES_SALT = 16;
const AES_VERIFIER = 2;
const AES_AUTH = 10;
const AES_OVERHEAD = AES_SALT + AES_VERIFIER + AES_AUTH;
const ZIP64_EXTRA = 20;
const AES_EXTRA = 11;
// Room left under 4 GiB before an entry of a claimed size is given ZIP64 fields up front.
const ZIP64_MARGIN = 64 * 1024 * 1024;

export type ZipWriterOptions = {
  password?: string;
  // The size past which sizes and offsets are written as ZIP64; only tests lower it.
  zip64Limit?: number;
};

type Entry = {
  name: Buffer;
  dosTime: number;
  dosDate: number;
  offset: number;
  crc: number;
  size: number;
  stored: number;
  zip64Local: boolean;
};

/** MS-DOS date and time fields of a moment in local time, clamped to the years they can hold. */
export function dosDateTime(when: Date): { time: number; date: number } {
  const valid = Number.isFinite(when.getTime());
  const year = valid ? when.getFullYear() : 1980;
  if (year < 1980) return { time: 0, date: (1 << 5) | 1 };
  if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
  };
}

/** AES in counter mode with WinZip's little-endian counter that starts at 1; the same both ways. */
export class WinZipCtr {
  private readonly ecb: Cipheriv;
  private counter = 0;
  private stream = Buffer.alloc(0);
  private at = 0;

  /** `from` is the byte of the entry the first `update` starts at: the counter is a block count, so any byte can be reached. */
  constructor(key: Buffer, from = 0) {
    this.ecb = createCipheriv(`aes-${key.length * 8}-ecb`, key, null).setAutoPadding(false);
    this.counter = Math.floor(from / 16);
    if (from % 16) {
      this.refill(16);
      this.at = from % 16;
    }
  }

  update(data: Uint8Array): Buffer {
    const out = Buffer.allocUnsafe(data.length);
    let i = 0;
    while (i < data.length) {
      if (this.at >= this.stream.length) this.refill(data.length - i);
      const n = Math.min(this.stream.length - this.at, data.length - i);
      for (let j = 0; j < n; j++) out[i + j] = data[i + j] ^ this.stream[this.at + j];
      i += n;
      this.at += n;
    }
    return out;
  }

  private refill(wanted: number): void {
    const blocks = Math.ceil(Math.min(wanted, 1024 * 1024) / 16);
    const counters = Buffer.alloc(blocks * 16);
    for (let b = 0; b < blocks; b++) {
      this.counter++;
      counters.writeUInt32LE(this.counter % 0x100000000, b * 16);
      counters.writeUInt32LE(Math.floor(this.counter / 0x100000000), b * 16 + 4);
    }
    this.stream = this.ecb.update(counters);
    this.at = 0;
  }
}

/** One entry's WinZip AE-2 encryption: the salt and verifier that lead it, the cipher, and the trailing MAC. */
class AesEntry {
  readonly head: Buffer;
  private readonly ctr: WinZipCtr;
  private readonly mac: Hmac;

  constructor(password: string) {
    const salt = randomBytes(AES_SALT);
    const keys = pbkdf2Sync(Buffer.from(password, "utf8"), salt, 1000, 32 + 32 + AES_VERIFIER, "sha1");
    this.ctr = new WinZipCtr(keys.subarray(0, 32));
    this.mac = createHmac("sha1", keys.subarray(32, 64));
    this.head = Buffer.concat([salt, keys.subarray(64)]);
  }

  encrypt(chunk: Uint8Array): Buffer {
    const out = this.ctr.update(chunk);
    this.mac.update(out);
    return out;
  }

  tail(): Buffer {
    return this.mac.digest().subarray(0, AES_AUTH);
  }
}

/** A stored, UTF-8 named ZIP streamed to disk, ZIP64 where needed, with a password WinZip AES-256 (AE-2). */
export class ZipFileWriter {
  private readonly entries: Entry[] = [];
  private at = 0;
  private closed = false;
  private readonly file: FileHandle;
  readonly path: string;
  private readonly partPath: string;
  private readonly password: string | null;
  private readonly zip64Limit: number;

  private constructor(file: FileHandle, path: string, partPath: string, password: string | null, zip64Limit: number) {
    this.file = file;
    this.path = path;
    this.partPath = partPath;
    this.password = password;
    this.zip64Limit = zip64Limit;
  }

  static async create(path: string, options: ZipWriterOptions = {}): Promise<ZipFileWriter> {
    // Written beside the target and renamed over it at the end, so a cancelled save leaves an existing file whole.
    const partPath = `${path}.${randomBytes(4).toString("hex")}.part`;
    const file = await open(partPath, "wx");
    return new ZipFileWriter(file, path, partPath, options.password || null, options.zip64Limit ?? MAX32);
  }

  get count(): number {
    return this.entries.length;
  }

  /** Adds one entry streamed by `fill`; if it throws, the entry is cut off the file again and the error passes on. */
  async add(
    name: string,
    modified: Date,
    claimedSize: number,
    fill: (write: (chunk: Uint8Array) => Promise<void>) => Promise<void>,
  ): Promise<void> {
    if (this.closed) throw new Error("zip already closed");
    const start = this.at;
    const nameBytes = Buffer.from(name, "utf8");
    if (nameBytes.length > MAX16) throw new Error("name too long");
    const aes = this.password === null ? null : new AesEntry(this.password);
    const ahead = !(claimedSize > 0) || claimedSize + AES_OVERHEAD > this.zip64Limit - ZIP64_MARGIN;
    const { time, date } = dosDateTime(modified);
    const head = this.localHeader(nameBytes, time, date, ahead, aes !== null);
    try {
      await this.put(head);
      if (aes) await this.put(aes.head);
      let crc = 0;
      let size = 0;
      await fill(async (chunk) => {
        if (chunk.byteLength === 0) return;
        size += chunk.byteLength;
        if (aes) await this.put(aes.encrypt(chunk));
        else {
          crc = crc32(chunk, crc);
          await this.put(chunk);
        }
      });
      if (aes) await this.put(aes.tail());
      const stored = this.at - start - head.length;
      const big = size >= this.zip64Limit || stored >= this.zip64Limit;
      if (big && !ahead) throw new Error("entry outgrew its claimed size");
      await this.patchLocal(start, nameBytes.length, aes ? 0 : crc, size, stored, ahead);
      this.entries.push({
        name: nameBytes,
        dosTime: time,
        dosDate: date,
        offset: start,
        crc: aes ? 0 : crc,
        size,
        stored,
        zip64Local: ahead,
      });
    } catch (e) {
      await this.file.truncate(start).catch(() => {});
      this.at = start;
      throw e;
    }
  }

  /** Writes the central directory and closes the file. */
  async finish(): Promise<void> {
    if (this.closed) return;
    const cdStart = this.at;
    for (const entry of this.entries) await this.put(this.centralHeader(entry));
    const cdSize = this.at - cdStart;
    const count = this.entries.length;
    if (count >= MAX16 || cdStart >= this.zip64Limit || cdSize >= this.zip64Limit) {
      const record = Buffer.alloc(56);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(44n, 4);
      record.writeUInt16LE(45, 12);
      record.writeUInt16LE(45, 14);
      record.writeBigUInt64LE(BigInt(count), 24);
      record.writeBigUInt64LE(BigInt(count), 32);
      record.writeBigUInt64LE(BigInt(cdSize), 40);
      record.writeBigUInt64LE(BigInt(cdStart), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeBigUInt64LE(BigInt(this.at), 8);
      locator.writeUInt32LE(1, 16);
      await this.put(Buffer.concat([record, locator]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Math.min(count, MAX16), 8);
    end.writeUInt16LE(Math.min(count, MAX16), 10);
    end.writeUInt32LE(cdSize >= this.zip64Limit ? MAX32 : cdSize, 12);
    end.writeUInt32LE(cdStart >= this.zip64Limit ? MAX32 : cdStart, 16);
    await this.put(end);
    this.closed = true;
    await this.file.close();
    await rename(this.partPath, this.path);
  }

  /** Closes and deletes the unfinished file, for a save that was cancelled or failed. */
  async discard(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      await this.file.close().catch(() => {});
    }
    await rm(this.partPath, { force: true }).catch(() => {});
  }

  private async put(bytes: Uint8Array): Promise<void> {
    let done = 0;
    while (done < bytes.byteLength) {
      const { bytesWritten } = await this.file.write(bytes, done, bytes.byteLength - done, this.at + done);
      done += bytesWritten;
    }
    this.at += bytes.byteLength;
  }

  private localHeader(name: Buffer, time: number, date: number, zip64: boolean, aes: boolean): Buffer {
    const extra = (zip64 ? ZIP64_EXTRA : 0) + (aes ? AES_EXTRA : 0);
    const head = Buffer.alloc(30 + name.length + extra);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(aes ? 51 : zip64 ? 45 : 20, 4);
    head.writeUInt16LE(UTF8_NAMES | (aes ? ENCRYPTED : 0), 6);
    head.writeUInt16LE(aes ? AES_METHOD : STORED, 8);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(extra, 28);
    name.copy(head, 30);
    let at = 30 + name.length;
    if (zip64) {
      head.writeUInt16LE(0x0001, at);
      head.writeUInt16LE(16, at + 2);
      at += ZIP64_EXTRA;
    }
    if (aes) writeAesExtra(head, at);
    return head;
  }

  private async patchLocal(start: number, nameLength: number, crc: number, size: number, stored: number, zip64: boolean): Promise<void> {
    const sizes = Buffer.alloc(12);
    sizes.writeUInt32LE(crc >>> 0, 0);
    sizes.writeUInt32LE(zip64 ? MAX32 : stored, 4);
    sizes.writeUInt32LE(zip64 ? MAX32 : size, 8);
    await this.file.write(sizes, 0, 12, start + 14);
    if (!zip64) return;
    const values = Buffer.alloc(16);
    values.writeBigUInt64LE(BigInt(size), 0);
    values.writeBigUInt64LE(BigInt(stored), 8);
    await this.file.write(values, 0, 16, start + 30 + nameLength + 4);
  }

  private centralHeader(entry: Entry): Buffer {
    const limit = this.zip64Limit;
    const wide = [entry.zip64Local || entry.size >= limit, entry.zip64Local || entry.stored >= limit, entry.offset >= limit];
    const zip64Length = wide.filter(Boolean).length * 8;
    const aes = this.password !== null;
    const extra = (zip64Length ? 4 + zip64Length : 0) + (aes ? AES_EXTRA : 0);
    const head = Buffer.alloc(46 + entry.name.length + extra);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(63, 4);
    head.writeUInt16LE(aes ? 51 : zip64Length ? 45 : 20, 6);
    head.writeUInt16LE(UTF8_NAMES | (aes ? ENCRYPTED : 0), 8);
    head.writeUInt16LE(aes ? AES_METHOD : STORED, 10);
    head.writeUInt16LE(entry.dosTime, 12);
    head.writeUInt16LE(entry.dosDate, 14);
    head.writeUInt32LE(entry.crc >>> 0, 16);
    head.writeUInt32LE(wide[1] ? MAX32 : entry.stored, 20);
    head.writeUInt32LE(wide[0] ? MAX32 : entry.size, 24);
    head.writeUInt16LE(entry.name.length, 28);
    head.writeUInt16LE(extra, 30);
    head.writeUInt32LE(wide[2] ? MAX32 : entry.offset, 42);
    entry.name.copy(head, 46);
    let at = 46 + entry.name.length;
    if (zip64Length) {
      head.writeUInt16LE(0x0001, at);
      head.writeUInt16LE(zip64Length, at + 2);
      at += 4;
      for (const [i, value] of [entry.size, entry.stored, entry.offset].entries()) {
        if (!wide[i]) continue;
        head.writeBigUInt64LE(BigInt(value), at);
        at += 8;
      }
    }
    if (aes) writeAesExtra(head, at);
    return head;
  }
}

/** The 0x9901 field: AE-2, vendor "AE", AES-256, the entry's real method stored. */
function writeAesExtra(head: Buffer, at: number): void {
  head.writeUInt16LE(0x9901, at);
  head.writeUInt16LE(7, at + 2);
  head.writeUInt16LE(2, at + 4);
  head.write("AE", at + 6, "latin1");
  head.writeUInt8(3, at + 8);
  head.writeUInt16LE(STORED, at + 9);
}
