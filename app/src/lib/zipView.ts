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

import { DOCUMENT_MAX, TEXT_MAX, previewKindOf, type PreviewKind } from "./filePreview";
import { errorKey } from "./myFiles";
import { extOfName } from "../../../sidecar/proton/documentTypes.ts";

/** How a file inside a zip is shown: as a picture, played, or drawn as a document of its kind. */
export type ZipEntryView =
  | { show: "image"; mediaType: string }
  | { show: "video"; mediaType: string }
  | { show: "audio"; mediaType: string }
  | { show: "document"; kind: PreviewKind };

const IMAGES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
};
const VIDEOS: Record<string, string> = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/mp4", webm: "video/webm" };
const SOUNDS: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
};
/** Kinds the viewer reads by the file's place on Drive, not from bytes held here. */
const NOT_FROM_BYTES = new Set<PreviewKind>(["zip", "audio", "protonDoc", "protonSheet"]);

/** How a file of a zip is shown, by its path; null when the viewer has no way to. */
export function zipEntryViewOf(path: string): ZipEntryView | null {
  const name = path.split("/").pop() ?? "";
  const ext = extOfName(name);
  if (IMAGES[ext]) return { show: "image", mediaType: IMAGES[ext] };
  if (VIDEOS[ext]) return { show: "video", mediaType: VIDEOS[ext] };
  if (SOUNDS[ext]) return { show: "audio", mediaType: SOUNDS[ext] };
  const kind = previewKindOf({ kind: "file", name, isMedia: false });
  return kind && !NOT_FROM_BYTES.has(kind) ? { show: "document", kind } : null;
}

/** The read the sidecar caps a document of a zip by. */
export function zipReadKindOf(kind: PreviewKind): "text" | "document" {
  return kind === "text" || kind === "markdown" ? "text" : "document";
}

/** The most bytes the viewer unpacks of a file read as `view`; null for a photo, video or sound, read in ranges as it plays. */
export function zipPreviewCap(view: ZipEntryView): number | null {
  if (view.show !== "document") return null;
  return zipReadKindOf(view.kind) === "text" ? TEXT_MAX : DOCUMENT_MAX;
}

const messageOf = (e: unknown) => String((e as { message?: unknown })?.message ?? e);

/** Whether a failed read wants a password: none given yet, or the one given was wrong. */
export function zipLockOf(e: unknown): "needed" | "wrong" | null {
  const text = messageOf(e);
  if (text.includes("ZIP_PASSWORD_WRONG")) return "wrong";
  if (text.includes("ZIP_PASSWORD_NEEDED")) return "needed";
  return null;
}

/** The text key of a failed read or save of a file of a zip. */
export function zipErrorKey(e: unknown): string {
  const text = messageOf(e);
  if (text.includes("ZIP_ENTRY_UNSUPPORTED")) return "zipView.unsupported";
  if (text.includes("ZIP_ENTRY_BROKEN")) return "zipView.broken";
  if (text.includes("ZIP_ENTRY_TOO_LARGE")) return "zipView.tooLarge";
  return errorKey(e);
}

/** Whether a save of these entries asks for the password first. */
export function zipSaveNeedsPassword(entries: { encrypted: boolean; readable: boolean; folder: boolean }[]): boolean {
  return entries.some((e) => !e.folder && e.encrypted && e.readable);
}
