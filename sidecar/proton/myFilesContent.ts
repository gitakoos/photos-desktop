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

// A file of My files read whole into memory for the viewer, a text saved back as its next
// revision, and the web address of a Proton Docs or Sheets file. The reads and the revision
// check go through a client whose nodes come fresh from the server, so a change made on
// another device is seen.

import { createHash } from "node:crypto";

import { openDownloader, openVerifiedSeekable, UNVERIFIED, type OpenedSeekable } from "./downloadSlots.ts";
import { laneRead } from "./blockLanes.ts";
import { nameStamp } from "./editor.ts";
import { activeRevisionOf, nodeName } from "./nodes.ts";
import { namedMediaType, UNKNOWN_MEDIA_TYPE } from "./documentTypes.ts";
import { bytesRead, listZip, type RangeRead, type ZipListing } from "./zipListing.ts";
import type { HeldZip } from "./zipEntryStream.ts";

export const TOO_LARGE = "FILE_TOO_LARGE";
export const CHANGED = "REVISION_CHANGED";
const NOT_FOUND = "NOT_FOUND";

/** What the viewer reads: a text it may edit, or a document (PDF, Word) it only shows. */
export type ContentKind = "text" | "document";

/** The most a text may be, read or saved. */
export const TEXT_MAX = 2 * 1024 * 1024;
/** The most a document may be: the channel's budget for one hand-over (see `MAX_INMEMORY_ORIGINAL`). */
export const DOCUMENT_MAX = 16 * 1024 * 1024;

export const capOf = (kind: ContentKind): number => (kind === "text" ? TEXT_MAX : DOCUMENT_MAX);

const PROTON_DOC = "application/vnd.proton.doc";
const PROTON_SHEET = "application/vnd.proton.sheet";

export const isProtonNative = (mediaType: unknown): boolean => mediaType === PROTON_DOC || mediaType === PROTON_SHEET;

/** `checked` is false for bytes kept here under the revision the window named, not yet looked up on Drive. */
export type FileContent = { base64: string; revisionUid: string; size: number; checked?: boolean };
export type SavedText = { revisionUid: string; size: number; modifiedMs: number };

async function liveFile(client: any, uid: string): Promise<{ node: any; revisionUid: string }> {
  const node: any = await client.getNode(uid).catch(() => null);
  if (!node || node.trashTime || node.type !== "file") throw new Error(NOT_FOUND);
  const revisionUid = activeRevisionOf(node)?.uid;
  if (typeof revisionUid !== "string" || !revisionUid) throw new Error(NOT_FOUND);
  return { node, revisionUid };
}

/** Where the bytes of files opened before are kept, by node and revision. */
export type OpenedKeep = {
  get: (uid: string, revisionUid: string) => Buffer | null;
  put: (uid: string, revisionUid: string, bytes: Buffer) => void;
};

export type ReadOptions = {
  signal?: AbortSignal;
  keep?: OpenedKeep;
  /** The revision the window's listing names: kept bytes of it are handed over with no lookup on Drive. */
  known?: string;
  /** Bytes in so far, and the whole when it is known (0 when not). */
  progress?: (done: number, total: number) => void;
  now?: () => number;
};

/** How long each step of a read took, in ms; `download` is 0 when the bytes were kept here. */
export type ReadTimes = { node: number; download: number; kept: boolean };

/**
 * The file's active revision, whole. Over `cap` it is refused before anything is downloaded
 * when the size is claimed, and stopped as soon as it passes it when not. A download the SDK
 * could not verify throws, and its bytes are dropped. A revision opened before comes from
 * `keep` with no download; a new revision is a new key, so it is always read from Drive.
 */
