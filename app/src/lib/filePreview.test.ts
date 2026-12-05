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
import {
  DOCUMENT_MAX,
  paneReadOf,
  contentKindOf,
  readsWhole,
  TEXT_MAX,
  decodeText,
  editable,
  encodeText,
  fileIconOf,
  fileTypeOf,
  hasPicture,
  fromBase64,
  looksBinary,
  looksMpegTs,
  mediaTypeShown,
  hasContent,
  opensInBrowser,
  previewKindOf,
  sheetFormatOf,
  slidesFormatOf,
  toBase64,
  tooLarge,
} from "./filePreview";

const file = (name: string, mediaType?: string, isMedia = false) => ({ kind: "file" as const, name, isMedia, mediaType });
const bytes = (...b: number[]) => new Uint8Array(b);

describe("which preview a file gets", () => {
  it("shows a PDF, a Word file, Markdown and plain text by their extension", () => {
    expect(previewKindOf(file("Tickets.PDF"))).toBe("pdf");
    expect(previewKindOf(file("letter.docx"))).toBe("docx");
    expect(previewKindOf(file("README.md"))).toBe("markdown");
    expect(previewKindOf(file("notes.txt"))).toBe("text");
    expect(previewKindOf(file("app.log"))).toBe("text");
    expect(previewKindOf(file("config.yaml"))).toBe("text");
  });

  it("shows OpenDocument texts, and spreadsheets and separated text as a grid", () => {
    expect(previewKindOf(file("notes.odt"))).toBe("odt");
    expect(previewKindOf(file("data.csv"))).toBe("sheet");
    expect(previewKindOf(file("Budget.XLSX"))).toBe("sheet");
    expect(previewKindOf(file("plan.ods"))).toBe("sheet");
    expect(sheetFormatOf("data.tsv")).toBe("tsv");
    expect(sheetFormatOf("Budget.XLSM")).toBe("xlsx");
  });

  it("shows PowerPoint and OpenDocument presentations slide by slide", () => {
    expect(previewKindOf(file("talk.odp"))).toBe("slides");
    expect(previewKindOf(file("Deck.PPTX"))).toBe("slides");
    expect(previewKindOf(file("show.ppsx"))).toBe("slides");
    expect(slidesFormatOf("talk.odp")).toBe("odp");
    expect(slidesFormatOf("show.ppsx")).toBe("pptx");
  });

  it("shows a Rich Text file as a document, read whole and never edited", () => {
    expect(previewKindOf(file("letter.RTF"))).toBe("rtf");
    expect(contentKindOf("rtf")).toBe("document");
    expect(editable("rtf")).toBe(false);
  });

  it("shows Pages, Numbers and Keynote files by the picture they keep", () => {
    expect(previewKindOf(file("report.pages"))).toBe("iwork");
    expect(previewKindOf(file("sums.Numbers"))).toBe("iwork");
    expect(previewKindOf(file("talk.key"))).toBe("iwork");
    expect(contentKindOf("iwork")).toBe("document");
  });

  it("leaves old binary Office files to the no-preview panel", () => {
    expect(previewKindOf(file("old.xls"))).toBeNull();
    expect(previewKindOf(file("old.ppt"))).toBeNull();
  });

  it("draws an SVG as a picture and keeps HTML as its source text", () => {
    expect(previewKindOf(file("logo.SVG"))).toBe("svg");
    expect(previewKindOf(file("page.html"))).toBe("text");
    expect(contentKindOf("svg")).toBe("document");
    expect(editable("svg")).toBe(false);
  });

  it("plays the sounds the webview decodes and leaves the rest to the no-preview panel", () => {
    for (const name of ["a.mp3", "a.m4a", "a.aac", "a.wav", "a.flac", "a.ogg", "a.oga", "a.OPUS"]) expect(previewKindOf(file(name))).toBe("audio");
    expect(previewKindOf(file("a.wma"))).toBeNull();
    expect(previewKindOf(file("a.mid"))).toBeNull();
  });

  it("lists a zip, and reads neither it nor a sound whole, whatever its size", () => {
    expect(previewKindOf(file("backup.ZIP"))).toBe("zip");
    expect(readsWhole("zip")).toBe(false);
    expect(readsWhole("audio")).toBe(false);
    expect(readsWhole("protonDoc")).toBe(false);
    expect(readsWhole("svg")).toBe(true);
    expect(tooLarge("zip", 5 * 1024 * 1024 * 1024)).toBe(false);
    expect(tooLarge("audio", 5 * 1024 * 1024 * 1024)).toBe(false);
    expect(tooLarge("svg", DOCUMENT_MAX + 1)).toBe(true);
  });

  it("has no preview for old Office files, programs and fonts", () => {
    for (const name of ["a.xls", "a.ppt", "a.exe", "a.msi", "a.ttf", "a.psd", "a.epub"]) {
      expect(previewKindOf(file(name))).toBeNull();
    }
  });

  it("opens Proton Docs and Sheets files by their media type", () => {
    expect(previewKindOf(file("Plan", "application/vnd.proton.doc"))).toBe("protonDoc");
    expect(previewKindOf(file("Budget", "application/vnd.proton.sheet"))).toBe("protonSheet");
  });

  it("takes a text media type for a file with no extension", () => {
    expect(previewKindOf(file("LICENSE", "text/plain"))).toBe("text");
  });

  it("has no preview for an old Word file, an archive other than a zip, a folder or a photo", () => {
    expect(previewKindOf(file("old.doc"))).toBeNull();
    expect(previewKindOf(file("backup.7z"))).toBeNull();
    expect(previewKindOf(file("backup.rar"))).toBeNull();
    expect(previewKindOf(file("backup.tar"))).toBeNull();
    expect(previewKindOf(file("LICENSE"))).toBeNull();
    expect(previewKindOf({ kind: "folder", name: "notes.txt", isMedia: false })).toBeNull();
    expect(previewKindOf(file("photo.jpg", "image/jpeg", true))).toBeNull();
  });

  it("edits only text and Markdown, and opens only Docs and Sheets in the browser", () => {
    expect(editable("text")).toBe(true);
    expect(editable("markdown")).toBe(true);
    expect(editable("pdf")).toBe(false);
    expect(editable("docx")).toBe(false);
    expect(opensInBrowser("protonDoc")).toBe(true);
    expect(opensInBrowser("protonSheet")).toBe(true);
    expect(opensInBrowser("pdf")).toBe(false);
  });
});


