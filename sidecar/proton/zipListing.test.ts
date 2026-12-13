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

import { describe, expect, it } from "vitest";
import { bytesRead, listZip, NOT_A_ZIP, ZIP_ENTRY_CAP, type RangeRead } from "./zipListing.ts";

type Stored = { name: string; data?: string; utf8?: boolean; extra?: Uint8Array; size?: number; compressed?: number; zip64?: boolean };

const le = (value: number, bytes: number) => {
  const out = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) out[i] = Math.floor(value / 2 ** (8 * i)) % 256;
  return out;
};
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const text = (s: string) => new TextEncoder().encode(s);
const latin = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

/** 2024-03-15 10:20:30 as a DOS date and time. */
const DOS_DATE = ((2024 - 1980) << 9) | (3 << 5) | 15;
const DOS_TIME = (10 << 11) | (20 << 5) | 15;

/** A stored (uncompressed) zip of `files`, with an optional comment, Zip64 records when asked. */
function makeZip(files: Stored[], comment = "", zip64 = false): Uint8Array {
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = f.utf8 === false ? latin(f.name) : text(f.name);
    const data = text(f.data ?? "");
    const extra = f.extra ?? new Uint8Array(0);
    const flags = f.utf8 ? 0x800 : 0;
    const local = join(le(0x04034b50, 4), le(20, 2), le(flags, 2), le(0, 2), le(DOS_TIME, 2), le(DOS_DATE, 2), le(0, 4), le(data.length, 4), le(data.length, 4), le(name.length, 2), le(0, 2), name, data);
    central.push(
      join(
        le(0x02014b50, 4), le(20, 2), le(20, 2), le(flags, 2), le(0, 2), le(DOS_TIME, 2), le(DOS_DATE, 2), le(0, 4),
        le(f.compressed ?? data.length, 4), le(f.size ?? data.length, 4), le(name.length, 2), le(extra.length, 2), le(0, 2),
        le(0, 2), le(0, 2), le(0, 4), le(offset, 4), name, extra,
      ),
    );
    locals.push(local);
    offset += local.length;
  }
  const directory = join(...central);
  const records: Uint8Array[] = [];
  if (zip64) {
    const at = offset + directory.length;
    records.push(
      join(le(0x06064b50, 4), le(44, 8), le(45, 2), le(45, 2), le(0, 4), le(0, 4), le(files.length, 8), le(files.length, 8), le(directory.length, 8), le(offset, 8)),
      join(le(0x07064b50, 4), le(0, 4), le(at, 8), le(1, 4)),
    );
  }
  const c = text(comment);
  const end = join(
    le(0x06054b50, 4), le(0, 2), le(0, 2), le(zip64 ? 0xffff : files.length, 2), le(zip64 ? 0xffff : files.length, 2),
    le(zip64 ? 0xffffffff : directory.length, 4), le(zip64 ? 0xffffffff : offset, 4), le(c.length, 2), c,
  );
  return join(...locals, directory, ...records, end);
}

const list = (zip: Uint8Array) => listZip(bytesRead(zip), zip.length);

