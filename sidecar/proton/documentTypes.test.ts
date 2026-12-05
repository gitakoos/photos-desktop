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
import { DOCUMENT_TYPES, documentGroup, documentMediaType, extOfName, namedMediaType, PLAYABLE_AUDIO, UNKNOWN_MEDIA_TYPE } from "./documentTypes.ts";
import { FILE_TYPES, SNIFFED_EXTENSIONS } from "./fileTypes.ts";

describe("the documents table", () => {
  it("names each extension once, in lowercase", () => {
    const exts = DOCUMENT_TYPES.map(([ext]) => ext);
    expect(new Set(exts).size).toBe(exts.length);
    expect(exts.filter((e) => e !== e.toLowerCase() || e.startsWith("."))).toEqual([]);
  });

  it("shares only the sniffed names with the photos and videos table", () => {
    const media = new Set(FILE_TYPES.map(([ext]) => ext));
    expect(DOCUMENT_TYPES.filter(([ext]) => media.has(ext) && !SNIFFED_EXTENSIONS.has(ext)).map(([ext]) => ext)).toEqual([]);
  });

  it("plays only sounds it names as audio", () => {
    expect([...PLAYABLE_AUDIO].filter((ext) => documentGroup(`a.${ext}`) !== "audio")).toEqual([]);
  });
});

describe("a file's extension", () => {
  it("is the part after the last dot, lowercase", () => {
    expect(extOfName("Report.Final.DOCX")).toBe("docx");
    expect(extOfName("dir/sub/notes.md")).toBe("md");
    expect(extOfName("C:\\files\\song.MP3")).toBe("mp3");
  });

  it("is empty for no dot, a dot name and a trailing dot", () => {
    expect(extOfName("README")).toBe("");
    expect(extOfName(".env")).toBe("");
    expect(extOfName("dir/.gitignore")).toBe("");
    expect(extOfName("odd.")).toBe("");
  });
});

describe("the media type a file goes to Drive with", () => {
  it("is the table's for a known name", () => {
    expect(documentMediaType("a.md")).toBe("text/markdown");
    expect(documentMediaType("a.xlsx")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(documentMediaType("a.svg")).toBe("image/svg+xml");
    expect(documentMediaType("a.bin")).toBeNull();
  });

  it("keeps a known type that says more than some bytes, and names the rest from the table", () => {
    expect(namedMediaType("a.md", "text/x-markdown")).toBe("text/x-markdown");
    expect(namedMediaType("a.md", UNKNOWN_MEDIA_TYPE)).toBe("text/markdown");
    expect(namedMediaType("a.md", "")).toBe("text/markdown");
    expect(namedMediaType("a.md", 42)).toBe("text/markdown");
    expect(namedMediaType("a.bin")).toBe(UNKNOWN_MEDIA_TYPE);
    expect(namedMediaType(".env")).toBe(UNKNOWN_MEDIA_TYPE);
  });
});
