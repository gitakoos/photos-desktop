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

// A file saved over a photo goes up marked as replacing it, then follows `finishReplacement`; a later failure keeps the original.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { PhotoTag } from "@protontech/drive-sdk";

import {
  AlbumMissed,
  albumUidsOf,
  CopyNotHidden,
  finishReplacement,
  freshNode,
  isLivePhoto,
  placeOf,
  replacing,
  stallOf,
  UPLOAD_STALLS,
  type Replacement,
} from "./dateEdit.ts";
import { inheritToCopy, keptTags, replaceBlock, type EditSaveDeps } from "./editSave.ts";
import { importMediaType, isImportMediaFile } from "./fileTypes.ts";
import { fileHasMotionClip } from "./motionPhoto.ts";
import { activeRevisionOf, nodeName, toMillis } from "./nodes.ts";
import { linkOf, replacedLinkOf, withReplacesMarker } from "./replacesMarker.ts";
import { isStall, untilIdle } from "./stallGuard.ts";
import {
  exifFactsOf,
  makeThumbnails,
  mediaAttributes,
  photoTagsFor,
  sha1Of,
  sharpCanDecode,
  stillDimensions,
  videoFactsOf,
  type PhotoAttributes,
  type ShellMediaInfo,
} from "./upload.ts";

/** What a file saved over a photo goes up as. */
export type FileAs = {
  /** The photo's own name, not the folder's spelling of it. */
  name: string;
  /** The photo's capture time, or 0 when it has none. */
  captureMs: number;
  tags: number[];
  place: [number, number] | null;
  /** The photo's claimed metadata, whose camera and place the file's own outrank. */
  claimed: unknown;
  replaces: string;
};

/** Nothing was uploaded, or it went to the trash; `hidden`: the copy could not be kept hidden and the file is retried. */
export type RefusedReason = "trashed" | "foreign" | "live" | "busy" | "type" | "unreadable" | "hidden";

/** What became of a file saved over a photo. `kept`: it went up, and the original stays beside it. */
export type FileReplaced =
  | { status: "replaced"; uid: string }
  | { status: "kept"; uid: string; reason: "album" | "other" }
  | { status: "refused"; reason: RefusedReason };

/** The container a file's first bytes show, as one name per family of formats that share it. */
export function formatOfHead(head: Uint8Array): string | null {
  const at = (i: number, bytes: number[]) => bytes.every((b, k) => head[i + k] === b);
  const ascii = (i: number, text: string) => at(i, [...text].map((c) => c.charCodeAt(0)));
  if (at(0, [0xff, 0xd8, 0xff])) return "jpeg";
  if (at(0, [0x89, 0x50, 0x4e, 0x47])) return "png";
  if (ascii(0, "GIF8")) return "gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  if (ascii(0, "RIFF") && ascii(8, "AVI ")) return "avi";
  if (ascii(4, "ftyp")) return "isobmff";
  if (ascii(0, "II*\0") || ascii(0, "MM\0*")) return "tiff";
  if (ascii(0, "BM")) return "bmp";
  if (at(0, [0x1a, 0x45, 0xdf, 0xa3])) return "matroska";
  return null;
}

/** The container a photo of `mediaType` is written in, or null when it is not one told here. */
export function formatOfType(mediaType: string): string | null {
  const type = mediaType.toLowerCase().split(";")[0]!.trim();
  if (type === "image/jpeg" || type === "image/jpg") return "jpeg";
  if (type === "image/png") return "png";
  if (type === "image/gif") return "gif";
  if (type === "image/webp") return "webp";
  if (type === "image/bmp" || type === "image/x-ms-bmp") return "bmp";
  if (type === "image/tiff" || type === "image/x-adobe-dng") return "tiff";
  if (/^image\/(heic|heif|avif)(-sequence)?$/.test(type) || /^video\/(mp4|quicktime|3gpp2?|x-m4v)$/.test(type)) return "isobmff";
  if (type === "video/x-msvideo" || type === "video/avi") return "avi";
  if (type === "video/x-matroska" || type === "video/webm") return "matroska";
  return null;
}

