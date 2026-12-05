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

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import {
  FILE_TYPES,
  RAW_EXTENSIONS,
  SHARP_DECODES,
  fileMediaType,
  headMatches,
  importMediaType,
  isImportMediaFile,
  isMediaFile,
  isMpegTsHead,
  isPanasonicRawHead,
  isRawName,
  isVideoName,
  needsHead,
} from "./fileTypes.ts";

const sdkSource = readFileSync(
  createRequire(import.meta.url).resolve("@protontech/drive-sdk/dist/additionalNodeMetadata/mediaTypes.js"),
  "utf8",
);

function sdkEnum(name: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of sdkSource.matchAll(new RegExp(String.raw`${name}\["(\w+)"\] = "([^"]+)"`, "g"))) out.set(m[1], m[2]);
  return out;
}

const SDK_MEDIA = sdkEnum("MediaTypes");
const SDK_RAW = sdkEnum("RAWMimeTypes");

/** The SDK's key for an extension whose key is not the extension itself. */
const SDK_KEY: Record<string, string> = {
  jpeg: "jpg",
  jpe: "jpg",
  hif: "heif",
  tif: "tiff",
  mp4: "mp4v",
  mov: "qt",
  "3gp": "v3gp",
  "3gpp": "v3gp",
  "3g2": "v3g2",
  mpeg: "mpg",
  mpe: "mpg",
  ts: "mp2t",
  mts: "mp2t",
  m2ts: "mp2t",
};

/** The types the SDK names no media type for. */
const NOT_IN_SDK = new Set(["webm", "mkv", "wmv", "asf", "srw"]);

const packets = (size: number, at: number[]) => {
  const head = new Uint8Array(size);
  for (const i of at) head[i] = 0x47;
  return head;
};

describe("the type table", () => {
  it("reads the SDK's own media types", () => {
    expect(SDK_MEDIA.get("jxl")).toBe("image/jxl");
    expect(SDK_RAW.get("cr3")).toBe("image/x-canon-cr3");
  });

  it("sends the SDK's media type for every extension the SDK names", () => {
    const differ = FILE_TYPES.filter(([ext]) => !NOT_IN_SDK.has(ext))
      .map(([ext, mime]) => [ext, mime, SDK_RAW.get(ext) ?? SDK_MEDIA.get(SDK_KEY[ext] ?? ext)])
      .filter(([, mime, sdk]) => mime !== sdk);
    expect(differ).toEqual([]);
  });

  it("keeps the types the SDK does not name to their common media types", () => {
    expect(fileMediaType("a.webm")).toBe("video/webm");
    expect(fileMediaType("a.mkv")).toBe("video/x-matroska");
    expect(fileMediaType("a.wmv")).toBe("video/x-ms-wmv");
    expect(fileMediaType("a.asf")).toBe("video/x-ms-asf");
    expect(fileMediaType("a.srw")).toBe("image/x-samsung-srw");
  });

  it("lists every extension once", () => {
    const exts = FILE_TYPES.map(([ext]) => ext);
    expect(new Set(exts).size).toBe(exts.length);
  });

  it("marks exactly the SDK's RAW extensions and Samsung's as RAW", () => {
    expect([...RAW_EXTENSIONS].sort()).toEqual([...SDK_RAW.keys(), "srw"].filter((e) => e !== "dcraw").sort());
  });

  it("gives every RAW and every sharp-decoded still a row of its own", () => {
    const missing = [...RAW_EXTENSIONS, ...SHARP_DECODES].filter((ext) => !fileMediaType(`a.${ext}`));
    expect(missing).toEqual([]);
  });

  it("knows a type by its extension in any case and on a full path", () => {
    expect(fileMediaType("C:\\Photos\\IMG_1.HIF")).toBe("image/heif");
    expect(fileMediaType("/home/a/clip.M2TS")).toBe("video/mp2t");
    expect(isRawName("DSC_0001.NEF")).toBe(true);
    expect(isVideoName("film.ogv")).toBe(true);
  });

  it("takes no file without a known extension", () => {
    expect(fileMediaType("notes.txt")).toBeNull();
    expect(fileMediaType("jpg")).toBeNull();
    expect(fileMediaType("C:\\a.jpg\\readme")).toBeNull();
  });
});