describe("what has content to download or keep", () => {
  it("is every file and folder but Proton Docs and Sheets", () => {
    expect(hasContent(file("notes.txt"))).toBe(true);
    expect(hasContent({ kind: "folder", mediaType: undefined })).toBe(true);
    expect(hasContent(file("Plan", "application/vnd.proton.doc"))).toBe(false);
    expect(hasContent(file("Sums", "application/vnd.proton.sheet"))).toBe(false);
  });
});

describe("the size caps", () => {
  it("lets a text of exactly 2 MiB through and refuses one byte more", () => {
    expect(tooLarge("text", TEXT_MAX)).toBe(false);
    expect(tooLarge("markdown", TEXT_MAX + 1)).toBe(true);
  });

  it("lets a document of exactly 16 MiB through and refuses one byte more", () => {
    expect(tooLarge("pdf", DOCUMENT_MAX)).toBe(false);
    expect(tooLarge("docx", DOCUMENT_MAX + 1)).toBe(true);
  });

  it("leaves a file of unknown size to the sidecar", () => {
    expect(tooLarge("pdf", undefined)).toBe(false);
  });
});

describe("the icon of a file with no picture", () => {
  it("shows a video or a picture by its media type", () => {
    expect(fileIconOf({ name: "clip.mp4", mediaType: "video/mp4" })).toBe("video");
    expect(fileIconOf({ name: "sub.jpg", mediaType: "image/jpeg" })).toBe("image");
  });

  it("follows its type", () => {
    expect(fileIconOf({ name: "a.pdf" })).toBe("pdf");
    expect(fileIconOf({ name: "a.docx" })).toBe("doc");
    expect(fileIconOf({ name: "a.txt" })).toBe("text");
    expect(fileIconOf({ name: "a.md" })).toBe("markdown");
    expect(fileIconOf({ name: "a.zip" })).toBe("archive");
    expect(fileIconOf({ name: "a.flac" })).toBe("audio");
    expect(fileIconOf({ name: "a.xlsx" })).toBe("sheet");
    expect(fileIconOf({ name: "a.pptx" })).toBe("slides");
    expect(fileIconOf({ name: "a.json" })).toBe("code");
    expect(fileIconOf({ name: "a.bin" })).toBe("file");
    expect(fileIconOf({ name: "a.svg" })).toBe("image");
    expect(fileIconOf({ name: "a.7z" })).toBe("archive");
    expect(fileIconOf({ name: "a.wma" })).toBe("audio");
    expect(fileIconOf({ name: "a.rtf" })).toBe("doc");
    expect(fileIconOf({ name: "a.pages" })).toBe("doc");
    expect(fileIconOf({ name: "a.numbers" })).toBe("sheet");
    expect(fileIconOf({ name: "a.key" })).toBe("slides");
    expect(fileIconOf({ name: "a.xls" })).toBe("sheet");
    expect(fileIconOf({ name: "a.ppt" })).toBe("slides");
    expect(fileIconOf({ name: "a.ts" })).toBe("code");
    expect(fileIconOf({ name: "a.exe" })).toBe("file");
    expect(fileIconOf({ name: "voice", mediaType: "audio/ogg" })).toBe("audio");
    expect(fileIconOf({ name: "Plan", mediaType: "application/vnd.proton.doc" })).toBe("protonDoc");
    expect(fileIconOf({ name: "Sums", mediaType: "application/vnd.proton.sheet" })).toBe("protonSheet");
  });
});

