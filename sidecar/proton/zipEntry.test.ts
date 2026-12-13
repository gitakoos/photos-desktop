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

import { createHmac, pbkdf2Sync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bytesRead, listZip, readZipRecords, type RangeRead } from "./zipListing.ts";
import {
  extractZip,
  readZipEntry,
  safeRelative,
  saveZipEntry,
  zipRecordAt,
  ZIP_ENTRY_BROKEN,
  ZIP_ENTRY_MISSING,
  ZIP_ENTRY_TOO_LARGE,
  ZIP_ENTRY_UNSUPPORTED,
  ZIP_PASSWORD_NEEDED,
  ZIP_PASSWORD_WRONG,
} from "./zipEntry.ts";
import { WinZipCtr, ZipFileWriter } from "./zipWriter.ts";
import { InOrderCheck, openZipEntryStream, type HeldZip, type ZipEntryStream } from "./zipEntryStream.ts";

type Spec = {
  name: string;
  data?: string | Uint8Array;
  deflate?: boolean;
  method?: number;
  zipCrypto?: Uint8Array;
  descriptor?: boolean;
  aes?: { password: string; strength: 1 | 2 | 3; version: 1 | 2 };
  claimedSize?: number;
  tamper?: boolean;
};

const DOS_TIME = (10 << 11) | (20 << 5) | 15;
const DOS_DATE = ((2024 - 1980) << 9) | (3 << 5) | 15;

const le = (value: number, bytes: number) => {
  const out = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i++) out[i] = Math.floor(value / 2 ** (8 * i)) % 256;
  return out;
};
const bytesOf = (d: string | Uint8Array | undefined) => (typeof d === "string" ? Buffer.from(d, "utf8") : Buffer.from(d ?? []));

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crcByte = (crc: number, b: number) => (TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8)) >>> 0;

function zipCryptoEncrypt(password: Uint8Array, plain: Uint8Array, check: number): Buffer {
  let k0 = 0x12345678;
  let k1 = 0x23456789;
  let k2 = 0x34567890;
  const step = (b: number) => {
    k0 = crcByte(k0, b);
    k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    k2 = crcByte(k2, k1 >>> 24);
  };
  for (const b of password) step(b);
  const input = Buffer.concat([Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, check]), plain]);
  const out = Buffer.alloc(input.length);
  for (let i = 0; i < input.length; i++) {
    const t = (k2 | 2) & 0xffff;
    out[i] = input[i] ^ (((t * (t ^ 1)) >>> 8) & 0xff);
    step(input[i]);
  }
  return out;
}

function aesEncrypt(spec: NonNullable<Spec["aes"]>, packed: Uint8Array, tamper: boolean): Buffer {
  const keyLength = 8 + 8 * spec.strength;
  const salt = Buffer.alloc(keyLength / 2, 7);
  const keys = pbkdf2Sync(Buffer.from(spec.password, "utf8"), salt, 1000, keyLength * 2 + 2, "sha1");
  const body = new WinZipCtr(keys.subarray(0, keyLength)).update(packed);
  const mac = createHmac("sha1", keys.subarray(keyLength, keyLength * 2)).update(body).digest().subarray(0, 10);
  if (tamper && body.length > 0) body[0] ^= 1;
  return Buffer.concat([salt, keys.subarray(keyLength * 2), body, mac]);
}

