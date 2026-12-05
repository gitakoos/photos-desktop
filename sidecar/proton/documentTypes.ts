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

/** What a file that is not a photo or video is, as its tile, its type label and the viewer take it. */
export type FileGroup = "pdf" | "doc" | "sheet" | "slides" | "markdown" | "text" | "code" | "vector" | "archive" | "audio" | "other";

/**
 * Extension (lowercase, no dot), the media type a file of it is sent to Drive with, and its group.
 * The photos and videos are in `fileTypes.ts`; a name in neither table goes up as some bytes.
 */
export const DOCUMENT_TYPES: readonly (readonly [string, string, FileGroup])[] = [
  ["pdf", "application/pdf", "pdf"],
  ["doc", "application/msword", "doc"],
  ["dot", "application/msword", "doc"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "doc"],
  ["docm", "application/vnd.ms-word.document.macroEnabled.12", "doc"],
  ["dotx", "application/vnd.openxmlformats-officedocument.wordprocessingml.template", "doc"],
  ["odt", "application/vnd.oasis.opendocument.text", "doc"],
  ["ott", "application/vnd.oasis.opendocument.text-template", "doc"],
  ["rtf", "application/rtf", "doc"],
  ["pages", "application/vnd.apple.pages", "doc"],
  ["epub", "application/epub+zip", "doc"],
  ["xls", "application/vnd.ms-excel", "sheet"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "sheet"],
  ["xlsm", "application/vnd.ms-excel.sheet.macroEnabled.12", "sheet"],
  ["xltx", "application/vnd.openxmlformats-officedocument.spreadsheetml.template", "sheet"],
  ["ods", "application/vnd.oasis.opendocument.spreadsheet", "sheet"],
  ["numbers", "application/vnd.apple.numbers", "sheet"],
  ["csv", "text/csv", "sheet"],
  ["tsv", "text/tab-separated-values", "sheet"],
  ["ppt", "application/vnd.ms-powerpoint", "slides"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "slides"],
  ["ppsx", "application/vnd.openxmlformats-officedocument.presentationml.slideshow", "slides"],
  ["potx", "application/vnd.openxmlformats-officedocument.presentationml.template", "slides"],
  ["odp", "application/vnd.oasis.opendocument.presentation", "slides"],
  ["key", "application/vnd.apple.keynote", "slides"],
  ["md", "text/markdown", "markdown"],
  ["markdown", "text/markdown", "markdown"],
  ["mdown", "text/markdown", "markdown"],
  ["mkd", "text/markdown", "markdown"],
  ["txt", "text/plain", "text"],
  ["text", "text/plain", "text"],
  ["log", "text/plain", "text"],
  ["env", "text/plain", "text"],
  ["properties", "text/plain", "text"],
  ["nfo", "text/plain", "text"],
  ["org", "text/plain", "text"],
  ["sub", "text/plain", "text"],
  ["srt", "application/x-subrip", "text"],
  ["vtt", "text/vtt", "text"],
  ["gpx", "application/gpx+xml", "text"],
  ["kml", "application/vnd.google-earth.kml+xml", "text"],
  ["tex", "application/x-tex", "text"],
  ["rst", "text/x-rst", "text"],
  ["adoc", "text/asciidoc", "text"],
  ["ics", "text/calendar", "text"],
  ["vcf", "text/vcard", "text"],
  ["json", "application/json", "code"],
  ["jsonc", "application/json", "code"],
  ["xml", "application/xml", "code"],
  ["yml", "application/yaml", "code"],
  ["yaml", "application/yaml", "code"],
  ["toml", "application/toml", "code"],
  ["ini", "text/plain", "code"],
  ["cfg", "text/plain", "code"],
  ["conf", "text/plain", "code"],
  ["html", "text/html", "code"],
  ["htm", "text/html", "code"],
  ["css", "text/css", "code"],
  ["js", "text/javascript", "code"],
  ["mjs", "text/javascript", "code"],
  ["cjs", "text/javascript", "code"],
  ["jsx", "text/javascript", "code"],
  ["ts", "text/x-typescript", "code"],
  ["tsx", "text/x-typescript", "code"],
  ["mts", "text/x-typescript", "code"],
  ["cts", "text/x-typescript", "code"],
  ["py", "text/x-python", "code"],
  ["rs", "text/x-rust", "code"],
  ["go", "text/x-go", "code"],
  ["java", "text/x-java", "code"],
  ["kt", "text/x-kotlin", "code"],
  ["kts", "text/x-kotlin", "code"],
  ["c", "text/x-c", "code"],
  ["h", "text/x-c", "code"],
  ["cpp", "text/x-c++", "code"],
  ["hpp", "text/x-c++", "code"],
  ["cs", "text/x-csharp", "code"],
  ["rb", "text/x-ruby", "code"],
  ["php", "application/x-httpd-php", "code"],
  ["sh", "application/x-sh", "code"],
  ["bash", "application/x-sh", "code"],
  ["ps1", "text/plain", "code"],
  ["bat", "text/plain", "code"],
  ["cmd", "text/plain", "code"],
  ["sql", "application/sql", "code"],
  ["lua", "text/x-lua", "code"],
  ["pl", "text/x-perl", "code"],
  ["swift", "text/x-swift", "code"],
  ["dart", "text/x-dart", "code"],
  ["gradle", "text/plain", "code"],
  ["diff", "text/x-diff", "code"],
  ["patch", "text/x-diff", "code"],
  ["svg", "image/svg+xml", "vector"],
  ["zip", "application/zip", "archive"],
  ["7z", "application/x-7z-compressed", "archive"],
  ["rar", "application/vnd.rar", "archive"],
  ["tar", "application/x-tar", "archive"],
  ["gz", "application/gzip", "archive"],
  ["tgz", "application/gzip", "archive"],
  ["bz2", "application/x-bzip2", "archive"],
  ["xz", "application/x-xz", "archive"],
  ["zst", "application/zstd", "archive"],
  ["iso", "application/x-iso9660-image", "archive"],
  ["cab", "application/vnd.ms-cab-compressed", "archive"],
  ["mp3", "audio/mpeg", "audio"],
  ["m4a", "audio/mp4", "audio"],
  ["aac", "audio/aac", "audio"],
  ["wav", "audio/wav", "audio"],
  ["flac", "audio/flac", "audio"],
  ["ogg", "audio/ogg", "audio"],
  ["oga", "audio/ogg", "audio"],
  ["opus", "audio/opus", "audio"],
  ["wma", "audio/x-ms-wma", "audio"],
  ["aiff", "audio/aiff", "audio"],
  ["aif", "audio/aiff", "audio"],
  ["mid", "audio/midi", "audio"],
  ["midi", "audio/midi", "audio"],
  ["exe", "application/vnd.microsoft.portable-executable", "other"],
  ["msi", "application/x-msi", "other"],
  ["apk", "application/vnd.android.package-archive", "other"],
  ["dmg", "application/x-apple-diskimage", "other"],
  ["ttf", "font/ttf", "other"],
  ["otf", "font/otf", "other"],
  ["woff", "font/woff", "other"],
  ["woff2", "font/woff2", "other"],
  ["ico", "image/vnd.microsoft.icon", "other"],
  ["psd", "image/vnd.adobe.photoshop", "other"],
];