describe("which tiles show a picture", () => {
  it("shows one for a photo, a video and a PDF", () => {
    expect(hasPicture(file("a.jpg", "image/jpeg", true))).toBe(true);
    expect(hasPicture(file("a.mp4", "video/mp4", true))).toBe(true);
    expect(hasPicture(file("a.pdf", "application/pdf"))).toBe(false);
  });

  it("shows none for a text, a spreadsheet or a folder", () => {
    expect(hasPicture(file("a.txt"))).toBe(false);
    expect(hasPicture(file("a.xlsx"))).toBe(false);
    expect(hasPicture({ kind: "folder", isMedia: false })).toBe(false);
  });
});

describe("the type of a file in words", () => {
  it("names a Markdown file Drive stored as plain bytes", () => {
    expect(fileTypeOf({ name: "notes.md", mediaType: "application/octet-stream" })).toEqual({ key: "fileType.markdown", ext: "MD" });
  });

  it("names a plain text file a text document", () => {
    expect(fileTypeOf({ name: "a.txt", mediaType: "application/octet-stream" }).key).toBe("fileType.text");
  });

  it("names documents, spreadsheets and presentations with their extension", () => {
    expect(fileTypeOf({ name: "a.pdf" })).toEqual({ key: "fileType.document", ext: "PDF" });
    expect(fileTypeOf({ name: "a.xlsx" })).toEqual({ key: "fileType.sheet", ext: "XLSX" });
    expect(fileTypeOf({ name: "a.pptx" })).toEqual({ key: "fileType.slides", ext: "PPTX" });
  });

  it("names the files with no preview by their group: old Office, Apple's formats, RTF, archives, sounds, SVG", () => {
    expect(fileTypeOf({ name: "a.doc" })).toEqual({ key: "fileType.document", ext: "DOC" });
    expect(fileTypeOf({ name: "a.rtf" })).toEqual({ key: "fileType.document", ext: "RTF" });
    expect(fileTypeOf({ name: "a.pages" })).toEqual({ key: "fileType.document", ext: "PAGES" });
    expect(fileTypeOf({ name: "a.xls" })).toEqual({ key: "fileType.sheet", ext: "XLS" });
    expect(fileTypeOf({ name: "a.numbers" })).toEqual({ key: "fileType.sheet", ext: "NUMBERS" });
    expect(fileTypeOf({ name: "a.key" })).toEqual({ key: "fileType.slides", ext: "KEY" });
    expect(fileTypeOf({ name: "a.7z" })).toEqual({ key: "fileType.archive", ext: "7Z" });
    expect(fileTypeOf({ name: "a.opus" })).toEqual({ key: "fileType.audio", ext: "OPUS" });
    expect(fileTypeOf({ name: "a.svg" })).toEqual({ key: "fileType.image", ext: "SVG" });
    expect(fileTypeOf({ name: "a.exe" })).toEqual({ key: "fileType.other", ext: "EXE" });
    expect(fileTypeOf({ name: "a.psd", mediaType: "image/vnd.adobe.photoshop" })).toEqual({ key: "fileType.other", ext: "PSD" });
    expect(fileTypeOf({ name: "a.ico", mediaType: "image/vnd.microsoft.icon" })).toEqual({ key: "fileType.other", ext: "ICO" });
    expect(fileTypeOf({ name: "a.svg", mediaType: "image/svg+xml" })).toEqual({ key: "fileType.image", ext: "SVG" });
  });

  it("names photos and videos by extension or media type", () => {
    expect(fileTypeOf({ name: "a.HEIC" })).toEqual({ key: "fileType.image", ext: "HEIC" });
    expect(fileTypeOf({ name: "clip", mediaType: "video/mp4" })).toEqual({ key: "fileType.aVideo", ext: "" });
  });

  it("names Proton Docs and Sheets", () => {
    expect(fileTypeOf({ name: "Plan", mediaType: "application/vnd.proton.doc" }).key).toBe("myFilesView.protonDoc");
    expect(fileTypeOf({ name: "Sums", mediaType: "application/vnd.proton.sheet" }).key).toBe("myFilesView.protonSheet");
  });

  it("falls back to the extension, or to a plain file without one", () => {
    expect(fileTypeOf({ name: "a.bin" })).toEqual({ key: "fileType.other", ext: "BIN" });
    expect(fileTypeOf({ name: "README" })).toEqual({ key: "fileType.file", ext: "" });
  });
});

