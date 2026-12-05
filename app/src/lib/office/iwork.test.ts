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
import JSZip from "jszip";
import { IWORK_PREVIEW_MAX, iworkPreview, singleRoot } from "./iwork";

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(files)) zip.file(path, body);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const jpeg = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe("the iWork preview", () => {
  it("returns the preview picture of a Pages file", async () => {
    const blob = await iworkPreview(await zipOf({ "Index/Document.iwa": "x", "preview.jpg": jpeg(100) }));
    expect(blob?.type).toBe("image/jpeg");
    expect(blob?.size).toBe(100);
  });

  it("picks the largest of the kept pictures", async () => {
    const blob = await iworkPreview(
      await zipOf({ "preview-micro.jpg": jpeg(10), "preview.jpg": jpeg(200), "preview-web.jpg": jpeg(500), "QuickLook/Thumbnail.jpg": jpeg(50) }),
    );
    expect(blob?.size).toBe(500);
  });

  it("reads the QuickLook pictures of older files, PNG included", async () => {
    const blob = await iworkPreview(await zipOf({ "QuickLook/Thumbnail.png": PNG, "index.xml": "<x/>" }));
    expect(blob?.type).toBe("image/png");
  });

  it("returns null when the file keeps no preview", async () => {
    expect(await iworkPreview(await zipOf({ "Index/Document.iwa": "x" }))).toBeNull();
  });

  it("refuses a preview whose bytes are not a picture", async () => {
    expect(await iworkPreview(await zipOf({ "preview.jpg": "<script>alert(1)</script>" }))).toBeNull();
  });

  it("skips a GIF named as a JPEG and keeps a real one", async () => {
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0, 0, 0]);
    const blob = await iworkPreview(await zipOf({ "preview.jpg": gif, "QuickLook/Thumbnail.jpg": jpeg(8) }));
    expect(blob?.size).toBe(8);
  });

  it("refuses a preview over the size cap", async () => {
    expect(await iworkPreview(await zipOf({ "preview.jpg": jpeg(IWORK_PREVIEW_MAX + 1) }))).toBeNull();
  });

  it("returns null for bytes that are not a zip", async () => {
    expect(await iworkPreview(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(await iworkPreview(new Uint8Array())).toBeNull();
  });

  it("returns null for a zip with too many entries", async () => {
    const files: Record<string, string | Uint8Array> = { "preview.jpg": jpeg(10) };
    for (let i = 0; i < 5001; i++) files[`f${i}`] = "";
    expect(await iworkPreview(await zipOf(files))).toBeNull();
  });

  it("finds the preview when everything sits under one root folder", async () => {
    const blob = await iworkPreview(await zipOf({ "Doc.pages/Index/Document.iwa": "x", "Doc.pages/preview.jpg": jpeg(120) }));
    expect(blob?.size).toBe(120);
  });

  it("finds the QuickLook thumbnail under one root folder", async () => {
    const blob = await iworkPreview(await zipOf({ "Doc.pages/index.xml": "<x/>", "Doc.pages/QuickLook/Thumbnail.jpg": jpeg(40) }));
    expect(blob?.size).toBe(40);
  });

  it("reads no preview from a folder when the entries are not all under it", async () => {
    expect(await iworkPreview(await zipOf({ "Doc.pages/preview.jpg": jpeg(40), "other.txt": "x" }))).toBeNull();
  });
});

describe("the one root folder of a zip", () => {
  it("names the folder every entry sits in", () => {
    expect(singleRoot(["Doc.pages/a", "Doc.pages/QuickLook/b"])).toBe("Doc.pages/");
  });

  it("is empty for entries at the top or in several folders", () => {
    expect(singleRoot(["preview.jpg", "Index/x"])).toBe("");
    expect(singleRoot(["A/x", "B/y"])).toBe("");
    expect(singleRoot([])).toBe("");
  });
});