/** `type`: its first bytes show another format than the photo's; `unreadable`: sharp cannot read a still. */
export async function fileRefusal(path: string, node: any, mediaType: string): Promise<RefusedReason | null> {
  const head = new Uint8Array(16);
  const file = await open(path, "r");
  let read: number;
  try {
    read = (await file.read(head, 0, head.length, 0)).bytesRead;
  } finally {
    await file.close();
  }
  if (read < 12) return "unreadable";
  const want = formatOfType(String(node?.mediaType ?? ""));
  if (want && formatOfHead(head) !== want) return "type";
  if (sharpCanDecode(path, mediaType) && formatOfHead(head) !== "isobmff" && !(await stillDimensions(path))) return "unreadable";
  return null;
}

const kindOf = (mediaType: string): "photo" | "video" => (mediaType.toLowerCase().startsWith("video/") ? "video" : "photo");

/** Why `node` cannot be replaced by a file of `mediaType`, or null when it can. */
export function refusalFor(node: any, uid: string, mediaType: string, ownVolume: string, onComputers: boolean): RefusedReason | null {
  const kind = kindOf(mediaType);
  const block = replaceBlock(node, uid, ownVolume, onComputers, kind);
  if (block) return block;
  const tags: number[] = node?.photo?.tags ?? [];
  // A Live or motion photo's video would be lost to a still put in its place.
  if (isLivePhoto(node) || tags.includes(PhotoTag.LivePhotos) || tags.includes(PhotoTag.MotionPhotos)) return "live";
  const held = String(node?.mediaType ?? "").toLowerCase();
  if (held && held !== "application/octet-stream" && kindOf(held) !== kind) return "type";
  return null;
}

/** The photo's claimed metadata minus its frame, under the file's own frame, place and camera, marked as replacing it. */
export function replacementAttributes(claimed: any, own: PhotoAttributes | undefined, replaces: string): Record<string, unknown> {
  const base: Record<string, any> = claimed && typeof claimed === "object" ? { ...claimed } : {};
  delete base.Media;
  const merged: Record<string, any> = { ...base, ...(own ?? {}) };
  if (base.Camera && typeof base.Camera === "object" && own?.Camera) merged.Camera = { ...base.Camera, ...own.Camera };
  return withReplacesMarker(merged, replaces);
}

/** Refused with nothing uploaded when the photo or file cannot be replaced; throws on a failed upload with the original untouched. */
export async function replaceFromFile(
  deps: EditSaveDeps,
  uid: string,
  mediaType: string,
  upload: (as: FileAs) => Promise<string>,
  checkFile: (node: any) => Promise<RefusedReason | null> = async () => null,
): Promise<FileReplaced> {
  if (replacing.has(uid)) return { status: "refused", reason: "busy" };
  const node = await freshNode(deps.photos, uid, stallOf(deps));
  const refused =
    refusalFor(node, uid, mediaType, await deps.ownVolume(), await deps.onComputers(uid)) ?? (await checkFile(node));
  if (refused) return { status: "refused", reason: refused };
  if (replacing.has(uid)) return { status: "refused", reason: "busy" };
  replacing.add(uid);
  try {
    const captureMs = Math.max(0, toMillis(node?.photo?.captureTime));
    const tags = keptTags(node?.photo?.tags);
    const albums = albumUidsOf(node);
    const newUid = await upload({
      name: nodeName(node),
      captureMs,
      tags,
      place: placeOf(node, uid),
      claimed: activeRevisionOf(node)?.claimedAdditionalMetadata ?? null,
      replaces: uid,
    });
    const e: Replacement = { uid, stage: "uploaded", newUid, albums, tags, expectMs: captureMs };
    try {
      await finishReplacement(deps, e, () => {});
      return { status: "replaced", uid: newUid };
    } catch (err) {
      if (err instanceof CopyNotHidden) {
        await deps.trash([newUid]).catch((back) => note("trashing the copy that could not be kept hidden", back));
        return { status: "refused", reason: "hidden" };
      }
      if (e.stage === "carried") await deps.carry(newUid, uid).catch((back) => note("carrying back", back));
      note("replacing the original, kept as a copy", err);
      await inheritToCopy(deps, uid, newUid, albums, tags);
      return { status: "kept", uid: newUid, reason: err instanceof AlbumMissed ? "album" : "other" };
    }
  } finally {
    replacing.delete(uid);
  }
}