/** The audio the viewer's player plays: what the webview decodes. */
export const PLAYABLE_AUDIO: ReadonlySet<string> = new Set(["mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus"]);

/** The media type a file that is neither a photo nor a video carries when nothing names its kind. */
export const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

const BY_EXTENSION = new Map(DOCUMENT_TYPES.map(([ext, mime, group]) => [ext, { mime, group }]));

/** The extension of a file name, lowercase and without its dot; "" when it has none or the name is only a dot name. */
export function extOfName(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

/** The media type of a document, sound or other file by its name; null for one the table does not name. */
export const documentMediaType = (name: string): string | null => BY_EXTENSION.get(extOfName(name))?.mime ?? null;

/** The group of a file by its name; null for one the table does not name. */
export const documentGroup = (name: string): FileGroup | null => BY_EXTENSION.get(extOfName(name))?.group ?? null;

/**
 * The media type a file of this name goes to Drive with: `known` when it names more than some bytes,
 * otherwise the documents table, otherwise some bytes.
 */
export function namedMediaType(name: string, known?: unknown): string {
  if (typeof known === "string" && known && known !== UNKNOWN_MEDIA_TYPE) return known;
  return documentMediaType(name) ?? UNKNOWN_MEDIA_TYPE;
}

/** The extensions of one group. */
export const extensionsOf = (group: FileGroup): ReadonlySet<string> =>
  new Set(DOCUMENT_TYPES.filter(([, , g]) => g === group).map(([ext]) => ext));
