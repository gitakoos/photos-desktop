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

import { describe, expect, it, vi } from "vitest";

vi.mock("./rpc", () => ({ rpc: vi.fn() }));

import { isEditableImage, isRawPhoto } from "./cloudEditor";

describe("which cloud photos the editor opens", () => {
  it("opens a HEIC or HEIF by its media type or its name", () => {
    expect(isEditableImage("image/heic", "IMG_1.HEIC")).toBe(true);
    expect(isEditableImage("image/heif", "photo")).toBe(true);
    expect(isEditableImage(null, "IMG_2.heic")).toBe(true);
    expect(isEditableImage("", "IMG_3.HIF")).toBe(true);
  });

  it("opens what the web engine draws", () => {
    expect(isEditableImage("image/jpeg", "a.jpg")).toBe(true);
    expect(isEditableImage(null, "b.webp")).toBe(true);
  });

  it("leaves a DNG out, by its media type", () => {
    expect(isEditableImage("image/x-adobe-dng", "raw.dng")).toBe(false);
  });

  it("leaves out a file that is no image", () => {
    expect(isEditableImage(null, "notes.txt")).toBe(false);
  });

  it("leaves out every camera RAW, by its media type or its name", () => {
    expect(isEditableImage("image/x-canon-cr3", "IMG_1.CR3")).toBe(false);
    expect(isEditableImage("image/x-samsung-srw", "a")).toBe(false);
    expect(isEditableImage(null, "DSC_1.nef")).toBe(false);
    expect(isEditableImage("image/tiff", "DSC_2.arw")).toBe(false);
  });

  it("opens a JPEG XL and a BMP, which the app's ffmpeg draws", () => {
    expect(isEditableImage("image/jxl", "scan.jxl")).toBe(true);
    expect(isEditableImage(null, "scan.JXL")).toBe(true);
    expect(isEditableImage("image/bmp", "paint.bmp")).toBe(true);
  });
});

describe("which photos are camera RAW", () => {
  it("names a DNG and every camera RAW, by media type or name", () => {
    expect(isRawPhoto("image/x-adobe-dng", "raw.dng")).toBe(true);
    expect(isRawPhoto("image/dng", "a")).toBe(true);
    expect(isRawPhoto(null, "DSC_1.NEF")).toBe(true);
    expect(isRawPhoto("image/tiff", "DSC_2.arw")).toBe(true);
  });

  it("does not name a JPEG, a HEIC or a file without a type", () => {
    expect(isRawPhoto("image/jpeg", "a.jpg")).toBe(false);
    expect(isRawPhoto("image/heic", "IMG_1.HEIC")).toBe(false);
    expect(isRawPhoto(null, "notes")).toBe(false);
  });
});
