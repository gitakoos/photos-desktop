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

// Cloud photo editor backend.
//
// Two halves. `cloudEditorSource` hands the editor a same-origin copy of a photo's
// pixels: a canvas that has drawn a cross-origin asset URL cannot be read back, so the
// bytes come as a data: URL instead, decoded and turned upright here so the editor works
// in device pixels. `saveCloudEdit` uploads the edited image as a NEW node on the
// timeline, carrying the source's date, place and camera.
//
// The edit always goes up as a new node: Drive has no in-place revision for a photo (the
// server refuses it), so replacing the original is the copy taking its place (`editSave.ts`).
// The upload reuses the tested engine's metadata shaping (`mediaAttributes`) and rides the
// SDK's own uploader, exactly as the drop-upload path does.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { WritableStream } from "node:stream/web";

import sharp from "sharp";

import { encodeWithExif } from "./editExif.ts";
import { ffmpegStillExtension, heifJpeg } from "./heif.ts";
import { FILE_TYPES, RAW_EXTENSIONS } from "./fileTypes.ts";
import { activeRevisionOf, nodeName, toMillis } from "./nodes.ts";
import { mediaAttributes, thumbnailPair } from "./upload.ts";
import { openDownloader } from "./downloadSlots.ts";
import { untilIdle } from "./stallGuard.ts";
import { uprightJpeg } from "./uprightJpeg.ts";
import { withReplacesMarker } from "./replacesMarker.ts";

/**
 * What the editor needs to open a cloud photo: the pixels as a same-origin data URL, the
 * size they came out at, and the metadata the saved copy has to keep. The same shape the
 * local-file editor returns, so one editor component serves both.
 */
export type CloudEditorSource = {
  dataUrl: string;
  width: number;
  height: number;
  captureTime: number | null;
  camera: string | null;
  latitude: number | null;
  longitude: number | null;
};

/** The metadata the frontend hands back at save time, taken from the source above. */
export type CloudEditMeta = {
  name: string;
  /** A copy that is not an edit of one photo (a collage) names itself `<fileStem>_<stamp>.jpg`. */
  fileStem?: string;
  captureTime: number | null;
  camera: string | null;
  latitude: number | null;
  longitude: number | null;
};

/** What an edit of one photo takes over from it beyond `CloudEditMeta`: a name of its own, tags, the original's EXIF, its format. */
/** `replaces`: the photo the edit takes the place of, marked on the upload. */
export type EditCarry = { name?: string; tags?: number[]; exif?: Buffer | null; format?: "jpeg" | "png" | "webp"; replaces?: string };

const FORMAT_TYPES = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;

/**
 * Media types nothing here decodes, the camera RAW stills, so a cloud photo of this kind cannot be
 * edited. The frontend gates the Edit button on the same rule; this is the backstop. A HEIC, HEIF,
 * JPEG XL or BMP goes through the app's ffmpeg first.
 */
const CANNOT_DECODE = new Set([
  "image/dng",
  ...FILE_TYPES.filter(([ext]) => RAW_EXTENSIONS.has(ext)).map(([, mime]) => mime),
]);

