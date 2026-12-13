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

import { createCipheriv, createHmac, pbkdf2Sync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import yauzl from "yauzl";

import { dosDateTime, ZipFileWriter } from "./zipWriter.ts";

type Read = { name: string; method: number; flags: number; crc: number; modified: Date; extra: number[]; raw: Buffer };

function readZip(path: string): Promise<Read[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, decodeStrings: true }, (err, zip) => {
      if (err || !zip) return reject(err);
      const out: Read[] = [];
      zip.on("error", reject);
      zip.on("end", () => resolve(out));
      zip.on("entry", (entry: yauzl.Entry) => {
        const encrypted = (entry.generalPurposeBitFlag & 1) === 1;
        const options = encrypted ? { decodeFileData: false } : {};
        zip.openReadStream(entry, options, (e, stream) => {
          if (e || !stream) return reject(e);
          const chunks: Buffer[] = [];
          stream.on("data", (c: Buffer) => chunks.push(c));
          stream.on("end", () => {
            out.push({
              name: entry.fileName,
              method: entry.compressionMethod,
              flags: entry.generalPurposeBitFlag,
              crc: entry.crc32,
              modified: entry.getLastModDate(),
              extra: entry.extraFields.map((f) => f.id),
              raw: Buffer.concat(chunks),
            });
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

/** An independent AE-2 reader: checks the verifier and the MAC, then decrypts with a block-by-block counter. */
function decryptAe2(raw: Buffer, password: string): Buffer {
  const salt = raw.subarray(0, 16);
  const verifier = raw.subarray(16, 18);
  const data = raw.subarray(18, raw.length - 10);
  const mac = raw.subarray(raw.length - 10);
  const keys = pbkdf2Sync(password, salt, 1000, 66, "sha1");
  if (!keys.subarray(64).equals(verifier)) throw new Error("wrong password");
  if (!createHmac("sha1", keys.subarray(32, 64)).update(data).digest().subarray(0, 10).equals(mac)) throw new Error("bad mac");
  const out = Buffer.alloc(data.length);
  for (let block = 0; block * 16 < data.length; block++) {
    const counter = Buffer.alloc(16);
    counter.writeUInt32LE(block + 1, 0);
    const cipher = createCipheriv("aes-256-ecb", keys.subarray(0, 32), null).setAutoPadding(false);
    const pad = cipher.update(counter);
    for (let i = 0; i < 16 && block * 16 + i < data.length; i++) out[block * 16 + i] = data[block * 16 + i] ^ pad[i];
  }
  return out;
}

const bytes = (length: number, seed: number) => Buffer.from(Array.from({ length }, (_, i) => (i * 31 + seed) % 256));

async function fillIn(write: (chunk: Uint8Array) => Promise<void>, data: Buffer, sizes: number[]) {
  let at = 0;
  for (let i = 0; at < data.length; i++) {
    const n = sizes[i % sizes.length];
    await write(data.subarray(at, at + n));
    at += n;
  }
}

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pfp-zip-writer-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("ZipFileWriter", () => {
  it("writes a plain ZIP that another reader opens with the same names, bytes, CRC and dates", async () => {
    const path = join(dir, "plain.zip");
    const first = bytes(5000, 1);
    const second = bytes(3, 2);
    const zip = await ZipFileWriter.create(path);
    await zip.add("Kép ő.jpg", new Date(2024, 2, 15, 10, 20, 30), first.length, (write) => fillIn(write, first, [7, 1000]));
    await zip.add("b.mp4", new Date(2023, 0, 1, 0, 0, 0), second.length, (write) => write(second));
    await zip.finish();

    const read = await readZip(path);

    expect(read.map((e) => e.name)).toEqual(["Kép ő.jpg", "b.mp4"]);
    expect(read[0].raw.equals(first)).toBe(true);
    expect(read[1].raw.equals(second)).toBe(true);
    expect(read[0].crc).toBe(crc32(first));
    expect(read[0].method).toBe(0);
    expect(read[0].flags & 0x800).toBe(0x800);
    expect(read[0].modified.getTime()).toBe(new Date(2024, 2, 15, 10, 20, 30).getTime());
  });

  it("encrypts every entry as WinZip AES-256 AE-2 that opens with the password", async () => {
    const path = join(dir, "locked.zip");
    const data = bytes(70_001, 3);
    const zip = await ZipFileWriter.create(path, { password: "jelszó 123" });
    await zip.add("a.jpg", new Date(2024, 0, 1), data.length, (write) => fillIn(write, data, [7, 33, 1000, 65_536]));
    await zip.finish();

    const [entry] = await readZip(path);

    expect(entry.method).toBe(99);
    expect(entry.flags & 1).toBe(1);
    expect(entry.crc).toBe(0);
    expect(entry.extra).toContain(0x9901);
    expect(entry.raw.length).toBe(data.length + 28);
    expect(decryptAe2(entry.raw, "jelszó 123").equals(data)).toBe(true);
  });

  it("does not open an encrypted entry with a wrong password", async () => {
    const path = join(dir, "locked.zip");
    const zip = await ZipFileWriter.create(path, { password: "right" });
    await zip.add("a.jpg", new Date(2024, 0, 1), 100, (write) => write(bytes(100, 4)));
    await zip.finish();

    const [entry] = await readZip(path);

    expect(() => decryptAe2(entry.raw, "wrong")).toThrow();
  });

  it("never leaves the plain bytes in an encrypted file", async () => {
    const path = join(dir, "locked.zip");
    const data = Buffer.from("a very recognisable plain photo payload ".repeat(50));
    const zip = await ZipFileWriter.create(path, { password: "pw" });
    await zip.add("a.jpg", new Date(2024, 0, 1), data.length, (write) => write(data));
    await zip.finish();

    expect(readFileSync(path).includes(Buffer.from("recognisable plain photo"))).toBe(false);
  });

  it("writes ZIP64 sizes, offsets and end records past the limit, and they read back", async () => {
    const path = join(dir, "big.zip");
    const data = bytes(300, 5);
    const zip = await ZipFileWriter.create(path, { zip64Limit: 100 });
    await zip.add("a.jpg", new Date(2024, 0, 1), 0, (write) => write(data));
    await zip.add("b.jpg", new Date(2024, 0, 1), 0, (write) => write(data));
    await zip.finish();

    const read = await readZip(path);
    const file = readFileSync(path);

    expect(read.map((e) => e.raw.equals(data))).toEqual([true, true]);
    expect(read[1].extra).toContain(0x0001);
    expect(file.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(true);
    expect(file.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07]))).toBe(true);
  });

  it("gives an entry of unknown size ZIP64 room in its local header and still reads back", async () => {
    const path = join(dir, "unknown.zip");
    const data = bytes(10, 6);
    const zip = await ZipFileWriter.create(path, { password: "pw" });
    await zip.add("a.jpg", new Date(2024, 0, 1), 0, (write) => write(data));
    await zip.finish();

    const [entry] = await readZip(path);

    expect(entry.extra).toEqual([0x0001, 0x9901]);
    expect(decryptAe2(entry.raw, "pw").equals(data)).toBe(true);
  });

  it("cuts a failed entry off the file and keeps the others whole", async () => {
    const path = join(dir, "partial.zip");
    const zip = await ZipFileWriter.create(path);
    await zip.add("a.jpg", new Date(2024, 0, 1), 4, (write) => write(bytes(4, 7)));
    await expect(
      zip.add("b.jpg", new Date(2024, 0, 1), 5000, async (write) => {
        await write(bytes(2000, 8));
        throw new Error("download failed");
      }),
    ).rejects.toThrow("download failed");
    await zip.add("c.jpg", new Date(2024, 0, 1), 4, (write) => write(bytes(4, 9)));
    await zip.finish();

    const read = await readZip(path);

    expect(read.map((e) => e.name)).toEqual(["a.jpg", "c.jpg"]);
    expect(read[1].raw.equals(bytes(4, 9))).toBe(true);
  });

  it("deletes its file when discarded", async () => {
    const path = join(dir, "gone.zip");
    const zip = await ZipFileWriter.create(path);
    await zip.add("a.jpg", new Date(2024, 0, 1), 4, (write) => write(bytes(4, 1)));

    await zip.discard();

    expect(existsSync(path)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("leaves an existing file whole when a save over it is discarded", async () => {
    const path = join(dir, "kept.zip");
    writeFileSync(path, "old");
    const zip = await ZipFileWriter.create(path);
    await zip.add("a.jpg", new Date(2024, 0, 1), 4, (write) => write(bytes(4, 1)));

    await zip.discard();

    expect(readFileSync(path, "utf8")).toBe("old");
    expect(readdirSync(dir)).toEqual(["kept.zip"]);
  });

  it("replaces an existing file only when the save finishes", async () => {
    const path = join(dir, "new.zip");
    writeFileSync(path, "old");
    const zip = await ZipFileWriter.create(path);
    await zip.add("a.jpg", new Date(2024, 0, 1), 4, (write) => write(bytes(4, 1)));
    expect(readFileSync(path, "utf8")).toBe("old");

    await zip.finish();

    expect((await readZip(path)).map((e) => e.name)).toEqual(["a.jpg"]);
    expect(readdirSync(dir)).toEqual(["new.zip"]);
  });
});

describe("dosDateTime", () => {
  it("clamps a date before 1980 to the first day DOS can hold", () => {
    expect(dosDateTime(new Date(1975, 5, 1))).toEqual({ time: 0, date: (1 << 5) | 1 });
  });

  it("packs a date and time to two-second steps", () => {
    expect(dosDateTime(new Date(2024, 2, 15, 10, 20, 31))).toEqual({
      time: (10 << 11) | (20 << 5) | 15,
      date: (44 << 9) | (3 << 5) | 15,
    });
  });
});
