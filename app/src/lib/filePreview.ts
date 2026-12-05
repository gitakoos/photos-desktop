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

// Which files of My files the viewer can show and how, and their text read and written back
// byte for byte: the encoding, the byte order mark and the line ends a file came with are the
// ones it is saved with.

import { documentGroup, documentMediaType, extOfName, extensionsOf, PLAYABLE_AUDIO, UNKNOWN_MEDIA_TYPE } from "../../../sidecar/proton/documentTypes.ts";
import { headMatches, isMpegTsHead, needsHead } from "../../../sidecar/proton/mediaHead.ts";
import { mediaTypeForExtension } from "./fileTypes";

/** How the viewer shows a file: drawn by its own kind, played, listed, or opened in Proton Docs or Sheets. */
export type PreviewKind =
  | "pdf"
  | "docx"
  | "odt"
  | "sheet"
  | "slides"
  | "markdown"
  | "text"
  | "svg"
  | "audio"
  | "zip"
  | "rtf"
  | "iwork"
  | "protonDoc"
  | "protonSheet";

/** The look of a file's tile when it has no picture. */
export type FileIconKind =
  | "protonDoc"
  | "protonSheet"
  | "pdf"
  | "doc"
  | "text"
  | "markdown"
  | "archive"
  | "audio"
  | "sheet"
  | "slides"
  | "code"
  | "image"
  | "video"
  | "file";

/** The most the window asks for, as the sidecar caps it. */
export const TEXT_MAX = 2 * 1024 * 1024;
export const DOCUMENT_MAX = 16 * 1024 * 1024;

const TEXT = new Set([...extensionsOf("text"), ...extensionsOf("code")]);
/** The presentations drawn here slide by slide; an old binary .ppt is not among them. */
const SLIDE_VIEW = new Set(["pptx", "ppsx", "odp"]);
/** The spreadsheets drawn here as a grid. */
const GRID = new Set(["xlsx", "xlsm", "ods", "csv", "tsv"]);

/** Pages, Numbers and Keynote: shown by the picture of the first page they keep. */
const IWORK = new Set(["pages", "numbers", "key"]);

const PROTON_DOC = "application/vnd.proton.doc";
const PROTON_SHEET = "application/vnd.proton.sheet";

const extOf = extOfName;

type FileLike = { kind: "folder" | "file"; name: string; isMedia: boolean; mediaType?: string };

/** False for a Proton Docs or Sheets file: it lives only in the browser, so nothing of it can be downloaded, kept offline or versioned here. */
export const hasContent = (entry: { kind: "folder" | "file"; mediaType?: string }): boolean =>
  entry.kind !== "file" || (entry.mediaType !== PROTON_DOC && entry.mediaType !== PROTON_SHEET);

/** How the viewer shows a file; null for a folder, a photo or video, or a file it cannot show. */
export function previewKindOf(entry: FileLike): PreviewKind | null {
  if (entry.kind !== "file" || entry.isMedia) return null;
  if (entry.mediaType === PROTON_DOC) return "protonDoc";
  if (entry.mediaType === PROTON_SHEET) return "protonSheet";
  const ext = extOf(entry.name);
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "odt") return "odt";
  if (ext === "svg") return "svg";
  if (ext === "zip") return "zip";
  if (ext === "rtf") return "rtf";
  if (IWORK.has(ext)) return "iwork";
  if (PLAYABLE_AUDIO.has(ext)) return "audio";
  if (GRID.has(ext)) return "sheet";
  if (SLIDE_VIEW.has(ext)) return "slides";
  if (documentGroup(entry.name) === "markdown") return "markdown";
  if (TEXT.has(ext) || (!ext && (entry.mediaType?.startsWith("text/") ?? false))) return "text";
  return null;
}

/** The format a spreadsheet is read as, by its name. */
export function sheetFormatOf(name: string): "xlsx" | "ods" | "csv" | "tsv" {
  const ext = extOf(name);
  return ext === "ods" ? "ods" : ext === "csv" ? "csv" : ext === "tsv" ? "tsv" : "xlsx";
}

/** The format a presentation is read as, by its name. */
export const slidesFormatOf = (name: string): "pptx" | "odp" => (extOf(name) === "odp" ? "odp" : "pptx");

/** Whether a kind is opened in Proton Docs or Sheets rather than read here. */
export const opensInBrowser = (kind: PreviewKind | null): boolean => kind === "protonDoc" || kind === "protonSheet";

/** Whether the viewer may edit and save a file of this kind. */
export const editable = (kind: PreviewKind | null): boolean => kind === "text" || kind === "markdown";

/** The content call a kind reads with: a text, or a document drawn by its library. */
export const contentKindOf = (kind: PreviewKind): "text" | "document" =>
  kind === "text" || kind === "markdown" ? "text" : "document";

/** Whether the viewer reads a kind's file whole; a sound is streamed and a zip read for its directory alone. */
export const readsWhole = (kind: PreviewKind): boolean => kind !== "audio" && kind !== "zip" && !opensInBrowser(kind);