/** A zip built by hand, with each entry packed and locked as its spec says. */
function makeZip(specs: Spec[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const spec of specs) {
    const name = Buffer.from(spec.name, "utf8");
    const plain = bytesOf(spec.data);
    const crc = crc32(plain);
    const inner = spec.method ?? (spec.deflate ? 8 : 0);
    let packed: Buffer = inner === 8 ? deflateRawSync(plain) : plain;
    let flags = 0x800;
    let method = inner;
    let extra = Buffer.alloc(0);
    if (spec.zipCrypto) {
      flags |= 1 | (spec.descriptor ? 8 : 0);
      packed = zipCryptoEncrypt(spec.zipCrypto, packed, spec.descriptor ? (DOS_TIME >> 8) & 0xff : (crc >>> 24) & 0xff);
    }
    if (spec.aes) {
      flags |= 1;
      method = 99;
      packed = aesEncrypt(spec.aes, packed, !!spec.tamper);
      extra = Buffer.concat([le(0x9901, 2), le(7, 2), le(spec.aes.version, 2), Buffer.from("AE"), le(spec.aes.strength, 1), le(inner, 2)]);
    } else if (spec.tamper) {
      packed = Buffer.from(packed);
      packed[packed.length - 1] ^= 1;
    }
    const storedCrc = spec.aes?.version === 2 ? 0 : crc;
    const size = spec.claimedSize ?? plain.length;
    const local = Buffer.concat([
      le(0x04034b50, 4), le(20, 2), le(flags, 2), le(method, 2), le(DOS_TIME, 2), le(DOS_DATE, 2),
      le(spec.descriptor ? 0 : storedCrc, 4), le(spec.descriptor ? 0 : packed.length, 4), le(spec.descriptor ? 0 : size, 4),
      le(name.length, 2), le(extra.length, 2), name, extra, packed,
    ]);
    central.push(
      Buffer.concat([
        le(0x02014b50, 4), le(20, 2), le(20, 2), le(flags, 2), le(method, 2), le(DOS_TIME, 2), le(DOS_DATE, 2), le(storedCrc, 4),
        le(packed.length, 4), le(size, 4), le(name.length, 2), le(extra.length, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4),
        le(offset, 4), name, extra,
      ]),
    );
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.concat([
    le(0x06054b50, 4), le(0, 2), le(0, 2), le(specs.length, 2), le(specs.length, 2), le(directory.length, 4), le(offset, 4), le(0, 2),
  ]);
  return Buffer.concat([...locals, directory, end]);
}

async function readEntry(zip: Uint8Array, index: number, password?: string, cap = 1 << 30): Promise<string> {
  const read = bytesRead(zip);
  const record = await zipRecordAt(read, zip.length, index);
  return (await readZipEntry(read, record, password, cap)).toString("utf8");
}

const TEXT = "Photos for Proton ".repeat(500);

describe("opening a file of a zip", () => {
  it("unpacks a stored file and a deflated one", async () => {
    const zip = makeZip([{ name: "a.txt", data: "hello" }, { name: "b.txt", data: TEXT, deflate: true }]);
    expect(await readEntry(zip, 0)).toBe("hello");
    expect(await readEntry(zip, 1)).toBe(TEXT);
  });

  it("unpacks a ZipCrypto file with its password and refuses a wrong one or none", async () => {
    const zip = makeZip([{ name: "a.txt", data: TEXT, deflate: true, zipCrypto: Buffer.from("secret") }]);
    expect(await readEntry(zip, 0, "secret")).toBe(TEXT);
    await expect(readEntry(zip, 0, "wrong")).rejects.toThrow(ZIP_PASSWORD_WRONG);
    await expect(readEntry(zip, 0)).rejects.toThrow(ZIP_PASSWORD_NEEDED);
  });

  it("checks a ZipCrypto file written with a data descriptor against its time", async () => {
    const zip = makeZip([{ name: "a.txt", data: "streamed", zipCrypto: Buffer.from("pw"), descriptor: true }]);
    expect(await readEntry(zip, 0, "pw")).toBe("streamed");
  });

  it("takes an accented ZipCrypto password typed in the old single-byte form", async () => {
    const zip = makeZip([{ name: "a.txt", data: "régi", zipCrypto: Buffer.from("jelszó", "latin1") }]);
    expect(await readEntry(zip, 0, "jelszó")).toBe("régi");
  });

  it("unpacks WinZip AES-128 deflated (AE-1) and AES-192 stored (AE-2) files and refuses a wrong password", async () => {
    const zip = makeZip([
      { name: "a.txt", data: TEXT, deflate: true, aes: { password: "pässwört", strength: 1, version: 1 } },
      { name: "b.txt", data: "two", aes: { password: "x", strength: 2, version: 2 } },
    ]);
    expect(await readEntry(zip, 0, "pässwört")).toBe(TEXT);
    expect(await readEntry(zip, 1, "x")).toBe("two");
    await expect(readEntry(zip, 0, "passwort")).rejects.toThrow(ZIP_PASSWORD_WRONG);
  });

  it("refuses an AES file whose data was changed", async () => {
    const zip = makeZip([{ name: "a.txt", data: TEXT, aes: { password: "pw", strength: 3, version: 2 }, tamper: true }]);
    await expect(readEntry(zip, 0, "pw")).rejects.toThrow(ZIP_ENTRY_BROKEN);
  });

  it("refuses an open file whose bytes do not match its CRC", async () => {
    const zip = makeZip([{ name: "a.txt", data: "hello", tamper: true }]);
    await expect(readEntry(zip, 0)).rejects.toThrow(ZIP_ENTRY_BROKEN);
  });

  it("refuses a file larger than the cap before reading any of it", async () => {
    const zip = makeZip([{ name: "a.txt", data: TEXT }]);
    await expect(readEntry(zip, 0, undefined, 100)).rejects.toThrow(ZIP_ENTRY_TOO_LARGE);
  });

  it("stops a file that unpacks to more than its directory claims", async () => {
    const zip = makeZip([{ name: "bomb.bin", data: new Uint8Array(4 * 1024 * 1024), deflate: true, claimedSize: 100 }]);
    await expect(readEntry(zip, 0)).rejects.toThrow(ZIP_ENTRY_BROKEN);
  });

  it("marks a file packed another way as unreadable and refuses to open it", async () => {
    const zip = makeZip([{ name: "a.bz2", data: "x", method: 12 }]);
    expect((await listZip(bytesRead(zip), zip.length)).entries[0]).toMatchObject({ readable: false, encrypted: false });
    await expect(readEntry(zip, 0)).rejects.toThrow(ZIP_ENTRY_UNSUPPORTED);
  });

  it("lists a locked file as encrypted and readable", async () => {
    const zip = makeZip([{ name: "a.txt", data: "x", aes: { password: "p", strength: 3, version: 2 } }]);
    expect((await listZip(bytesRead(zip), zip.length)).entries[0]).toMatchObject({ readable: true, encrypted: true });
  });

  it("refuses a folder or a place past the listing", async () => {
    const zip = makeZip([{ name: "dir/" }]);
    await expect(readEntry(zip, 0)).rejects.toThrow(ZIP_ENTRY_MISSING);
    await expect(readEntry(zip, 5)).rejects.toThrow(ZIP_ENTRY_MISSING);
  });

  it("reads the end, the directory and the file asked for, not the large file before it", async () => {
    const big = new Uint8Array(3 * 1024 * 1024).fill(1);
    const zip = makeZip([{ name: "big.bin", data: big }, { name: "small.txt", data: "small" }]);
    const ranges: [number, number][] = [];
    const inner = bytesRead(zip);
    const read: RangeRead = (offset, length) => {
      ranges.push([offset, length]);
      return inner(offset, length);
    };
    const record = await zipRecordAt(read, zip.length, 1);
    expect((await readZipEntry(read, record, undefined, 1 << 20)).toString()).toBe("small");
    expect(ranges.reduce((sum, [, length]) => sum + length, 0)).toBeLessThan(100 * 1024);
  });
});

describe("a zip made by the app's own ZIP save", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pfp-zip-entry-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("opens with the password it was saved with, AES-256", async () => {
    const path = join(dir, "saved.zip");
    const writer = await ZipFileWriter.create(path, { password: "Tr0ub4dor" });
    await writer.add("photo.jpg", new Date(2024, 0, 1), 4, async (write) => write(Buffer.from("JPEG")));
    await writer.finish();
    const zip = readFileSync(path);
    expect(await readEntry(zip, 0, "Tr0ub4dor")).toBe("JPEG");
    await expect(readEntry(zip, 0, "tr0ub4dor")).rejects.toThrow(ZIP_PASSWORD_WRONG);
  });
});

