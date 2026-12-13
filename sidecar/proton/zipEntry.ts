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

// Zip entries unpacked from range reads (stored or deflated, open, ZipCrypto or WinZip AES), only into memory or a file the user names.

import { createHmac, pbkdf2Sync, timingSafeEqual, type Hmac } from "node:crypto";
import { mkdir, open, rm, utimes, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { createInflateRaw, crc32, type InflateRaw } from "node:zlib";
import { safeName } from "./myFilesImport.ts";
import { readZipRecords, type RangeRead, type ZipRecord } from "./zipListing.ts";
import { WinZipCtr } from "./zipWriter.ts";

export const ZIP_PASSWORD_NEEDED = "ZIP_PASSWORD_NEEDED";
export const ZIP_PASSWORD_WRONG = "ZIP_PASSWORD_WRONG";
export const ZIP_ENTRY_UNSUPPORTED = "ZIP_ENTRY_UNSUPPORTED";
export const ZIP_ENTRY_BROKEN = "ZIP_ENTRY_BROKEN";
export const ZIP_ENTRY_TOO_LARGE = "ZIP_ENTRY_TOO_LARGE";
export const ZIP_ENTRY_MISSING = "ZIP_ENTRY_MISSING";

const LOCAL = 0x04034b50;
const LOCAL_SIZE = 30;
const DEFLATED = 8;
const AES_METHOD = 99;
const DATA_DESCRIPTOR = 0x0008;
const ZIPCRYPTO_HEADER = 12;
const AES_VERIFIER = 2;
const AES_AUTH = 10;
/** How much of an entry's packed data one range read asks for. */
const PIECE = 1024 * 1024;

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 0x1000000;
const fail = (code: string) => new Error(code);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crcByte = (crc: number, byte: number) => (CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;

/** The traditional PKWARE cipher's three keys, stepped by each plain byte. */
class ZipCryptoKeys {
  private k0 = 0x12345678;
  private k1 = 0x23456789;
  private k2 = 0x34567890;

  constructor(password: Uint8Array) {
    for (const byte of password) this.step(byte);
  }

  /** Keys in the same state, stepped apart from these from here on. */
  copy(): ZipCryptoKeys {
    const twin = new ZipCryptoKeys(new Uint8Array());
    twin.k0 = this.k0;
    twin.k1 = this.k1;
    twin.k2 = this.k2;
    return twin;
  }

  decrypt(data: Uint8Array): Uint8Array {
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const t = (this.k2 | 2) & 0xffff;
      out[i] = data[i] ^ (((t * (t ^ 1)) >>> 8) & 0xff);
      this.step(out[i]);
    }
    return out;
  }

  private step(byte: number): void {
    this.k0 = crcByte(this.k0, byte);
    this.k1 = (Math.imul((this.k1 + (this.k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    this.k2 = crcByte(this.k2, this.k1 >>> 24);
  }
}

/** The bytes a password may have been typed as: UTF-8, and the single-byte form older ZIP apps used. */
function passwordForms(password: string): Uint8Array[] {
  const utf8 = Buffer.from(password, "utf8");
  const single = [...password].every((c) => c.charCodeAt(0) <= 0xff) ? Buffer.from(password, "latin1") : null;
  return single && !single.equals(utf8) ? [utf8, single] : [utf8];
}

type Decrypt = (chunk: Uint8Array) => Uint8Array;

/** Where an entry's packed bytes lie and how to turn them back into the plain ones. */
export type Unlocked = {
  from: number;
  to: number;
  method: number;
  /** A decrypter of the packed bytes from their first on. */
  decrypter: () => Decrypt;
  /** The packed bytes at `offset` of them decrypted on their own; null when they decrypt only in order. */
  decryptAt: ((offset: number, chunk: Uint8Array) => Uint8Array) | null;
  /** AES's HMAC key, over the packed bytes, and where its code lies. */
  auth: { key: Buffer; at: number } | null;
  /** A bad unpack under ZipCrypto means the wrong password: its own check is a single byte. */
  zipCrypto: boolean;
  checkCrc: boolean;
};

export async function unlock(read: RangeRead, record: ZipRecord, password: string | undefined): Promise<Unlocked> {
  if (!record.readable || (record.method === AES_METHOD && !record.encrypted)) throw fail(ZIP_ENTRY_UNSUPPORTED);
  const head = await read(record.localOffset, LOCAL_SIZE);
  if (head.length < LOCAL_SIZE || u32(head, 0) !== LOCAL) throw fail(ZIP_ENTRY_BROKEN);
  const start = record.localOffset + LOCAL_SIZE + u16(head, 26) + u16(head, 28);
  const end = start + record.compressedSize;
  if (!record.encrypted) {
    const same = (c: Uint8Array) => c;
    return { from: start, to: end, method: record.method, decrypter: () => same, decryptAt: (_, c) => c, auth: null, zipCrypto: false, checkCrc: true };
  }
  if (!password) throw fail(ZIP_PASSWORD_NEEDED);
  return record.aes ? unlockAes(read, record, password, start, end) : unlockZipCrypto(read, record, password, start, end, u16(head, 10));
}

async function unlockAes(read: RangeRead, record: ZipRecord, password: string, start: number, end: number): Promise<Unlocked> {
  const aes = record.aes!;
  const keyLength = 8 + 8 * aes.strength;
  const saltLength = keyLength / 2;
  if (end - start < saltLength + AES_VERIFIER + AES_AUTH) throw fail(ZIP_ENTRY_BROKEN);
  const lead = await read(start, saltLength + AES_VERIFIER);
  if (lead.length < saltLength + AES_VERIFIER) throw fail(ZIP_ENTRY_BROKEN);
  const keys = pbkdf2Sync(Buffer.from(password, "utf8"), lead.subarray(0, saltLength), 1000, keyLength * 2 + AES_VERIFIER, "sha1");
  if (!timingSafeEqual(keys.subarray(keyLength * 2), lead.subarray(saltLength))) throw fail(ZIP_PASSWORD_WRONG);
  const key = keys.subarray(0, keyLength);
  return {
    from: start + saltLength + AES_VERIFIER,
    to: end - AES_AUTH,
    method: aes.method,
    decrypter: () => {
      const ctr = new WinZipCtr(key);
      return (chunk) => ctr.update(chunk);
    },
    decryptAt: (offset, chunk) => new WinZipCtr(key, offset).update(chunk),
    auth: { key: keys.subarray(keyLength, keyLength * 2), at: end - AES_AUTH },
    zipCrypto: false,
    checkCrc: aes.version !== 2,
  };
}

async function unlockZipCrypto(read: RangeRead, record: ZipRecord, password: string, start: number, end: number, dosTime: number): Promise<Unlocked> {
  if (end - start < ZIPCRYPTO_HEADER) throw fail(ZIP_ENTRY_BROKEN);
  const header = await read(start, ZIPCRYPTO_HEADER);
  if (header.length < ZIPCRYPTO_HEADER) throw fail(ZIP_ENTRY_BROKEN);
  const expected = [(record.crc >>> 24) & 0xff];
  if (record.flags & DATA_DESCRIPTOR) expected.push((dosTime >> 8) & 0xff);
  for (const form of passwordForms(password)) {
    const keys = new ZipCryptoKeys(form);
    if (!expected.includes(keys.decrypt(header)[ZIPCRYPTO_HEADER - 1])) continue;
    const decrypter = () => {
      const own = keys.copy();
      return (c: Uint8Array) => own.decrypt(c);
    };
    return { from: start + ZIPCRYPTO_HEADER, to: end, method: record.method, decrypter, decryptAt: null, auth: null, zipCrypto: true, checkCrc: true };
  }
  throw fail(ZIP_PASSWORD_WRONG);
}

/** Resolves once the stream wants more, or is gone. */
function drained(stream: InflateRaw): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      stream.off("drain", done);
      stream.off("close", done);
      resolve();
    };
    stream.on("drain", done);
    stream.on("close", done);
  });
}

async function* inflated(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const inflate = createInflateRaw();
  const feed = (async () => {
    try {
      for await (const chunk of source) {
        if (inflate.destroyed) return;
        if (!inflate.write(chunk)) await drained(inflate);
      }
      inflate.end();
    } catch (e) {
      inflate.destroy(e as Error);
    }
  })();
  try {
    for await (const out of inflate) yield out as Buffer;
  } finally {
    inflate.destroy();
    await feed;
  }
}

const isZlibError = (e: unknown) => typeof (e as { code?: unknown })?.code === "string" && (e as { code: string }).code.startsWith("Z_");

/** The entry's plain bytes in pieces, checked against its size and CRC (or AES code) as they end. */
export async function* zipEntryChunks(
  read: RangeRead,
  record: ZipRecord,
  password: string | undefined,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
): AsyncGenerator<Uint8Array> {
  yield* unlockedChunks(read, record, await unlock(read, record, password), signal, progress);
}

/** Whether the AES code at `auth` matches the HMAC of every packed byte. */
export async function checkAuth(read: RangeRead, auth: { at: number }, mac: Hmac): Promise<void> {
  const code = await read(auth.at, AES_AUTH);
  if (code.length < AES_AUTH || !timingSafeEqual(mac.digest().subarray(0, AES_AUTH), code)) throw fail(ZIP_ENTRY_BROKEN);
}

/** `zipEntryChunks` of an entry already unlocked. */
export async function* unlockedChunks(
  read: RangeRead,
  record: ZipRecord,
  lock: Unlocked,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
): AsyncGenerator<Uint8Array> {
  const bad = () => fail(lock.zipCrypto ? ZIP_PASSWORD_WRONG : ZIP_ENTRY_BROKEN);
  async function* packed(): AsyncGenerator<Uint8Array> {
    const decrypt = lock.decrypter();
    const mac = lock.auth ? createHmac("sha1", lock.auth.key) : null;
    for (let at = lock.from; at < lock.to; at += PIECE) {
      signal?.throwIfAborted();
      const want = Math.min(PIECE, lock.to - at);
      const piece = await read(at, want);
      if (piece.length < want) throw fail(ZIP_ENTRY_BROKEN);
      progress?.(at + want - lock.from, lock.to - lock.from);
      mac?.update(piece);
      yield decrypt(piece);
    }
    if (lock.auth && mac) await checkAuth(read, lock.auth, mac);
  }
  const body = lock.method === DEFLATED ? inflated(packed()) : packed();
  let crc = 0;
  let size = 0;
  try {
    for await (const chunk of body) {
      size += chunk.length;
      if (size > record.size) throw bad();
      if (lock.checkCrc) crc = crc32(chunk, crc);
      yield chunk;
    }
  } catch (e) {
    throw isZlibError(e) ? bad() : e;
  }
  if (size !== record.size || (lock.checkCrc && crc >>> 0 !== record.crc >>> 0)) throw bad();
}

/** Whether `password` opens `record`, read from the encryption header alone. */
export async function checkZipPassword(read: RangeRead, record: ZipRecord, password: string | undefined): Promise<void> {
  await unlock(read, record, password);
}

/** The file entry at `index` of the listing. */
export async function zipRecordAt(read: RangeRead, size: number, index: number): Promise<ZipRecord> {
  const { records } = await readZipRecords(read, size);
  const record = Number.isInteger(index) && index >= 0 ? records[index] : undefined;
  if (!record || record.folder) throw fail(ZIP_ENTRY_MISSING);
  return record;
}

/** An entry's plain bytes held whole, refused when it holds more than `cap`. */
export async function readZipEntry(
  read: RangeRead,
  record: ZipRecord,
  password: string | undefined,
  cap: number,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<Buffer> {
  if (record.size > cap) throw fail(ZIP_ENTRY_TOO_LARGE);
  const parts: Uint8Array[] = [];
  for await (const chunk of zipEntryChunks(read, record, password, signal, progress)) parts.push(chunk);
  return Buffer.concat(parts);
}

async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  for (let done = 0; done < chunk.length; ) done += (await file.write(chunk, done, chunk.length - done)).bytesWritten;
}

/** An entry written to `path`, a new file; nothing of it is left there when it fails. */
async function writeEntry(read: RangeRead, record: ZipRecord, password: string | undefined, path: string, signal?: AbortSignal, progress?: (done: number, total: number) => void): Promise<void> {
  const file = await open(path, "wx");
  try {
    for await (const chunk of zipEntryChunks(read, record, password, signal, progress)) await writeAll(file, chunk);
    await file.close();
  } catch (e) {
    await file.close().catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    throw e;
  }
  if (record.modifiedMs !== null) await utimes(path, new Date(record.modifiedMs), new Date(record.modifiedMs)).catch(() => {});
}

/** `name` with " (2)", " (3)"... before its extension from the second try on. */
function numbered(name: string, n: number, folder: boolean): string {
  if (n === 1) return name;
  const dot = folder ? -1 : name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

const TRIES = 1000;

/** One entry saved into `destDir` under its own name, never over a file already there. */
export async function saveZipEntry(
  read: RangeRead,
  record: ZipRecord,
  password: string | undefined,
  destDir: string,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
  onSaved?: (path: string) => void,
): Promise<{ path: string; saved: number; failed: number }> {
  const base = safeName(record.path.split("/").filter(Boolean).pop() ?? "");
  await checkZipPassword(read, record, password);
  for (let n = 1; n <= TRIES; n++) {
    const path = join(destDir, numbered(base, n, false));
    try {
      await writeEntry(read, record, password, path, signal, progress);
      onSaved?.(path);
      return { path, saved: 1, failed: 0 };
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
    }
  }
  throw fail("NAME_TAKEN");
}

/** An entry's path as folders and a name that stay under the folder it is saved in. */
export function safeRelative(path: string): string[] {
  return path
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .map(safeName);
}

/** Every entry saved, folders kept, into a new folder in `destDir` named after the zip; the password is checked before anything is written. */
export async function extractZip(
  read: RangeRead,
  size: number,
  zipName: string,
  destDir: string,
  password: string | undefined,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
  onSaved?: (path: string) => void,
): Promise<{ path: string; saved: number; failed: number }> {
  const { records } = await readZipRecords(read, size);
  const locked = records.find((r) => !r.folder && r.encrypted && r.readable);
  if (locked) await checkZipPassword(read, locked, password);
  const stem = zipName.replace(/\.zip$/i, "") || "zip";
  let root = "";
  for (let n = 1; n <= TRIES && !root; n++) {
    const candidate = join(destDir, numbered(safeName(stem), n, true));
    root = await mkdir(candidate).then(
      () => candidate,
      (e: NodeJS.ErrnoException) => {
        if (e.code === "EEXIST") return "";
        throw e;
      },
    );
  }
  if (!root) throw fail("NAME_TAKEN");
  const files = records.filter((r) => !r.folder);
  const total = files.reduce((sum, r) => sum + r.compressedSize, 0);
  const used = new Set<string>();
  let done = 0;
  let saved = 0;
  let failed = 0;
  for (const record of records) {
    signal?.throwIfAborted();
    const parts = safeRelative(record.path);
    if (parts.length === 0) continue;
    try {
      if (record.folder) {
        await mkdir(join(root, ...parts), { recursive: true });
        continue;
      }
      const name = parts.pop()!;
      const folder = join(root, ...parts);
      await mkdir(folder, { recursive: true });
      let n = 1;
      while (used.has(join(folder, numbered(name, n, false)).toLowerCase())) n++;
      const path = join(folder, numbered(name, n, false));
      used.add(path.toLowerCase());
      await writeEntry(read, record, password, path, signal, (d) => progress?.(done + d, total));
      onSaved?.(path);
      saved++;
    } catch (e) {
      if (signal?.aborted) throw e;
      failed++;
    } finally {
      if (!record.folder) done += record.compressedSize;
    }
  }
  return { path: root, saved, failed };
}