/** What the side pane does for a kind: opens it in Proton's web app, plays it, reads its zip directory, reads it whole, or shows no preview. */
export type PaneRead = "web" | "audio" | "zip" | "content" | "none";

export function paneReadOf(kind: PreviewKind | null): PaneRead {
  if (!kind) return "none";
  if (opensInBrowser(kind)) return "web";
  if (kind === "audio" || kind === "zip") return kind;
  return "content";
}

/** Whether a file's known size already rules its preview out. */
export function tooLarge(kind: PreviewKind, size: number | undefined): boolean {
  if (size === undefined || !readsWhole(kind)) return false;
  return size > (contentKindOf(kind) === "text" ? TEXT_MAX : DOCUMENT_MAX);
}

const ICON_OF_GROUP: Record<NonNullable<ReturnType<typeof documentGroup>>, FileIconKind> = {
  pdf: "pdf",
  doc: "doc",
  sheet: "sheet",
  slides: "slides",
  markdown: "markdown",
  text: "text",
  code: "code",
  vector: "image",
  archive: "archive",
  audio: "audio",
  other: "file",
};

/** The icon a file's tile shows in place of a picture. */
export function fileIconOf(entry: Described, head?: Uint8Array): FileIconKind {
  if (takenAsVideo(entry, head)) return "video";
  if (entry.mediaType === PROTON_DOC) return "protonDoc";
  if (entry.mediaType === PROTON_SHEET) return "protonSheet";
  const group = documentGroup(entry.name);
  if (group) return ICON_OF_GROUP[group];
  if (entry.mediaType?.startsWith("image/")) return "image";
  if (entry.mediaType?.startsWith("audio/")) return "audio";
  if (entry.mediaType?.startsWith("text/")) return "text";
  return "file";
}

const IMAGE = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "hif", "avif", "jxl", "bmp", "tif", "tiff", "dng", "cr2", "cr3",
  "nef", "arw", "orf", "rw2", "raf",
]);
const VIDEO = new Set(["mp4", "mov", "m4v", "mkv", "webm", "avi", "3gp", "m2ts", "wmv"]);
/** Names an MPEG transport stream shares with TypeScript source. */
const STREAM_OR_SOURCE = new Set(["ts", "mts"]);

export const looksMpegTs = isMpegTsHead;

/** A media type that names a kind, or undefined for none or for "some bytes". */
export const knownMediaType = (mediaType: string | null | undefined): string | undefined =>
  mediaType && mediaType !== UNKNOWN_MEDIA_TYPE ? mediaType : undefined;

/** The media type a file is shown with: the stored one, or for "some bytes" the one its name stands for; null when nothing names it. */
export function mediaTypeShown(entry: Described, head?: Uint8Array): string | null {
  const known = knownMediaType(entry.mediaType);
  if (known) return known;
  const ext = extOf(entry.name);
  if (needsHead(entry.name) && !takenAsVideo(entry, head) && !(head && headMatches(entry.name, head))) return documentMediaType(entry.name);
  return mediaTypeForExtension(ext) ?? documentMediaType(entry.name);
}

/** What is known of a file: its name, its media type, and whether it is already known to be a video. */
type Described = { name: string; mediaType?: string | null; isVideo?: boolean };

/** Whether a file is a video by its media type, or a .ts or .mts named only "some bytes" that is known to play or whose first bytes are a stream. */
function takenAsVideo(entry: Described, head?: Uint8Array): boolean {
  if (knownMediaType(entry.mediaType)?.startsWith("video/")) return true;
  if (entry.isVideo) return true;
  return STREAM_OR_SOURCE.has(extOf(entry.name)) && !knownMediaType(entry.mediaType) && !!head && isMpegTsHead(head);
}
const PLAIN_TEXT = new Set(["txt", "text"]);

/** Whether a file's tile shows a picture: a photo or a video. */
export const hasPicture = (entry: { kind: string; isMedia: boolean }): boolean => entry.kind === "file" && entry.isMedia;

/** A file's type in words: a locale key and the extension in capitals it may name. */
export type FileTypeName = { key: string; ext: string };

/** A file's type as the app says it. */
export const fileTypeLabel = (
  entry: Described,
  t: (key: string, vars?: Record<string, string>) => string,
  head?: Uint8Array,
): string => {
  const { key, ext } = fileTypeOf(entry, head);
  return t(key, { ext });
};

/**
 * What a file is: a video by its media type or, for a name source code shares, by its first
 * bytes when given; otherwise by its extension, and its media type where that says more than
 * "some bytes".
 */