/** The first bytes of a transport stream: a sync byte at the start of every packet of `size` bytes, `skip` bytes into it. */
function stream(packets: number, size = 188, skip = 0): Uint8Array {
  const out = new Uint8Array(packets * size);
  for (let i = 0; i < packets; i++) out[i * size + skip] = 0x47;
  return out;
}

describe("an MPEG transport stream or a TypeScript file", () => {
  it("reads a stream by its sync byte every 188 bytes", () => {
    expect(looksMpegTs(stream(3))).toBe(true);
  });

  it("reads a stream of 192-byte packets with a timecode before each", () => {
    expect(looksMpegTs(stream(3, 192, 4))).toBe(true);
  });

  it("does not take one packet, text or a broken sync for a stream", () => {
    expect(looksMpegTs(stream(1))).toBe(false);
    expect(looksMpegTs(new TextEncoder().encode("export const a = 1;\n".repeat(30)))).toBe(false);
    const broken = stream(3);
    broken[188] = 0;
    expect(looksMpegTs(broken)).toBe(false);
  });

  it("names a .ts a video when Drive says it is one", () => {
    expect(fileTypeOf({ name: "clip.ts", mediaType: "video/mp2t" })).toEqual({ key: "fileType.video", ext: "TS" });
    expect(fileIconOf({ name: "clip.ts", mediaType: "video/mp2t" })).toBe("video");
  });

  it("names a .ts stored as plain bytes a video when its first bytes are a stream", () => {
    expect(fileTypeOf({ name: "clip.ts", mediaType: "application/octet-stream" }, stream(3))).toEqual({ key: "fileType.video", ext: "TS" });
  });

  it("names a .ts stored as plain bytes a video when it is known to play", () => {
    expect(fileTypeOf({ name: "clip.ts", mediaType: "application/octet-stream", isVideo: true })).toEqual({ key: "fileType.video", ext: "TS" });
    expect(mediaTypeShown({ name: "clip.ts", mediaType: "application/octet-stream", isVideo: true })).toBe("video/mp2t");
  });

  it("names a .ts stored as plain bytes TypeScript when nothing else is known", () => {
    expect(fileTypeOf({ name: "app.ts", mediaType: "application/octet-stream" })).toEqual({ key: "fileType.code", ext: "TS" });
    expect(fileTypeOf({ name: "app.ts" })).toEqual({ key: "fileType.code", ext: "TS" });
  });

  it("names a .ts TypeScript when its first bytes are text", () => {
    expect(fileTypeOf({ name: "app.ts" }, new TextEncoder().encode("export {};\n".repeat(40)))).toEqual({ key: "fileType.code", ext: "TS" });
  });

  it("shows a .ts stored as plain bytes with TypeScript's type when its first bytes are text, and a stream's when they are a stream", () => {
    const source = new TextEncoder().encode("export {};\n".repeat(40));
    expect(mediaTypeShown({ name: "app.ts", mediaType: "application/octet-stream" }, source)).toBe("text/x-typescript");
    expect(mediaTypeShown({ name: "clip.ts", mediaType: "application/octet-stream" }, stream(3))).toBe("video/mp2t");
  });

  it("names a .ts Drive stores as text TypeScript, whatever its first bytes", () => {
    expect(fileTypeOf({ name: "app.ts", mediaType: "text/plain" }, stream(3))).toEqual({ key: "fileType.code", ext: "TS" });
    expect(mediaTypeShown({ name: "app.ts", mediaType: "text/plain" }, stream(3))).toBe("text/plain");
  });

  it("gives a .raw stored as plain bytes a photo's type only when its first bytes are a Panasonic RAW", () => {
    expect(mediaTypeShown({ name: "dump.raw", mediaType: "application/octet-stream" })).toBeNull();
    expect(mediaTypeShown({ name: "P1000.raw", mediaType: "application/octet-stream" }, Uint8Array.from([0x49, 0x49, 0x55, 0x00]))).toBe("image/x-panasonic-raw");
  });

  it("takes two whole packets for a stream and refuses a sync broken on a later one", () => {
    const twoAndSome = new Uint8Array(392);
    twoAndSome[0] = twoAndSome[188] = 0x47;
    expect(looksMpegTs(twoAndSome)).toBe(true);
    const lateBreak = stream(4);
    lateBreak[564] = 0;
    expect(looksMpegTs(lateBreak)).toBe(false);
  });

  it("names an .mts the same way, and an .m2ts always a video", () => {
    expect(fileTypeOf({ name: "00001.MTS", mediaType: "video/mp2t" })).toEqual({ key: "fileType.video", ext: "MTS" });
    expect(fileTypeOf({ name: "mod.mts" })).toEqual({ key: "fileType.code", ext: "MTS" });
    expect(fileTypeOf({ name: "00001.m2ts" })).toEqual({ key: "fileType.video", ext: "M2TS" });
  });
});

