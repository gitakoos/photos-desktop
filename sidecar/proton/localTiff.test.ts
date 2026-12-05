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

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp, { type Sharp } from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { localTiffJpeg } from "./localTiff.ts";

const NAME = `local-${"0a".repeat(16)}.jpg`;

let dir: string;
let dest: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pfp-local-tiff-test-"));
  dest = join(dir, NAME);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function solid(width: number, height: number, r: number, g: number, b: number) {
  return sharp({ create: { width, height, channels: 3, background: { r, g, b } } });
}

async function tiffOf(name: string, image: Sharp): Promise<string> {
  const path = join(dir, name);
  await image.tiff().toFile(path);
  return path;
}

/** An uncompressed 16-bit RGB TIFF of one colour, written by hand since sharp writes TIFF at 8 bits. */
function tiff16(width: number, height: number, rgb: [number, number, number]): Buffer {
  const entries: [number, number, number, number][] = [
    [256, 3, 1, width],
    [257, 3, 1, height],
    [258, 3, 3, 0],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, 0],
    [277, 3, 1, 3],
    [278, 3, 1, height],
    [279, 4, 1, width * height * 6],
    [284, 3, 1, 1],
  ];
  const ifd = 8;
  const bitsAt = ifd + 2 + entries.length * 12 + 4;
  const dataAt = bitsAt + 6;
  const out = Buffer.alloc(dataAt + width * height * 6);
  out.write("II", 0, "latin1");
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(ifd, 4);
  out.writeUInt16LE(entries.length, ifd);
  entries.forEach(([tag, type, count, value], i) => {
    const at = ifd + 2 + i * 12;
    out.writeUInt16LE(tag, at);
    out.writeUInt16LE(type, at + 2);
    out.writeUInt32LE(count, at + 4);
    const stored = tag === 258 ? bitsAt : tag === 273 ? dataAt : value;
    if (type === 3 && count === 1) out.writeUInt16LE(stored, at + 8);
    else out.writeUInt32LE(stored, at + 8);
  });
  for (let i = 0; i < 3; i++) out.writeUInt16LE(16, bitsAt + i * 2);
  for (let p = 0; p < width * height; p++) rgb.forEach((c, i) => out.writeUInt16LE(c, dataAt + p * 6 + i * 2));
  return out;
}

async function firstPixel(path: string): Promise<number[]> {
  return [...(await sharp(path).raw().toBuffer()).subarray(0, 3)];
}

describe("a TIFF on this computer as a JPEG the viewer can draw", () => {
  it("is an sRGB JPEG at the TIFF's own size", async () => {
    const tiff = await tiffOf("plain.tif", solid(40, 20, 200, 30, 30));

    const size = await localTiffJpeg(tiff, dest, null, dir);

    expect(size).toEqual({ width: 40, height: 20 });
    const meta = await sharp(dest).metadata();
    expect([meta.format, meta.space, meta.channels, meta.width, meta.height]).toEqual(["jpeg", "srgb", 3, 40, 20]);
    expect(await firstPixel(dest)).toEqual([200, 30, 30]);
  });

  it("brings a 16-bit TIFF down to an 8-bit JPEG of the same colour", async () => {
    const tiff = join(dir, "deep.tiff");
    writeFileSync(tiff, tiff16(40, 20, [51400, 7710, 7710]));

    await localTiffJpeg(tiff, dest, null, dir);

    const meta = await sharp(dest).metadata();
    expect([meta.depth, meta.channels]).toEqual(["uchar", 3]);
    expect(await firstPixel(dest)).toEqual([200, 30, 30]);
  });

  it("turns a CMYK TIFF into sRGB", async () => {
    const tiff = await tiffOf("print.tif", solid(40, 20, 200, 30, 30).toColourspace("cmyk"));

    await localTiffJpeg(tiff, dest, null, dir);

    const meta = await sharp(dest).metadata();
    expect([meta.space, meta.channels]).toEqual(["srgb", 3]);
    const [r, g, b] = await firstPixel(dest);
    expect(r).toBeGreaterThan(150);
    expect(g).toBeLessThan(60);
    expect(b).toBeLessThan(60);
  });

  it("shows the first page of a multi-page TIFF", async () => {
    const red = await solid(40, 20, 255, 0, 0).png().toBuffer();
    const blue = await solid(40, 20, 0, 0, 255).png().toBuffer();
    const tiff = await tiffOf("pages.tif", sharp([red, blue], { join: { animated: true } }));
    expect((await sharp(tiff).metadata()).pages).toBe(2);

    const size = await localTiffJpeg(tiff, dest, null, dir);

    expect(size).toEqual({ width: 40, height: 20 });
    const [r, , b] = await firstPixel(dest);
    expect(r).toBeGreaterThan(200);
    expect(b).toBeLessThan(50);
  });

  it("turns the picture upright by its orientation tag", async () => {
    const tiff = await tiffOf("turned.tif", solid(40, 20, 200, 30, 30).withMetadata({ orientation: 6 }));

    const size = await localTiffJpeg(tiff, dest, null, dir);

    expect(size).toEqual({ width: 20, height: 40 });
  });

  it("scales the picture down to the long edge the host asks for", async () => {
    const tiff = await tiffOf("wide.tif", solid(200, 100, 200, 30, 30));

    const size = await localTiffJpeg(tiff, dest, 50, dir);

    expect(size).toEqual({ width: 50, height: 25 });
  });

  it("refuses a file that is no picture and leaves nothing behind", async () => {
    const tiff = join(dir, "broken.tif");
    writeFileSync(tiff, Buffer.from("II*\0 this is not an image"));

    await expect(localTiffJpeg(tiff, dest, null, dir)).rejects.toThrow();

    expect(existsSync(dest)).toBe(false);
  });

  it("refuses a DNG behind a TIFF name", async () => {
    const tiff = join(dir, "camera.tif");
    const dng = Buffer.alloc(64);
    dng.write("II", 0, "latin1");
    dng.writeUInt16LE(42, 2);
    dng.writeUInt32LE(8, 4);
    dng.writeUInt16LE(1, 8);
    dng.writeUInt16LE(0xc612, 10);
    writeFileSync(tiff, dng);

    await expect(localTiffJpeg(tiff, dest, null, dir)).rejects.toThrow("DNG");

    expect(existsSync(dest)).toBe(false);
  });

  it("writes only a host-named file directly in the view folder", async () => {
    const tiff = await tiffOf("plain.tif", solid(40, 20, 200, 30, 30));

    await expect(localTiffJpeg(tiff, join(dir, "sub", NAME), null, dir)).rejects.toThrow("not a view file");
    await expect(localTiffJpeg(tiff, join(dir, "other.jpg"), null, dir)).rejects.toThrow("not a view file");
    await expect(localTiffJpeg(tiff, join(tmpdir(), NAME), null, dir)).rejects.toThrow("not a view file");
  });

  it("reads only a TIFF named by an absolute path", async () => {
    const png = join(dir, "photo.png");
    await solid(40, 20, 200, 30, 30).png().toFile(png);

    await expect(localTiffJpeg(png, dest, null, dir)).rejects.toThrow("not a TIFF");
    await expect(localTiffJpeg("plain.tif", dest, null, dir)).rejects.toThrow("not a TIFF");
  });

  it("refuses an edge that is not a positive whole number", async () => {
    const tiff = await tiffOf("plain.tif", solid(40, 20, 200, 30, 30));

    await expect(localTiffJpeg(tiff, dest, 0, dir)).rejects.toThrow("not an edge");
    await expect(localTiffJpeg(tiff, dest, 1.5, dir)).rejects.toThrow("not an edge");
  });
});