export async function readContent(
  client: any,
  uid: string,
  kind: ContentKind,
  options: ReadOptions = {},
): Promise<FileContent & { times: ReadTimes }> {
  const { signal, keep, progress, known, now = Date.now } = options;
  const cap = capOf(kind);
  const began = now();
  const named = known ? keep?.get(uid, known) : null;
  if (known && named && named.length <= cap) {
    progress?.(named.length, named.length);
    return { base64: named.toString("base64"), revisionUid: known, size: named.length, checked: false, times: { node: 0, download: 0, kept: true } };
  }
  const { node, revisionUid } = await liveFile(client, uid);
  if (isProtonNative(node.mediaType)) throw new Error(NOT_FOUND);
  const claimed = Number(activeRevisionOf(node)?.claimedSize ?? node.totalStorageSize ?? 0);
  if (claimed > cap) throw new Error(TOO_LARGE);
  const nodeMs = now() - began;
  const kept = keep?.get(uid, revisionUid);
  if (kept && kept.length <= cap) {
    progress?.(kept.length, kept.length);
    return { base64: kept.toString("base64"), revisionUid, size: kept.length, times: { node: nodeMs, download: 0, kept: true } };
  }
  const bytes = await downloadRevision(client, uid, revisionUid, cap, signal, progress);
  const downloadMs = now() - began - nodeMs;
  keep?.put(uid, revisionUid, bytes);
  return { base64: bytes.toString("base64"), revisionUid, size: bytes.length, times: { node: nodeMs, download: downloadMs, kept: false } };
}

