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
import sidecarTable from "../../../sidecar/proton/fileTypes.ts?raw";
import {
  FILE_TYPES,
  RAW_EXTENSIONS,
  RAW_MEDIA_TYPES,
  UPLOAD_EXTENSIONS,
  isRawExtension,
  isVideoExtension,
  mediaTypeForExtension,
} from "./fileTypes";

function rowsOf(source: string, name: string): string[][] {
  const start = source.indexOf(`export const ${name}`);
  const body = source.slice(start, source.indexOf("\n];", start));
  return [...body.matchAll(/\["([^"]+)", "([^"]+)"\]/g)].map((m) => [m[1], m[2]]);
}

function listOf(source: string, name: string): string[] {
  const start = source.indexOf(`export const ${name}`);
  const body = source.slice(source.indexOf("[", start), source.indexOf("]);", start));
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe("the window's copy of the type table", () => {
  it("holds the sidecar's rows, in its order", () => {
    expect(FILE_TYPES.map((row) => [...row])).toEqual(rowsOf(sidecarTable, "FILE_TYPES"));
  });

  it("holds the sidecar's RAW extensions", () => {
    expect([...RAW_EXTENSIONS]).toEqual(listOf(sidecarTable, "RAW_EXTENSIONS"));
  });

  it("offers every extension in the file dialog", () => {
    expect(UPLOAD_EXTENSIONS).toContain("hif");
    expect(UPLOAD_EXTENSIONS).toContain("m2ts");
    expect(UPLOAD_EXTENSIONS).toHaveLength(FILE_TYPES.length);
  });

  it("knows videos and RAW stills by extension, dot or not", () => {
    expect(isVideoExtension(".WMV")).toBe(true);
    expect(isVideoExtension("jxl")).toBe(false);
    expect(isRawExtension(".CR3")).toBe(true);
    expect(isRawExtension("tif")).toBe(false);
    expect(mediaTypeForExtension("hif")).toBe("image/heif");
    expect(mediaTypeForExtension("txt")).toBeNull();
  });

  it("knows the media types of the RAW stills", () => {
    expect(RAW_MEDIA_TYPES.has("image/x-adobe-dng")).toBe(true);
    expect(RAW_MEDIA_TYPES.has("image/x-samsung-srw")).toBe(true);
    expect(RAW_MEDIA_TYPES.has("image/jpeg")).toBe(false);
  });
});