describe("the media type a file is shown with", () => {
  it("is the stored one when it names a kind", () => {
    expect(mediaTypeShown({ name: "a.jpg", mediaType: "image/png" })).toBe("image/png");
  });

  it("is the one the extension stands for when Drive stored plain bytes", () => {
    expect(mediaTypeShown({ name: "a.JPG", mediaType: "application/octet-stream" })).toBe("image/jpeg");
    expect(mediaTypeShown({ name: "notes.md", mediaType: "application/octet-stream" })).toBe("text/markdown");
    expect(mediaTypeShown({ name: "clip.mp4", mediaType: null })).toBe("video/mp4");
  });

  it("takes a .ts stored as plain bytes for TypeScript unless its first bytes are a stream", () => {
    expect(mediaTypeShown({ name: "app.ts", mediaType: "application/octet-stream" })).toBe("text/x-typescript");
    expect(mediaTypeShown({ name: "clip.ts", mediaType: "application/octet-stream" }, stream(3))).toBe("video/mp2t");
  });

  it("is none for a name nothing stands for", () => {
    expect(mediaTypeShown({ name: "a.bin", mediaType: "application/octet-stream" })).toBeNull();
    expect(mediaTypeShown({ name: "README" })).toBeNull();
  });
});

describe("reading a text file", () => {
  it("reads UTF-8 with no mark", () => {
    expect(decodeText(new TextEncoder().encode("árvíztűrő\n"))).toEqual({ text: "árvíztűrő\n", encoding: "utf-8", eol: "\n", canSave: true });
  });

  it("drops a UTF-8 byte order mark from the text and remembers it", () => {
    expect(decodeText(bytes(0xef, 0xbb, 0xbf, 0x68, 0x69))).toEqual({ text: "hi", encoding: "utf-8-bom", eol: "\n", canSave: true });
  });

  it("reads UTF-16 little and big endian by their marks", () => {
    expect(decodeText(bytes(0xff, 0xfe, 0x68, 0x00, 0x69, 0x00))?.text).toBe("hi");
    expect(decodeText(bytes(0xfe, 0xff, 0x00, 0x68, 0x00, 0x69))?.text).toBe("hi");
  });

  it("gives Windows line ends to the editor as plain ones and remembers them", () => {
    expect(decodeText(new TextEncoder().encode("a\r\nb\r\n"))).toMatchObject({ text: "a\nb\n", eol: "\r\n" });
  });

  it("shows bytes that are not UTF-8 as Windows-1252, not to be saved", () => {
    expect(decodeText(bytes(0x63, 0x61, 0x66, 0xe9))).toEqual({ text: "café", encoding: "windows-1252", eol: "\n", canSave: false });
  });

  it("has no text for a file with a zero byte", () => {
    expect(decodeText(bytes(0x25, 0x50, 0x00, 0x01))).toBeNull();
  });

  it("has no text for a file of mostly control characters", () => {
    expect(looksBinary(bytes(1, 2, 3, 4, 65, 66))).toBe(true);
    expect(looksBinary(new TextEncoder().encode("tab\tand\nlines\r\n"))).toBe(false);
  });

  it("reads an empty file as an empty text", () => {
    expect(decodeText(bytes())).toEqual({ text: "", encoding: "utf-8", eol: "\n", canSave: true });
  });
});