describe("telling a transport stream from a TypeScript source", () => {
  it("knows a 188-byte transport stream", () => {
    expect(isMpegTsHead(packets(392, [0, 188]))).toBe(true);
  });

  it("knows a 192-byte M2TS stream behind its timestamps", () => {
    expect(isMpegTsHead(packets(392, [4, 196]))).toBe(true);
  });

  it("refuses source text", () => {
    expect(isMpegTsHead(new TextEncoder().encode("export const a = 1;\n".repeat(30)))).toBe(false);
  });

  it("refuses a file with only one packet's sync byte", () => {
    expect(isMpegTsHead(packets(392, [0]))).toBe(false);
  });

  it("refuses a file too short to hold two packets", () => {
    expect(isMpegTsHead(packets(100, [0]))).toBe(false);
  });

  it("takes a .ts or .mts file only when its content is a transport stream", () => {
    const stream = () => packets(392, [0, 188]);
    const source = () => new TextEncoder().encode("import x from 'y';\n".repeat(30));
    expect(isMediaFile("clip.ts", stream)).toBe(true);
    expect(isMediaFile("clip.MTS", stream)).toBe(true);
    expect(isMediaFile("index.ts", source)).toBe(false);
    expect(isMediaFile("types.mts", source)).toBe(false);
  });

  it("refuses a .ts file that cannot be read", () => {
    expect(isMediaFile("gone.ts", () => null)).toBe(false);
  });

  it("takes an .m2ts file and every other type by its extension alone", () => {
    const unread = () => {
      throw new Error("read");
    };
    expect(isMediaFile("clip.m2ts", unread)).toBe(true);
    expect(isMediaFile("photo.jpg", unread)).toBe(true);
    expect(isMediaFile("notes.txt", unread)).toBe(false);
  });
});

describe("telling a Panasonic RAW from any other .raw file", () => {
  const panasonic = () => Uint8Array.from([0x49, 0x49, 0x55, 0x00, 8, 0, 0, 0]);

  it("takes a .raw file that starts with the Panasonic header", () => {
    expect(isPanasonicRawHead(panasonic())).toBe(true);
    expect(isMediaFile("P1000001.RAW", panasonic)).toBe(true);
  });

  it("refuses a .raw file of any other content, a plain TIFF too", () => {
    expect(isMediaFile("sensor.raw", () => new Uint8Array(400).fill(0x12))).toBe(false);
    expect(isMediaFile("plain.raw", () => Uint8Array.from([0x49, 0x49, 0x2a, 0x00]))).toBe(false);
  });

  it("refuses a .raw file that cannot be read or is too short", () => {
    expect(isMediaFile("gone.raw", () => null)).toBe(false);
    expect(isPanasonicRawHead(Uint8Array.from([0x49, 0x49, 0x55]))).toBe(false);
  });

  it("asks the first bytes only of the shared extensions", () => {
    expect(needsHead("a.raw")).toBe(true);
    expect(needsHead("a.MTS")).toBe(true);
    expect(needsHead("a.rw2")).toBe(false);
    expect(headMatches("a.rw2", new Uint8Array(0))).toBe(true);
  });
});

describe("the types an import takes besides the table", () => {
  it("takes Google's motion photo track as an MPEG-4 video", () => {
    expect(importMediaType("PXL_20240101_120000000.MP")).toBe("video/mp4");
    expect(isImportMediaFile("PXL_20240101_120000000.MP", () => null)).toBe(true);
  });

  it("leaves the motion track out of a drop", () => {
    expect(fileMediaType("PXL_20240101_120000000.MP")).toBeNull();
    expect(isMediaFile("PXL_20240101_120000000.MP", () => null)).toBe(false);
  });

  it("gives a table type its own media type", () => {
    expect(importMediaType("IMG_1.jpg")).toBe("image/jpeg");
  });

  it("takes neither a document nor a name that is only an extension", () => {
    expect(importMediaType("notes.txt")).toBeNull();
    expect(importMediaType(".mp")).toBeNull();
  });

  it("still reads the first bytes of a ts an import finds", () => {
    expect(isImportMediaFile("app.ts", () => new TextEncoder().encode("export {};"))).toBe(false);
  });
});
