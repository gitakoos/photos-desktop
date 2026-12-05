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
import sharp from "sharp";

import { encodeWithExif, exifOf, jpegWithExif } from "./editExif.ts";

const blank = (format: "jpeg" | "png") =>
  sharp({ create: { width: 8, height: 4, channels: 3, background: "#808080" } })
    .toFormat(format)
    .toBuffer();

/** A camera photo turned on its side, with its date, camera and place. */
const original = async () =>
  sharp(await blank("jpeg"))
    .withExif({
      IFD0: { Orientation: "6", Make: "TestCam" },
      IFD2: { DateTimeOriginal: "2024:07:14 10:30:00" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "47/1 30/1 0/1" },
    })
    .jpeg()
    .toBuffer();

describe("an edited photo saved over its original", () => {
  it("keeps the date, camera and place, with no turn left to apply", async () => {
    const exif = await exifOf(await original());
    const out = await encodeWithExif(await blank("jpeg"), "jpeg", exif);
    const meta = await sharp(out).metadata();
    const text = meta.exif!.toString("latin1");
    expect(meta.orientation).toBeUndefined();
    expect(text).toContain("TestCam");
    expect(text).toContain("2024:07:14 10:30:00");
    expect(text).toContain("N");
  });

  it("keeps them in a PNG and a WebP as well", async () => {
    const exif = await exifOf(await original());
    for (const format of ["png", "webp"] as const) {
      const meta = await sharp(await encodeWithExif(await blank("jpeg"), format, exif)).metadata();
      expect(meta.format).toBe(format);
      expect(meta.exif!.toString("latin1")).toContain("2024:07:14 10:30:00");
    }
  });

  it("is written as it is when the original had no EXIF", async () => {
    const edited = await blank("jpeg");
    expect(await exifOf(await blank("png"))).toBeNull();
    expect(jpegWithExif(edited, null)).toBe(edited);
  });

  it("replaces an EXIF block the edit already had, keeping one", async () => {
    const exif = await exifOf(await original());
    const once = jpegWithExif(await blank("jpeg"), exif);
    const twice = jpegWithExif(once, exif);
    expect(twice.length).toBe(once.length);
  });
});