describe("saving out of a zip", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pfp-zip-entry-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("saves one file under its own name, a second time beside it", async () => {
    const zip = makeZip([{ name: "docs/report.txt", data: "body" }]);
    const read = bytesRead(zip);
    const record = await zipRecordAt(read, zip.length, 0);
    const first = await saveZipEntry(read, record, undefined, dir);
    const second = await saveZipEntry(read, record, undefined, dir);
    expect(first).toEqual({ path: join(dir, "report.txt"), saved: 1, failed: 0 });
    expect(second.path).toBe(join(dir, "report (2).txt"));
    expect(readFileSync(second.path, "utf8")).toBe("body");
  });

  it("writes nothing when the password is wrong", async () => {
    const zip = makeZip([{ name: "a.txt", data: "x", aes: { password: "p", strength: 3, version: 2 } }]);
    const read = bytesRead(zip);
    await expect(saveZipEntry(read, await zipRecordAt(read, zip.length, 0), "q", dir)).rejects.toThrow(ZIP_PASSWORD_WRONG);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("saves every file into a folder named after the zip, folders kept, nothing outside it", async () => {
    const zip = makeZip([
      { name: "album/" },
      { name: "album/a.txt", data: "a" },
      { name: "../escape.txt", data: "e" },
      { name: "C:/Windows/x.txt", data: "w" },
      { name: "album/A.txt", data: "A" },
    ]);
    const marked: string[] = [];
    const result = await extractZip(bytesRead(zip), zip.length, "Holiday.zip", dir, undefined, undefined, undefined, (p) => marked.push(p));
    const root = join(dir, "Holiday");
    expect(result).toEqual({ path: root, saved: 4, failed: 0 });
    expect(readFileSync(join(root, "album", "a.txt"), "utf8")).toBe("a");
    expect(readFileSync(join(root, "escape.txt"), "utf8")).toBe("e");
    expect(readFileSync(join(root, "C_", "Windows", "x.txt"), "utf8")).toBe("w");
    expect(readFileSync(join(root, "album", "A (2).txt"), "utf8")).toBe("A");
    expect(readdirSync(dir)).toEqual(["Holiday"]);
    expect(marked).toHaveLength(4);
  });

  it("asks for the password, and checks it, before making the folder", async () => {
    const zip = makeZip([{ name: "a.txt", data: "x", zipCrypto: Buffer.from("pw") }]);
    await expect(extractZip(bytesRead(zip), zip.length, "z.zip", dir, undefined)).rejects.toThrow(ZIP_PASSWORD_NEEDED);
    await expect(extractZip(bytesRead(zip), zip.length, "z.zip", dir, "nope")).rejects.toThrow(ZIP_PASSWORD_WRONG);
    expect(readdirSync(dir)).toEqual([]);
    expect((await extractZip(bytesRead(zip), zip.length, "z.zip", dir, "pw")).saved).toBe(1);
  });

  it("counts a file it cannot unpack as failed and leaves nothing of it", async () => {
    const zip = makeZip([{ name: "ok.txt", data: "ok" }, { name: "bad.txt", data: "bad", tamper: true }]);
    const result = await extractZip(bytesRead(zip), zip.length, "z.zip", dir, undefined);
    expect(result).toMatchObject({ saved: 1, failed: 1 });
    expect(existsSync(join(dir, "z", "bad.txt"))).toBe(false);
  });

  it("names a second folder of the same zip with a number", async () => {
    const zip = makeZip([{ name: "a.txt", data: "a" }]);
    writeFileSync(join(dir, "z"), "a file in the way");
    expect((await extractZip(bytesRead(zip), zip.length, "z.zip", dir, undefined)).path).toBe(join(dir, "z (2)"));
  });
});

describe("the place of a file saved out of a zip", () => {
  it("drops empty, current and parent parts and makes each part a safe name", () => {
    expect(safeRelative("a/./b/../c:d.txt")).toEqual(["a", "b", "c_d.txt"]);
    expect(safeRelative("/")).toEqual([]);
  });
});

describe("the records behind the listing", () => {
  it("knows where each file's local header starts", async () => {
    const zip = makeZip([{ name: "a.txt", data: "aaa" }, { name: "b.txt", data: "b" }]);
    const { records } = await readZipRecords(bytesRead(zip), zip.length);
    expect(records.map((r) => r.localOffset)).toEqual([0, 30 + 5 + 3]);
  });
});

const LARGE = Buffer.from(Array.from({ length: 3 * 1024 * 1024 + 517 }, (_, i) => (i * 7 + (i >> 9)) % 251));

function held(zip: Uint8Array): HeldZip & { closed: () => boolean } {
  let closed = false;
  return { read: bytesRead(zip), size: zip.length, close: () => (closed = true), refused: () => false, closed: () => closed };
}

async function openLarge(spec: Omit<Spec, "name" | "data">, password?: string): Promise<ZipEntryStream> {
  const zip = makeZip([{ name: "movie.mp4", data: LARGE, ...spec }]);
  const record = await zipRecordAt(bytesRead(zip), zip.length, 0);
  return openZipEntryStream(held(zip), record, password);
}

async function rangeOf(entry: ZipEntryStream, at: number, length: number): Promise<Buffer> {
  await entry.stream.seek(at);
  const parts: Uint8Array[] = [];
  let got = 0;
  while (got < length) {
    const { value, done } = await entry.stream.read(length - got);
    if (done) break;
    parts.push(value);
    got += value.length;
  }
  return Buffer.concat(parts);
}

async function readAllInOrder(entry: ZipEntryStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (let at = 0; at < entry.size; at += 1 << 20) parts.push(await rangeOf(entry, at, Math.min(1 << 20, entry.size - at)));
  return Buffer.concat(parts);
}

describe("a file of a zip read from any place", () => {
  it("reads a stored entry at any offset straight from the zip", async () => {
    const entry = await openLarge({});

    expect(entry.direct).toBe(true);
    expect(await rangeOf(entry, 2_000_003, 70_000)).toEqual(LARGE.subarray(2_000_003, 2_070_003));
    expect(await rangeOf(entry, 5, 11)).toEqual(LARGE.subarray(5, 16));
  });

  it("decrypts a stored AES entry from any byte, not only a block start", async () => {
    const entry = await openLarge({ aes: { password: "pw", strength: 3, version: 2 } }, "pw");

    expect(entry.direct).toBe(true);
    expect(await rangeOf(entry, 1_048_589, 33)).toEqual(LARGE.subarray(1_048_589, 1_048_622));
    expect(await rangeOf(entry, 3, 29)).toEqual(LARGE.subarray(3, 32));
  });

  it("checks a stored AES entry's code once all of it was read, and keeps playing a good one", async () => {
    const entry = await openLarge({ aes: { password: "pw", strength: 1, version: 2 } }, "pw");

    expect(await readAllInOrder(entry)).toEqual(LARGE);
    await new Promise((r) => setTimeout(r, 0));
    expect(entry.refused()).toBe(false);
  });

  it("refuses a stored AES entry whose code does not match once all of it was read", async () => {
    const entry = await openLarge({ aes: { password: "pw", strength: 3, version: 2 }, tamper: true }, "pw");

    await readAllInOrder(entry);
    await new Promise((r) => setTimeout(r, 0));

    expect(entry.refused()).toBe(true);
    await expect(rangeOf(entry, 0, 10)).rejects.toThrow(ZIP_ENTRY_BROKEN);
  });

  it("refuses a stored entry whose CRC does not match once all of it was read", async () => {
    const entry = await openLarge({ tamper: true });

    await readAllInOrder(entry);
    await new Promise((r) => setTimeout(r, 0));

    expect(entry.refused()).toBe(true);
  });

  it("decodes a deflated entry forward, and again from the start for a place behind", async () => {
    const entry = await openLarge({ deflate: true });

    expect(entry.direct).toBe(false);
    expect(await rangeOf(entry, 2_500_000, 4096)).toEqual(LARGE.subarray(2_500_000, 2_504_096));
    expect(await rangeOf(entry, 100, 50)).toEqual(LARGE.subarray(100, 150));
    expect(await rangeOf(entry, 2_600_000, 10)).toEqual(LARGE.subarray(2_600_000, 2_600_010));
    expect(await rangeOf(entry, LARGE.length - 7, 7)).toEqual(LARGE.subarray(LARGE.length - 7));
  });

  it("decodes a stored ZipCrypto entry in order, as its keys follow each byte", async () => {
    const entry = await openLarge({ zipCrypto: Buffer.from("pw") }, "pw");

    expect(entry.direct).toBe(false);
    expect(await rangeOf(entry, 1_500_000, 100)).toEqual(LARGE.subarray(1_500_000, 1_500_100));
    expect(await rangeOf(entry, 0, 100)).toEqual(LARGE.subarray(0, 100));
  });

  it("refuses a deflated entry that does not decode to its CRC once it is read to the end", async () => {
    const entry = await openLarge({ deflate: true, aes: { password: "pw", strength: 3, version: 1 }, tamper: true }, "pw");

    await expect(readAllInOrder(entry)).rejects.toThrow(ZIP_ENTRY_BROKEN);
    expect(entry.refused()).toBe(true);
  });

  it("asks for the password before anything is read", async () => {
    await expect(openLarge({ aes: { password: "pw", strength: 3, version: 2 } })).rejects.toThrow(ZIP_PASSWORD_NEEDED);
    await expect(openLarge({ aes: { password: "pw", strength: 3, version: 2 } }, "nope")).rejects.toThrow(ZIP_PASSWORD_WRONG);
  });

  it("lets go of the zip when the entry is closed", async () => {
    const zip = makeZip([{ name: "a.mp4", data: LARGE, deflate: true }]);
    const holding = held(zip);
    const entry = await openZipEntryStream(holding, await zipRecordAt(holding.read, zip.length, 0), undefined);
    await rangeOf(entry, 10, 10);

    entry.close();

    expect(holding.closed()).toBe(true);
  });
});

describe("an in-order check fed out of order", () => {
  it("takes pieces that arrived early once the gap before them is read", async () => {
    const seen: string[] = [];
    let finished = 0;
    const check = new InOrderCheck(9, (b) => seen.push(Buffer.from(b).toString()), async () => void finished++, () => {});

    check.feed(6, Buffer.from("ghi"));
    check.feed(3, Buffer.from("def"));
    check.feed(0, Buffer.from("abc"));

    expect(seen).toEqual(["abc", "def", "ghi"]);
    expect(check.checked()).toBe(9);
    expect(finished).toBe(1);
  });

  it("takes only the new part of a piece that overlaps what it checked", () => {
    const seen: string[] = [];
    const check = new InOrderCheck(6, (b) => seen.push(Buffer.from(b).toString()), async () => {}, () => {});

    check.feed(0, Buffer.from("abcd"));
    check.feed(2, Buffer.from("cdef"));

    expect(seen).toEqual(["abcd", "ef"]);
  });

  it("says so when the check at the end fails", async () => {
    let failed = false;
    const check = new InOrderCheck(1, () => {}, async () => Promise.reject(new Error("bad")), () => (failed = true));

    check.feed(0, Buffer.from("a"));
    await new Promise((r) => setTimeout(r, 0));

    expect(failed).toBe(true);
  });
});

describe("WinZip's counter from a place in the entry", () => {
  it("gives the same bytes as the counter run from the start", () => {
    const key = Buffer.alloc(32, 9);
    const plain = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    const whole = new WinZipCtr(key).update(plain);

    expect(new WinZipCtr(key, 37).update(plain.subarray(37, 500))).toEqual(whole.subarray(37, 500));
    expect(new WinZipCtr(key, 48).update(plain.subarray(48))).toEqual(whole.subarray(48));
  });
});