/** The formats the webview decodes itself, by sharp's name for each, with the media type it is served as. */
const WEBVIEW_DECODES = new Map([
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

/** Most pixels the editor opens a photo at, the phone's cap: a 108 MP photo opens whole, a larger one shrinks. */
const EDITOR_MAX_PIXELS = 128_000_000;

/** The long edge that brings a `width` x `height` photo within `maxPixels`, or undefined when it fits. */
export function pixelCapEdge(width: number, height: number, maxPixels = EDITOR_MAX_PIXELS): number | undefined {
  const pixels = width * height;
  if (pixels <= maxPixels) return undefined;
  return Math.floor(Math.max(width, height) * Math.sqrt(maxPixels / pixels));
}

/** The pixels the editor opens: an encoded image, its media type, and the size it decodes to. */
export type EditorPixels = { bytes: Buffer; mediaType: string; width: number; height: number };

/**
 * The pixels the editor opens for a photo's `bytes`: upright (EXIF orientation baked in) at the photo's
 * own size within `EDITOR_MAX_PIXELS`, or within `maxPixels` and no larger than `maxEdge` on its long side when
 * those are given. An
 * upright JPEG, PNG or WebP at its own size goes over as it is, with no lossy re-encode. Throws
 * `UNSUPPORTED` when sharp cannot read it.
 */
export async function editorPixels(bytes: Buffer, maxEdge?: number, maxPixels?: number): Promise<EditorPixels> {
  try {
    const meta = await sharp(bytes, { failOn: "none" }).metadata();
    const cap = pixelCapEdge(meta.width ?? 0, meta.height ?? 0, Math.min(maxPixels ?? EDITOR_MAX_PIXELS, EDITOR_MAX_PIXELS));
    const edge = cap === undefined ? maxEdge : Math.min(cap, maxEdge ?? cap);
    const asIs = WEBVIEW_DECODES.get(meta.format ?? "");
    if (asIs && edge === undefined && (meta.orientation ?? 1) === 1 && meta.width && meta.height) {
      return { bytes, mediaType: asIs, width: meta.width, height: meta.height };
    }
    const { data, info } = await uprightJpeg(bytes, 95, edge);
    return { bytes: data, mediaType: "image/jpeg", width: info.width, height: info.height };
  } catch {
    throw new Error("UNSUPPORTED");
  }
}

function activeRevision(node: any): any {
  return activeRevisionOf(node);
}

/**
 * A latitude/longitude pair from a node's decrypted attributes, both halves or neither.
 * Casing varies between the clients that write the block, so both spellings are read.
 */
export function locationOf(extra: any): { latitude: number | null; longitude: number | null } {
  const loc = extra?.Location ?? extra?.location;
  const lat = Number(loc?.Latitude ?? loc?.latitude);
  const lon = Number(loc?.Longitude ?? loc?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    return { latitude: lat, longitude: lon };
  }
  return { latitude: null, longitude: null };
}

/** The camera device name from a node's decrypted attributes, or null. */
export function cameraOf(extra: any): string | null {
  const dev = String(extra?.Camera?.Device ?? extra?.camera?.device ?? "").trim();
  return dev || null;
}

/**
 * The edited copy's filename: the source stem with an `_edit_<timestamp>` suffix and a
 * `.jpg` extension, matching the local-file editor's naming. Pure, so it is unit-tested.
 */
export function editedName(sourceName: string, when: Date): string {
  const dot = sourceName.lastIndexOf(".");
  const stem = (dot > 0 ? sourceName.slice(0, dot) : sourceName).trim() || "photo";
  return `${stem}_edit_${nameStamp(when)}.jpg`;
}

/** `when` as an edit's name carries it: `YYYYMMDD_HHMMSS`, local time. */
export function nameStamp(when: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${when.getFullYear()}${pad(when.getMonth() + 1)}${pad(when.getDate())}` +
    `_${pad(when.getHours())}${pad(when.getMinutes())}${pad(when.getSeconds())}`
  );
}

/** The saved copy's name: `fileStem_<stamp>.jpg` when the window names a stem, else `editedName`. */
export function savedEditName(meta: Pick<CloudEditMeta, "name" | "fileStem">, when: Date): string {
  const stem = typeof meta.fileStem === "string" ? meta.fileStem.replace(/[\x5c/:*?"<>|\x00-\x1f]/g, "").trim().slice(0, 100) : "";
  return stem ? `${stem}_${nameStamp(when)}.jpg` : editedName(meta.name || "photo", when);
}

/** Download one node's decrypted original into a Buffer. */
export async function downloadToBuffer(photos: any, uid: string, idleMs?: number): Promise<Buffer> {
  const read = async (downloader: any, touch: () => void) => {
    const chunks: Uint8Array[] = [];
    const stream = new WritableStream<Uint8Array>({
      write(chunk) {
        chunks.push(chunk);
        touch();
      },
    });
    await downloader.downloadToStream(stream as any, touch).completion();
    return Buffer.concat(chunks);
  };
  if (!idleMs) return read((await openDownloader(photos, uid)).downloader, () => {});
  // Given up on, and stopped, once the wait for a slot or for the next bytes runs past `idleMs`.
  const giveUp = new AbortController();
  let stop: (() => void) | null = null;
  return untilIdle(
    "download",
    idleMs,
    async (touch) => {
      const opened = await openDownloader(photos, uid, giveUp.signal);
      // A slot that came after the wait was given up on is handed straight back.
      if (giveUp.signal.aborted) {
        opened.unused();
        throw new Error("download given up");
      }
      stop = opened.stop;
      touch();
      return read(opened.downloader, touch);
    },
    () => {
      giveUp.abort();
      stop?.();
    },
  );
}

/**
 * A same-origin copy of a cloud photo's pixels for the editor (`editorPixels`), served as a
 * data: URL so the editor's canvas can read it back. Full size unless `maxEdge` or `maxPixels` caps it.
 * Throws `UNSUPPORTED` for a format neither sharp nor, for a HEIC, the app's ffmpeg can decode.
 */
export async function cloudEditorSource(
  photos: any,
  uid: string,
  maxEdge?: number,
  maxPixels?: number,
  onOriginal?: (original: Buffer, node: any) => void,
): Promise<CloudEditorSource> {
  const node = await photos.getNode(uid);
  const mediaType = String(node?.mediaType ?? "").toLowerCase().split(";")[0].trim();
  if (CANNOT_DECODE.has(mediaType)) throw new Error("UNSUPPORTED");

  const original = await downloadToBuffer(photos, uid);
  onOriginal?.(original, node);
  const extra = activeRevision(node)?.claimedAdditionalMetadata ?? null;
  const { latitude, longitude } = locationOf(extra);
  return {
    ...(await editorPicture(original, mediaType, nodeName(node), maxEdge, maxPixels)),
    captureTime: node?.photo?.captureTime ? toMillis(node.photo.captureTime) : null,
    camera: cameraOf(extra),
    latitude,
    longitude,
  };
}

/** A photo's own bytes as the editor opens them, for one this computer holds; nothing is known of its date or place. */
export async function editorSourceOfBytes(
  original: Buffer,
  mediaType: string,
  name: string,
  maxEdge?: number,
  maxPixels?: number,
): Promise<CloudEditorSource> {
  const type = mediaType.toLowerCase().split(";")[0].trim();
  if (CANNOT_DECODE.has(type)) throw new Error("UNSUPPORTED");
  return { ...(await editorPicture(original, type, name, maxEdge, maxPixels)), captureTime: null, camera: null, latitude: null, longitude: null };
}

async function editorPicture(original: Buffer, mediaType: string, name: string, maxEdge?: number, maxPixels?: number) {
  const stillExt = ffmpegStillExtension(mediaType, name);
  const decodable = stillExt ? await heifJpeg(original, undefined, undefined, stillExt) : original;
  const pixels = await editorPixels(decodable, maxEdge, maxPixels);
  return { dataUrl: `data:${pixels.mediaType};base64,${pixels.bytes.toString("base64")}`, width: pixels.width, height: pixels.height };
}

/**
 * A small grid thumbnail and an HD preview for the edited JPEG, from its own bytes. Empty
 * on failure: a missing thumbnail is never worth failing the save over. The canvas output
 * is already upright, so nothing is rotated here.
 */
async function editThumbnails(jpeg: Buffer): Promise<any[]> {
  try {
    return await thumbnailPair(sharp(jpeg, { failOn: "none" }));
  } catch {
    return [];
  }
}

type AlbumAdd = (albumUid: string, uids: string[]) => Promise<{ uid: string; ok: boolean; error?: string }[]>;

/**
 * Puts a saved copy into the album its source was opened from, as the Android editor does,
 * and marks it `albumFailed` when it did not get in. Outside an album it is returned as it is.
 */
export async function joinSourceAlbum<T extends { uid: string }>(
  add: AlbumAdd,
  saved: T,
  albumUid: string | null | undefined,
): Promise<T & { albumFailed?: true }> {
  if (!albumUid) return saved;
  return (await addCopyToAlbum(add, albumUid, saved.uid)) ? saved : { ...saved, albumFailed: true };
}

/**
 * Adds one saved copy to an album; false when it did not get in. The copy is already
 * uploaded by then, so a refused or failed add is reported and never fails the save.
 */
export async function addCopyToAlbum(add: AlbumAdd, albumUid: string, uid: string): Promise<boolean> {
  try {
    const results = await add(albumUid, [uid]);
    const added = results.length > 0 && results.every((r) => r.ok);
    if (!added) {
      const why = results.find((r) => !r.ok)?.error ?? "no answer";
      process.stderr.write(`[editor] album add refused: ${why}\n`);
    }
    return added;
  } catch (e) {
    process.stderr.write(`[editor] album add failed: ${String(e)}\n`);
    return false;
  }
}

/**
 * Save an edited cloud photo as a NEW node on the timeline, carrying the source's date,
 * place and camera, and what `carry` names. The original is not touched here. Returns the new node's uid.
 *
 * `jpegBase64` is the editor's canvas output (already quality ~0.92 and upright). Its
 * capture time is set to the source's, so it sorts next to the original rather than
 * jumping to the moment it was saved.
 */
export async function saveCloudEdit(
  photos: any,
  jpegBase64: string,
  meta: CloudEditMeta,
  carry: EditCarry = {},
): Promise<{ uid: string }> {
  const canvas = Buffer.from(jpegBase64, "base64");
  if (canvas.byteLength === 0) throw new Error("empty image");
  const format = carry.format ?? "jpeg";
  const jpeg = await encodeWithExif(canvas, format, carry.exif ?? null);

  const sha1 = createHash("sha1").update(jpeg).digest("hex");
  const captureTime = meta.captureTime ? new Date(meta.captureTime) : new Date();
  const name = carry.name ?? savedEditName(meta, new Date());
  const dims = await sharp(jpeg).metadata().catch(() => null);
  const thumbnails = await editThumbnails(jpeg);

  const uploader = await photos.getFileUploader(
    name,
    {
      mediaType: FORMAT_TYPES[format],
      expectedSize: jpeg.byteLength,
      expectedSha1: sha1,
      modificationTime: new Date(),
      captureTime,
      tags: carry.tags ?? [],
      additionalMetadata: markedFor(
        mediaAttributes({
          width: dims?.width,
          height: dims?.height,
          latitude: meta.latitude,
          longitude: meta.longitude,
          device: meta.camera,
        }),
        carry.replaces,
      ),
    },
    new AbortController().signal,
  );

  // A web ReadableStream off the in-memory buffer, the shape the SDK's uploader wants.
  const stream = Readable.toWeb(Readable.from(jpeg)) as any;
  const controller = await uploader.uploadFromStream(stream, thumbnails);
  const { nodeUid } = await controller.completion();
  process.stderr.write(`[editor] saved edited copy: ${jpeg.byteLength} bytes\n`);
  return { uid: nodeUid };
}

/** `attributes` with the mark of the photo they replace, when they replace one. */
export function markedFor<T extends object>(attributes: T | undefined, replaces: string | undefined): T | Record<string, unknown> | undefined {
  return replaces ? withReplacesMarker(attributes, replaces) : attributes;
}