export function fileTypeOf(entry: Described, head?: Uint8Array): FileTypeName {
  if (entry.mediaType === PROTON_DOC) return { key: "myFilesView.protonDoc", ext: "" };
  if (entry.mediaType === PROTON_SHEET) return { key: "myFilesView.protonSheet", ext: "" };
  const ext = extOf(entry.name);
  const shown = ext.toUpperCase();
  const media = knownMediaType(entry.mediaType) ?? "";
  const of = (key: string) => ({ key, ext: shown });
  if (takenAsVideo(entry, head)) return of(shown ? "fileType.video" : "fileType.aVideo");
  // A name the documents table knows (an .svg, a .psd) is named by its group, whatever image type it carries.
  const listed = documentGroup(entry.name) !== null;
  if (IMAGE.has(ext) || (!listed && media.startsWith("image/"))) return of(shown ? "fileType.image" : "fileType.anImage");
  if (VIDEO.has(ext)) return of(shown ? "fileType.video" : "fileType.aVideo");
  if (!ext) return of(media.startsWith("text/") ? "fileType.text" : "fileType.file");
  if (PLAIN_TEXT.has(ext)) return of("fileType.text");
  switch (fileIconOf(entry)) {
    case "pdf":
    case "doc":
      return of("fileType.document");
    case "markdown":
      return of("fileType.markdown");
    case "sheet":
      return of("fileType.sheet");
    case "slides":
      return of("fileType.slides");
    case "archive":
      return of("fileType.archive");
    case "audio":
      return of("fileType.audio");
    case "code":
      return of("fileType.code");
    case "image":
      return of("fileType.image");
    case "text":
      return of("fileType.textOf");
    default:
      return of("fileType.other");
  }
}

// ---- Text ----

export type TextEncodingName = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "windows-1252";

/** A file's text and what it takes to write it back as it was. */
export type DecodedText = {
  /** With "\n" line ends alone, as the editor holds it. */
  text: string;
  encoding: TextEncodingName;
  /** The line end most of its lines had. */
  eol: "\n" | "\r\n" | "\r";
  /** False for a file read in a guessed single-byte encoding, which saving could change. */
  canSave: boolean;
};

/** How far into a file the look for binary content goes. */
const SNIFF = 8192;

/** Whether bytes look like a binary file rather than text: a zero byte, or many control characters. */
export function looksBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, SNIFF);
  let control = 0;
  for (let i = 0; i < end; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 32 && b !== 9 && b !== 10 && b !== 12 && b !== 13 && b !== 27) control++;
  }
  return end > 0 && control / end > 0.05;
}

function lineEnd(text: string): DecodedText["eol"] {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else cr++;
    } else if (c === 10) lf++;
  }
  if (crlf > lf && crlf >= cr) return "\r\n";
  if (cr > lf && cr > crlf) return "\r";
  return "\n";
}

const toLf = (text: string) => text.replace(/\r\n?/g, "\n");

/**
 * A file's bytes as text, or null when they are not text. A byte order mark says UTF-8 or
 * UTF-16; without one, valid UTF-8 is taken as that, and anything else as Windows-1252,
 * shown but not saved, since nothing says that is what it was.
 */
export function decodeText(bytes: Uint8Array): DecodedText | null {
  let encoding: TextEncodingName;
  let body = bytes;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = "utf-8-bom";
    body = bytes.subarray(3);
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "utf-16le";
    body = bytes.subarray(2);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "utf-16be";
    body = bytes.subarray(2);
  } else {
    encoding = "utf-8";
  }
  if (encoding === "utf-16le" || encoding === "utf-16be") {
    if (body.length % 2 !== 0) return null;
    try {
      const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(body);
      if (text.includes("\u0000")) return null;
      return { text: toLf(text), encoding, eol: lineEnd(text), canSave: true };
    } catch {
      return null;
    }
  }
  if (looksBinary(body)) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
    return { text: toLf(text), encoding, eol: lineEnd(text), canSave: true };
  } catch {
    if (encoding === "utf-8-bom") return null;
    const text = new TextDecoder("windows-1252").decode(body);
    return { text: toLf(text), encoding: "windows-1252", eol: lineEnd(text), canSave: false };
  }
}

/** The editor's text as the file's bytes, in the encoding, mark and line ends it was read with. */
export function encodeText(text: string, as: Pick<DecodedText, "encoding" | "eol">): Uint8Array {
  const body = as.eol === "\n" ? text : text.replace(/\n/g, as.eol);
  if (as.encoding === "utf-16le" || as.encoding === "utf-16be") {
    const le = as.encoding === "utf-16le";
    const out = new Uint8Array(2 + body.length * 2);
    out[0] = le ? 0xff : 0xfe;
    out[1] = le ? 0xfe : 0xff;
    for (let i = 0; i < body.length; i++) {
      const c = body.charCodeAt(i);
      out[2 + i * 2] = le ? c & 0xff : c >> 8;
      out[3 + i * 2] = le ? c >> 8 : c & 0xff;
    }
    return out;
  }
  if (as.encoding === "windows-1252") throw new Error("a guessed encoding is not written back");
  const utf8 = new TextEncoder().encode(body);
  if (as.encoding === "utf-8") return utf8;
  const out = new Uint8Array(3 + utf8.length);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(utf8, 3);
  return out;
}

export function fromBase64(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
}
