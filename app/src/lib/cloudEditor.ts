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

import { rpc } from "./rpc";
import type { KeptReason, SaveMode } from "./editSave";
import type { EditorSource } from "./localFile";
import { RAW_MEDIA_TYPES, isRawExtension } from "./fileTypes";

/** The source metadata the saved copy carries, handed back by the editor at save time. */
export type CloudEditMeta = {
  name: string;
  /** A copy that is not an edit of one photo (a collage) is saved as `<fileStem>_<stamp>.jpg`. */
  fileStem?: string;
  captureTime: number | null;
  camera: string | null;
  latitude: number | null;
  longitude: number | null;
};

/**
 * The editor's source for a cloud photo: the pixels as a same-origin data URL (so the
 * canvas can read them back), upright and at full size unless `maxEdge` caps the long side,
 * plus the metadata the copy keeps. The same shape the local-file editor returns, so one
 * editor component serves both.
 */
export const cloudEditorSource = (uid: string, limit: { maxEdge?: number; maxPixels?: number } = {}, forEditor = false) =>
  rpc<EditorSource>("cloudEditorSource", { uid, ...limit, ...(forEditor ? { forEditor: true } : {}) });

/**
 * Save an edited cloud photo as a new node on the timeline, carrying the source's date,
 * place and camera, and into `albumUid` when the editor was opened from an album. With
 * `source`, the photo it was made of, it takes over every album, the favourite and the labels
 * of that photo, and for "replace" takes its place, the original going to the Drive trash.
 * `albumFailed`: an album would not take it; `kept`: the original could not be replaced and stayed.
 */
export const saveCloudEdit = (jpegBase64: string, meta: CloudEditMeta, albumUid?: string, source?: { uid: string; mode: SaveMode }) =>
  rpc<{ uid: string; mode?: SaveMode; albumFailed?: boolean; kept?: KeptReason }>("saveCloudEdit", {
    jpegBase64,
    meta,
    albumUid,
    sourceUid: source?.uid,
    mode: source?.mode,
  });

/**
 * Whether the cloud editor can open this photo. The sidecar decodes with sharp, and a HEIC, HEIF,
 * JPEG XL or BMP with the app's ffmpeg; nothing there decodes a camera RAW, so choosing Edit on
 * one says so (`isRawPhoto`) instead of opening an editor that would fail.
 */
const UNEDITABLE_MEDIA = new Set(["image/dng", ...RAW_MEDIA_TYPES]);
const EDITABLE_EXT = new Set([
  "jpg",
  "jpeg",
  "jpe",
  "png",
  "webp",
  "gif",
  "avif",
  "bmp",
  "tif",
  "tiff",
  "heic",
  "heif",
  "hif",
  "jxl",
]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isRawPhoto(mediaType: string | null | undefined, name: string): boolean {
  const mt = (mediaType ?? "").toLowerCase().split(";")[0].trim();
  return UNEDITABLE_MEDIA.has(mt) || isRawExtension(extensionOf(name));
}

export function isEditableImage(mediaType: string | null | undefined, name: string): boolean {
  const mt = (mediaType ?? "").toLowerCase().split(";")[0].trim();
  const ext = extensionOf(name);
  if (isRawPhoto(mt, name)) return false;
  if (mt.startsWith("image/")) return true;
  return EDITABLE_EXT.has(ext);
}