/** A live photo of the same name and bytes already marked as replacing it is an earlier try's upload and is reused; `framePath` is spent. */
export async function uploadFileAs(
  photos: any,
  path: string,
  as: FileAs,
  idleMs: number,
  framePath?: string,
  media?: ShellMediaInfo,
): Promise<string> {
  const mediaType = isImportMediaFile(path) ? importMediaType(path) : null;
  if (!mediaType) throw new Error("unsupported file type");
  const info = await stat(path);
  const sha1 = await sha1Of(path);
  const found: string[] = await untilIdle("findPhotoDuplicates", idleMs, () => photos.findPhotoDuplicates(as.name, async () => sha1));
  for (const uid of found) {
    if (uid === as.replaces) continue;
    const node = await freshNode(photos, uid, idleMs).catch((err) => {
      if (isStall(err)) throw err;
      return null;
    });
    if (node && !node.trashTime && replacedLinkOf(activeRevisionOf(node)?.claimedAdditionalMetadata) === linkOf(as.replaces)) return uid;
  }
  const video = mediaType.startsWith("video/");
  const facts = { ...(video ? await videoFactsOf(path) : {}), ...(await exifFactsOf(path)) };
  const dims =
    media?.width && media?.height
      ? { width: media.width, height: media.height }
      : sharpCanDecode(path, mediaType)
        ? await stillDimensions(path)
        : null;
  const own = mediaAttributes({
    width: dims?.width,
    height: dims?.height,
    durationSec: media?.durationSec,
    latitude: facts.latitude ?? as.place?.[0],
    longitude: facts.longitude ?? as.place?.[1],
    device: facts.device,
  });
  const thumbnails = await makeThumbnails(path, mediaType, framePath);
  const tags = [
    ...new Set([
      ...photoTagsFor(mediaType, as.name),
      ...((await fileHasMotionClip(path, mediaType)) ? [PhotoTag.MotionPhotos] : []),
      ...as.tags,
    ]),
  ];
  const stop = new AbortController();
  const uploader: any = await untilIdle(
    "getFileUploader",
    idleMs,
    () =>
      photos.getFileUploader(
        as.name,
        {
          mediaType,
          expectedSize: info.size,
          expectedSha1: sha1,
          modificationTime: info.mtime,
          captureTime: as.captureMs > 0 ? new Date(as.captureMs) : (facts.captureTime ?? info.mtime),
          tags,
          additionalMetadata: replacementAttributes(as.claimed, own, as.replaces),
        },
        stop.signal,
      ),
    () => stop.abort(),
  );
  const { nodeUid } = await untilIdle(
    "upload",
    idleMs * UPLOAD_STALLS,
    async (touch) => (await uploader.uploadFromStream(Readable.toWeb(createReadStream(path)) as any, thumbnails, touch)).completion(),
    () => stop.abort(),
  );
  if (!nodeUid || nodeUid === as.replaces) throw new Error("Drive did not keep a new copy");
  return nodeUid;
}

/** The one live photo of `name` with the bytes of `copy`, or null; throws when Drive cannot be asked. */
export async function photoOfDrop(photos: any, copy: string, name: string, idleMs: number): Promise<string | null> {
  const sha1 = await sha1Of(copy);
  const found: string[] = await untilIdle("findPhotoDuplicates", idleMs, () => photos.findPhotoDuplicates(name, async () => sha1));
  const live: string[] = [];
  for (const uid of found) {
    const node = await freshNode(photos, uid, idleMs).catch((err) => {
      if (isStall(err)) throw err;
      return null;
    });
    if (node && !node.trashTime) live.push(uid);
  }
  return live.length === 1 ? live[0]! : null;
}

function note(what: string, err: unknown): void {
  process.stderr.write(`[filereplace] ${what}: ${(err as Error)?.message ?? err}\n`);
}