/** One revision of a file, whole, within `cap`; the progress counts the bytes as they come in. */
export async function downloadRevision(
  client: any,
  uid: string,
  revisionUid: string,
  cap: number,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<Buffer> {
  // The revision read is the one named, so the bytes and the revision uid handed back agree.
  const byRevision = { getFileDownloader: (_uid: string, s?: AbortSignal) => client.getFileRevisionDownloader(revisionUid, s) };
  const { downloader, unused } = await openDownloader(byRevision, uid, signal);
  const size = Number(downloader.getClaimedSizeInBytes?.() ?? 0);
  if (size > cap) {
    unused();
    throw new Error(TOO_LARGE);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  progress?.(0, size);
  const sink = new WritableStream<Uint8Array>({
    write(chunk) {
      total += chunk.byteLength;
      if (total > cap) throw new Error(TOO_LARGE);
      chunks.push(chunk);
      progress?.(total, size);
    },
  });
  await downloader.downloadToStream(sink).completion();
  return Buffer.concat(chunks);
}

/** Writes `bytes` as the file's next revision, refused with CHANGED once another revision is the active one. */
async function saveRevision(
  client: any,
  uid: string,
  bytes: Buffer,
  baseRevisionUid: string,
  look: { mediaType: (node: any) => string; thumbnails: Thumbnail[] },
  now: () => Date,
): Promise<SavedText> {
  const { node, revisionUid } = await liveFile(client, uid);
  if (isProtonNative(node.mediaType)) throw new Error(NOT_FOUND);
  if (revisionUid !== baseRevisionUid) throw new Error(CHANGED);
  const at = now();
  const metadata = {
    mediaType: look.mediaType(node),
    expectedSize: bytes.length,
    expectedSha1: createHash("sha1").update(bytes).digest("hex"),
    modificationTime: at,
  };
  const uploader = await client.getFileRevisionUploader(uid, metadata);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
  const controller = await uploader.uploadFromStream(stream, look.thumbnails);
  const done = await controller.completion();
  return { revisionUid: String(done?.nodeRevisionUid ?? ""), size: bytes.length, modifiedMs: at.getTime() };
}

/**
 * A text saved as the file's next revision, under its own name and media type. Refused with
 * CHANGED when the file's active revision is no longer `baseRevisionUid`: it changed since it
 * was opened, and saving would put that change out of sight.
 */
export async function saveText(client: any, uid: string, bytes: Buffer, baseRevisionUid: string, now = () => new Date()): Promise<SavedText> {
  if (bytes.length > TEXT_MAX) throw new Error(TOO_LARGE);
  const mediaType = (node: any) => {
    const named = namedMediaType(nodeName(node) || "", node.mediaType);
    return named === UNKNOWN_MEDIA_TYPE ? "text/plain" : named;
  };
  return saveRevision(client, uid, bytes, baseRevisionUid, { mediaType, thumbnails: [] }, now);
}

/** A small and a large preview of a picture, as Drive keeps them. */
export type Thumbnail = { type: number; thumbnail: Uint8Array };

/** The formats an edited photo is written back in, so a file keeps the type its name says. */
export type EditFormat = "jpeg" | "png" | "webp" | "tiff";

export const NOT_EDITABLE = "NOT_EDITABLE";

/**
 * What an edit of the file named `name` is saved as: the same format as the file, so its next
 * revision is still what its name says; null for a file that cannot be written back here (HEIC,
 * RAW, GIF and the like), which the viewer then offers no editor for.
 */
export function editTarget(name: string): { format: EditFormat; mediaType: string } | null {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext === "jpg" || ext === "jpeg" || ext === "jpe") return { format: "jpeg", mediaType: "image/jpeg" };
  if (ext === "png") return { format: "png", mediaType: "image/png" };
  if (ext === "webp") return { format: "webp", mediaType: "image/webp" };
  if (ext === "tif" || ext === "tiff") return { format: "tiff", mediaType: "image/tiff" };
  return null;
}

/** The most an edited photo may be, as it comes from the editor. */
export const EDIT_MAX = 64 * 1024 * 1024;

/**
 * An edited photo, made by the editor as a JPEG, written as the file's next revision in the
 * file's own format, with its previews, refused with CHANGED once the file moved on meanwhile.
 */
export async function saveEditedPhoto(
  client: any,
  uid: string,
  name: string,
  jpeg: Buffer,
  baseRevisionUid: string,
  tools: { encode: (jpeg: Buffer, format: EditFormat) => Promise<Buffer>; thumbnails: (picture: Buffer) => Promise<Thumbnail[]> },
  now = () => new Date(),
): Promise<SavedText> {
  const { bytes, mediaType, thumbnails } = await prepareEditedPhoto(name, jpeg, tools);
  return saveRevision(client, uid, bytes, baseRevisionUid, { mediaType: () => mediaType, thumbnails }, now);
}

/**
 * An edited photo saved as a new file in `parentUid`, beside the one it was made of: in that file's
 * format, named `<stem>_edit_<stamp>.<ext>`, with its previews.
 */
export async function saveEditedPhotoCopy(
  client: any,
  parentUid: string,
  name: string,
  jpeg: Buffer,
  tools: { encode: (jpeg: Buffer, format: EditFormat) => Promise<Buffer>; thumbnails: (picture: Buffer) => Promise<Thumbnail[]> },
  now = () => new Date(),
): Promise<{ uid: string; size: number; modifiedMs: number }> {
  const { bytes, mediaType, thumbnails } = await prepareEditedPhoto(name, jpeg, tools);
  const at = now();
  const uploader = await client.getFileUploader(parentUid, editCopyName(name, at), {
    mediaType,
    expectedSize: bytes.length,
    expectedSha1: createHash("sha1").update(bytes).digest("hex"),
    modificationTime: at,
  });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
  const done = await (await uploader.uploadFromStream(stream, thumbnails)).completion();
  return { uid: String(done?.nodeUid ?? ""), size: bytes.length, modifiedMs: at.getTime() };
}

/** The name of an edit saved beside `name`: its stem with `_edit_<stamp>`, its own extension. */
export function editCopyName(name: string, when: Date): string {
  const dot = name.lastIndexOf(".");
  const stem = (dot > 0 ? name.slice(0, dot) : name).trim() || "photo";
  return `${stem}_edit_${nameStamp(when)}${dot > 0 ? name.slice(dot) : ""}`;
}

/** An edited photo written in the file's own format with its previews, as its next revision is uploaded or queued. */
export async function prepareEditedPhoto(
  name: string,
  jpeg: Buffer,
  tools: { encode: (jpeg: Buffer, format: EditFormat) => Promise<Buffer>; thumbnails: (picture: Buffer) => Promise<Thumbnail[]> },
): Promise<{ bytes: Buffer; mediaType: string; thumbnails: Thumbnail[] }> {
  if (jpeg.length > EDIT_MAX) throw new Error(TOO_LARGE);
  const target = editTarget(name);
  if (!target) throw new Error(NOT_EDITABLE);
  const bytes = await tools.encode(jpeg, target.format);
  return { bytes, mediaType: target.mediaType, thumbnails: await tools.thumbnails(bytes) };
}

/** The address Proton Docs or Sheets opens the file at; NOT_FOUND for any other file. */
export async function webUrl(client: any, uid: string): Promise<string> {
  const { node } = await liveFile(client, uid);
  if (!isProtonNative(node.mediaType)) throw new Error(NOT_FOUND);
  const url = await client.experimental.getNodeUrl(uid);
  const fits = typeof url === "string" && url.startsWith("https://docs.proton.me/");
  process.stderr.write(`my files web link: ${node.mediaType === PROTON_SHEET ? "sheet" : "doc"} ${fits ? "docs.proton.me" : "refused"}\n`);
  if (!fits) throw new Error(NOT_FOUND);
  return url;
}

/** The file's current revision on Drive, for a window that showed kept bytes to check them against. */
export async function currentRevision(client: any, uid: string): Promise<string> {
  return (await liveFile(client, uid)).revisionUid;
}

/** Reads of a ranged stream at any offset, one at a time, as the stream has one position. */
function seekableRead(stream: OpenedSeekable["stream"]): RangeRead {
  let line: Promise<unknown> = Promise.resolve();
  return (offset, length) => {
    const next = line.then(async () => {
      await stream.seek(offset);
      const parts: Uint8Array[] = [];
      let got = 0;
      while (got < length) {
        const { value, done } = await stream.read(length - got);
        if (value?.byteLength) {
          parts.push(value);
          got += value.byteLength;
        }
        if (done || !value?.byteLength) break;
      }
      return new Uint8Array(Buffer.concat(parts));
    });
    line = next.catch(() => undefined);
    return next;
  };
}

/** What is done with a zip opened for range reads. */
export type ZipUse<T> = (read: RangeRead, size: number) => Promise<T>;

/** A zip on Drive held open for range reads checked against its signed block list; one that cannot be ranged is read whole, up to DOCUMENT_MAX. */
export async function holdZipOnDrive(client: any, uid: string, signal: AbortSignal | undefined, open: typeof openVerifiedSeekable = openVerifiedSeekable): Promise<HeldZip> {
  const opened = await open(client, uid, signal);
  if (opened === UNVERIFIED) throw new Error(UNVERIFIED);
  if (!opened || opened.size <= 0) {
    opened?.close();
    const { revisionUid } = await liveFile(client, uid);
    const bytes = await downloadRevision(client, uid, revisionUid, DOCUMENT_MAX, signal);
    return { read: bytesRead(bytes), size: bytes.length, close: () => {}, refused: () => false };
  }
  return { read: laneRead(opened) ?? seekableRead(opened.stream), size: opened.size, close: opened.close, refused: opened.refused };
}

/** A held zip given to `use`, then closed; a block that did not check out fails it. */
export async function useHeldZip<T>(held: Promise<HeldZip>, use: ZipUse<T>): Promise<T> {
  const zip = await held;
  try {
    const value = await use(zip.read, zip.size);
    if (zip.refused()) throw new Error(UNVERIFIED);
    return value;
  } finally {
    zip.close();
  }
}

/** A zip on Drive given to `use` as range reads: see `holdZipOnDrive`. */
export function openZipOnDrive<T>(
  client: any,
  uid: string,
  signal: AbortSignal | undefined,
  use: ZipUse<T>,
  open: typeof openVerifiedSeekable = openVerifiedSeekable,
): Promise<T> {
  return useHeldZip(holdZipOnDrive(client, uid, signal, open), use);
}

/** A zip's entries: only its end and its directory are downloaded. */
export function readZipListing(
  client: any,
  uid: string,
  signal?: AbortSignal,
  open: typeof openVerifiedSeekable = openVerifiedSeekable,
): Promise<ZipListing> {
  return openZipOnDrive(client, uid, signal, listZip, open);
}