describe("writing a text file back", () => {
  it("puts back the UTF-8 mark and the Windows line ends it was read with", () => {
    expect(encodeText("a\nb", { encoding: "utf-8-bom", eol: "\r\n" })).toEqual(bytes(0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0x62));
  });

  it("writes plain UTF-8 with no mark", () => {
    expect(encodeText("é\n", { encoding: "utf-8", eol: "\n" })).toEqual(bytes(0xc3, 0xa9, 0x0a));
  });

  it("writes UTF-16 little endian with its mark", () => {
    expect(encodeText("hi", { encoding: "utf-16le", eol: "\n" })).toEqual(bytes(0xff, 0xfe, 0x68, 0x00, 0x69, 0x00));
  });

  it("writes UTF-16 big endian with its mark", () => {
    expect(encodeText("hi", { encoding: "utf-16be", eol: "\n" })).toEqual(bytes(0xfe, 0xff, 0x00, 0x68, 0x00, 0x69));
  });

  it("refuses to write a guessed encoding", () => {
    expect(() => encodeText("café", { encoding: "windows-1252", eol: "\n" })).toThrow();
  });

  it("carries bytes through base64 unchanged", () => {
    expect(fromBase64(toBase64(bytes(0, 255, 128, 10)))).toEqual(bytes(0, 255, 128, 10));
  });
});

describe("what the side pane reads", () => {
  const doc = { kind: "file" as const, name: "teszt", isMedia: false, mediaType: "application/vnd.proton.doc" };
  const sheet = { kind: "file" as const, name: "budget", isMedia: false, mediaType: "application/vnd.proton.sheet" };

  it("reads nothing of a Proton Docs file and offers it in the browser", () => {
    expect(paneReadOf(previewKindOf(doc))).toBe("web");
  });

  it("reads nothing of a Proton Sheets file and offers it in the browser", () => {
    expect(paneReadOf(previewKindOf(sheet))).toBe("web");
  });

  it("reads a text whole", () => {
    expect(paneReadOf(previewKindOf({ kind: "file", name: "a.txt", isMedia: false }))).toBe("content");
  });

  it("reads only a zip's directory", () => {
    expect(paneReadOf("zip")).toBe("zip");
  });

  it("streams a sound", () => {
    expect(paneReadOf("audio")).toBe("audio");
  });

  it("reads nothing of a file it cannot show", () => {
    expect(paneReadOf(null)).toBe("none");
  });
});