describe("listing a zip", () => {
  it("lists each entry's path, size and date, folders marked, in the zip's order", async () => {
    const zip = makeZip([{ name: "docs/" }, { name: "docs/notes.txt", data: "hello" }, { name: "Árvíztűrő.md", data: "ab", utf8: true }]);
    expect(await list(zip)).toEqual({
      entries: [
        { path: "docs/", size: 0, compressedSize: 0, modifiedMs: new Date(2024, 2, 15, 10, 20, 30).getTime(), folder: true, encrypted: false, readable: true },
        { path: "docs/notes.txt", size: 5, compressedSize: 5, modifiedMs: new Date(2024, 2, 15, 10, 20, 30).getTime(), folder: false, encrypted: false, readable: true },
        { path: "Árvíztűrő.md", size: 2, compressedSize: 2, modifiedMs: new Date(2024, 2, 15, 10, 20, 30).getTime(), folder: false, encrypted: false, readable: true },
      ],
      total: 3,
      truncated: false,
    });
  });

  it("finds the directory behind a comment at the end", async () => {
    const zip = makeZip([{ name: "a.txt", data: "x" }], "made by hand");
    expect((await list(zip)).entries.map((e) => e.path)).toEqual(["a.txt"]);
  });

  it("reads an old single-byte name as such, and a Windows path with forward slashes", async () => {
    const zip = makeZip([{ name: "caf\u00e9.txt", utf8: false }, { name: "dir\\file.txt" }]);
    expect((await list(zip)).entries.map((e) => e.path)).toEqual(["café.txt", "dir/file.txt"]);
  });

  it("takes the Unicode path and the Unix time from the extra fields over the stored ones", async () => {
    const name = text("Ünnep.txt");
    const unicode = join(le(0x7075, 2), le(5 + name.length, 2), Uint8Array.of(1), le(0, 4), name);
    const stamp = join(le(0x5455, 2), le(5, 2), Uint8Array.of(1), le(1_700_000_000, 4));
    const zip = makeZip([{ name: "?nnep.txt", utf8: false, extra: join(unicode, stamp) }]);
    expect((await list(zip)).entries[0]).toMatchObject({ path: "Ünnep.txt", modifiedMs: 1_700_000_000_000 });
  });

  it("reads Zip64 sizes and the Zip64 end record", async () => {
    const wide = join(le(0x0001, 2), le(16, 2), le(6_000_000_000, 8), le(5_000_000_000, 8));
    const zip = makeZip([{ name: "big.iso", size: 0xffffffff, compressed: 0xffffffff, extra: wide }], "", true);
    expect(await list(zip)).toEqual({
      entries: [{ path: "big.iso", size: 6_000_000_000, compressedSize: 5_000_000_000, modifiedMs: new Date(2024, 2, 15, 10, 20, 30).getTime(), folder: false, encrypted: false, readable: true }],
      total: 1,
      truncated: false,
    });
  });

  it("drops control characters from a path", async () => {
    const zip = makeZip([{ name: "evil\u0007\u001b[2Jname.txt" }]);
    expect((await list(zip)).entries[0].path).toBe("evil[2Jname.txt");
  });

  it("drops the direction and invisible marks that could make a name read as another", async () => {
    const zip = makeZip([{ name: "invoice‮fdp.exe", utf8: true }, { name: "a⁦b⁩‎c‏​d\u0085.txt", utf8: true }]);
    expect((await list(zip)).entries.map((e) => e.path)).toEqual(["invoicefdp.exe", "abcd.txt"]);
  });

  it(`stops at ${ZIP_ENTRY_CAP} entries and says there were more`, async () => {
    const zip = makeZip(Array.from({ length: ZIP_ENTRY_CAP + 1 }, (_, i) => ({ name: `f${i}` })));
    const listing = await list(zip);
    expect(listing.entries).toHaveLength(ZIP_ENTRY_CAP);
    expect(listing.total).toBe(ZIP_ENTRY_CAP + 1);
    expect(listing.truncated).toBe(true);
  });

  it("reads the end and the directory only, never an entry's data", async () => {
    const big = "x".repeat(200_000);
    const zip = makeZip([{ name: "a.bin", data: big }, { name: "b.bin", data: big }]);
    const ranges: [number, number][] = [];
    const read: RangeRead = async (offset, length) => {
      ranges.push([offset, length]);
      return zip.subarray(offset, offset + length);
    };
    await listZip(read, zip.length);
    const touched = ranges.reduce((n, [, length]) => n + length, 0);
    expect(touched).toBeLessThan(70_000);
  });

  it("an empty zip has no entries", async () => {
    expect(await list(makeZip([]))).toEqual({ entries: [], total: 0, truncated: false });
  });

  it("refuses a file that is not a zip, a short one, and one whose directory runs past its end", async () => {
    await expect(list(text("just some text, no zip in here at all"))).rejects.toThrow(NOT_A_ZIP);
    await expect(list(new Uint8Array(4))).rejects.toThrow(NOT_A_ZIP);
    const zip = makeZip([{ name: "a.txt", data: "x" }]);
    const broken = zip.slice();
    broken.set(le(0x7fffffff, 4), broken.length - 6);
    await expect(list(broken)).rejects.toThrow(NOT_A_ZIP);
  });
});
