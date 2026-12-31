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

// Download engine.
//
// The bytes come from the SDK's `getFileDownloader`. Anything with a file for a
// destination streams straight to disk, so a large photo never sits in memory
// whole; only in-app video playback buffers, and a size cap bounds that.
//
// The mount's uid list is module state, the way the upload queue is. It is one
// account's data, so `resetDownloadState` drops it and the session calls that
// when it locks.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { randomUUID } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import {
  open as openAsync,
  readFile as readFileAsync,
  rename as renameAsync,
  writeFile as writeFileAsync,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { WritableStream } from "node:stream/web";

import { PhotoTag } from "@protontech/drive-sdk";

import { isOfflineReady } from "./offline.ts";
import { activeRevisionOf, nodeDurationMs, nodeName, toMillis } from "./nodes.ts";
import { SDK_STALL_MS, withStallGuard } from "./stallGuard.ts";
import { decryptOriginalTo, metaGet, metaPut, originalGet, originalSize } from "./store.ts";
import { guarded, writeChunk } from "./fileWrites.ts";
import { openDownloader, type OpenedDownloader } from "./downloadSlots.ts";
import { uprightJpeg } from "./uprightJpeg.ts";
import { heifJpeg } from "./heif.ts";
import { FILE_TYPES, RAW_EXTENSIONS } from "./fileTypes.ts";
import type { VideoSource } from "./videoStream.ts";

// Cap for in-memory video playback. A larger file would strain the sidecar heap
// and the JSON-RPC channel, so past it the app offers a download instead.
export const MAX_INMEMORY_VIDEO = 150 * 1024 * 1024;

/**
 * The size at which the viewer stops handing originals over the RPC channel and
 * stages them on disk instead.
 *
 * Measured on this machine, sealed-blob read + AES-GCM decrypt + base64 + JSON
 * round trip to the host, median of five: 5.5 ms/MB, near perfectly linear
 * (1 MB 5.5 ms, 5 MB 28 ms, 10 MB 55 ms, 16 MB 89 ms, 24 MB 104 ms, 64 MB 266 ms).
 * The host's gate is strictly one request in flight, so that time is exactly how
 * long an `Interactive` caller — the next photo's preview — can be held up behind
 * one transfer. 16 MiB is where that stays under 100 ms, which is the budget the
 * gate exists to defend, and it is above anything a camera writes as a JPEG or PNG.
 * Past it the staged-file route still wins on both counts, so it keeps that work.
 */
const MAX_INMEMORY_ORIGINAL = 16 * 1024 * 1024;

export type VideoBytes = { base64: string; mime: string };
export type MountItem = {
  uid: string;
  name: string;
  size: number;
  captureTime: number;
  favorite: boolean;
};
export type MountPage = { items: MountItem[]; total: number };
export type HydratedFile = { path: string; size: number };

/**
 * Where the viewer's full-resolution upgrade reports itself. `unsupported` is a
 * settled answer, not a failure: nothing on this machine can draw that format, so the
 * photo keeps its preview and nothing is downloaded.
 *
 * A ready original arrives by one of two routes (see `MAX_INMEMORY_ORIGINAL`):
 * `memory` hands back a token the host redeems for the bytes, and nothing decrypted
 * touches the disk; `file` names a staged file for the asset protocol to read. A file
 * carrying `decode` is one the webview cannot draw: the host decodes it first, and
 * `decode` names the codec family it needs, so a machine without that codec can stop asking.
 */
export type OriginalStatus =
  | { state: "loading" }
  | { state: "ready"; via: "memory"; token: string; size: number; mime: string }
  | { state: "ready"; via: "file"; path: string; size: number; decode?: string }
  | { state: "unsupported" }
  | { state: "error" };

// Save-to-folder progress. RPC is request/response, so this is state the UI polls,
// the way the upload queue is polled: a save returns at once and the counts climb
// here as each original lands, instead of one long call that reports only at the end.
export type SaveStatus = { running: boolean; total: number; done: number; failed: number };

let mountUids: { uid: string; captureTime: number; favorite: boolean }[] | null = null;

const saveState: SaveStatus = { running: false, total: 0, done: 0, failed: 0 };

/** The live save progress for the UI to poll. Cheap: it hands back the state as-is. */
export function getSaveStatus(): SaveStatus {
  return saveState;
}

/**
 * Drops the cached mount listing and the save progress, so one account's snapshot or
 * a finished run can never serve the next. The session calls this when it locks.
 */
export function resetDownloadState(): void {
  mountUids = null;
  dngBehindTiff.clear();
  saveState.running = false;
  saveState.total = 0;
  saveState.done = 0;
  saveState.failed = 0;
  // A locked account must leave no decrypted photo behind: drop the staged original
  // and empty the staging directory outright.
  releaseOriginal();
  clearViewDir();
}

/**
 * A cloud-provided name made safe as a bare file name in the destination folder.
 *
 * The name is chosen by whoever owns the photo, which for a shared-with-me item is
 * not the person saving it, so it is untrusted: the characters Windows forbids and any
 * path separator become "_", leading/trailing whitespace and dots are stripped, and an
 * empty result falls back to a fixed stem. Without this a name like "..\..\evil.jpg"
 * would escape the chosen folder when joined onto it. Mirrors the mount's own
 * `sanitize_name` (cloud_mount.rs) so both download modes name a file the same way.
 */
export function safeFileName(name: string): string {
  const cleaned = Array.from(name)
    .map((c) => ('\\/:*?"<>|'.includes(c) || c.charCodeAt(0) < 32 ? "_" : c))
    .join("");
  const trimmed = cleaned.trim().replace(/^\.+|\.+$/g, "").trim();
  if (!trimmed) return "photo";
  // `NUL.jpg` or `COM1` names a device, not a file, in any Windows folder.
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(trimmed) ? `_${trimmed}` : trimmed;
}

/** Every extension a photo or video is known by, lowercased with its dot. */
const MEDIA_EXTENSIONS = new Set(FILE_TYPES.map(([ext]) => `.${ext}`));

/** The extension a file of this media type is saved with when its name carries none: its first in the table. */
const EXTENSION_FOR_TYPE: Record<string, string> = {};
for (const [ext, mime] of FILE_TYPES) EXTENSION_FOR_TYPE[mime] ??= `.${ext}`;

/**
 * A photo's name that opens as a photo, whatever it was called in the cloud.
 *
 * The name is chosen by whoever uploaded the file, which for a shared album is someone
 * else, and the bytes behind it are whatever they uploaded. Saved or shown in a file
 * manager as `holiday.exe` or `invoice.pdf.lnk`, a double-click would run it. So a name
 * that does not end in a photo or video extension gets one: `holiday.exe.jpg`, which
 * opens in a viewer and, if the bytes are not a picture, fails there harmlessly.
 */
export function withMediaExtension(name: string, mediaType?: string | null): string {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : "";
  if (MEDIA_EXTENSIONS.has(ext)) return name;
  const type = (mediaType ?? "").toLowerCase();
  return name + (EXTENSION_FOR_TYPE[type] ?? (type.startsWith("video/") ? ".mp4" : ".jpg"));
}

/**
 * Mark a saved file as having come from the internet, as a browser marks a download, so
 * Windows' own checks (SmartScreen, Office's Protected View) treat it that way. Silent on
 * a disk with no alternate streams (FAT32, exFAT) and everywhere but Windows.
 */
export function markFromInternet(path: string): void {
  if (process.platform !== "win32") return;
  try {
    writeFileSync(`${path}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  } catch {
    /* no streams on this disk */
  }
}

/** A destination filename in `dir` that does not overwrite an existing file. */
function uniqueFileName(dir: string, name: string): string {
  if (!existsSync(join(dir, name))) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; i < 10000; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!existsSync(join(dir, candidate))) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}

// ---- Full-file download: in-memory video playback, and save-to-folder ----

/**
 * Full video bytes for in-app playback, kept in memory and returned as base64
 * so nothing decrypted is written to disk. Bounded by a size cap: a very large
 * file would strain the sidecar heap and the JSON-RPC channel, so past the cap
 * the caller is told to download the file instead.
 */
export async function getVideo(photos: any, uid: string): Promise<VideoBytes> {
  // Kept offline: the bytes are already in the sealed store, so playback needs no
  // network. Still bounded by the same cap, since the channel carries them either way,
  // and measured from the blob's length before anything is read, because reading it
  // costs the sealed bytes and the plaintext at once, the very cost the cap refuses.
  // Nothing filters a pin by media type, so a pinned trip video lands here as a matter
  // of course rather than as an edge case.
  if (isOfflineReady(uid)) {
    const storedSize = originalSize(uid);
    if (storedSize !== null && storedSize > MAX_INMEMORY_VIDEO) throw new Error("VIDEO_TOO_LARGE");
    const stored = originalGet(uid);
    if (stored) {
      if (stored.length > MAX_INMEMORY_VIDEO) throw new Error("VIDEO_TOO_LARGE");
      return { base64: stored.toString("base64"), mime: metaGet(uid)?.mediaType || "video/mp4" };
    }
  }
  const node = await photos.getNode(uid);
  const mime = (node as any).mediaType || "video/mp4";
  const { downloader, unused } = await openDownloader(photos, uid);
  const claimed = downloader.getClaimedSizeInBytes?.() ?? 0;
  if (claimed && claimed > MAX_INMEMORY_VIDEO) {
    unused();
    throw new Error("VIDEO_TOO_LARGE");
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  const stream = new WritableStream<Uint8Array>({
    write(chunk) {
      total += chunk.byteLength;
      if (total > MAX_INMEMORY_VIDEO) throw new Error("VIDEO_TOO_LARGE");
      chunks.push(chunk);
    },
  });
  await downloader.downloadToStream(stream as any).completion();
  return { base64: Buffer.concat(chunks).toString("base64"), mime };
}

/** The file name a photo is saved under: its cloud name made safe, with a media extension. */
export function savedName(node: any, uid: string): string {
  return withMediaExtension(safeFileName(nodeName(node) || uid), node?.mediaType);
}

/** When the photo was taken, else when it was uploaded, in milliseconds; 0 when neither is known. */
export function takenMillis(node: any): number {
  return toMillis(node?.photo?.captureTime) || toMillis(node?.creationTime);
}

/** Streams an opened download through `write`, which applies backpressure by returning a promise. */
export async function streamDownload(
  downloader: any,
  write: (chunk: Uint8Array) => Promise<void> | void,
  abort?: () => void,
): Promise<void> {
  const stream = new WritableStream<Uint8Array>({
    write: (chunk) => write(chunk),
    abort() {
      abort?.();
    },
  });
  await downloader.downloadToStream(stream as any).completion();
}

/**
 * Stream one original straight to the folder the user picked and return whether it
 * landed. The run continues past a single failure, and a partial file from a failed
 * download is removed. Never throws, so one bad file cannot sink the batch.
 */
async function saveOne(photos: any, uid: string, destDir: string): Promise<boolean> {
  let dest: string | null = null;
  let file: ReturnType<typeof createWriteStream> | null = null;
  let opened: OpenedDownloader | null = null;
  try {
    const node = await photos.getNode(uid);
    const name = uniqueFileName(destDir, savedName(node, uid));
    dest = join(destDir, name);
    opened = await openDownloader(photos, uid);
    const { downloader } = opened;
    file = guarded(createWriteStream(dest));
    const handle = file;
    await streamDownload(
      downloader,
      (chunk) => writeChunk(handle, chunk),
      () => handle.destroy(),
    );
    // Close the file ourselves and wait for the flush. Waiting on the SDK to call
    // the stream's close() could hang forever and, since RPC is serialized, froze
    // the whole app; end(cb) cannot.
    await new Promise<void>((resolve, reject) => {
      handle.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    markFromInternet(dest);
    // Stamp the file with the photo's original capture time so Explorer shows the
    // real date, not the moment it was downloaded.
    const whenMs = takenMillis(node);
    if (whenMs > 0) {
      try {
        utimesSync(dest, new Date(whenMs), new Date(whenMs));
      } catch {
        /* a timestamp failure must not fail the download */
      }
    }
    return true;
  } catch {
    opened?.unused();
    // Close our own write handle before deleting the partial file: on Windows an open
    // handle blocks the delete, so cleanup cannot lean on the SDK aborting the stream.
    if (file && !file.destroyed) {
      const handle = file;
      await new Promise<void>((resolve) => {
        handle.once("close", () => resolve());
        handle.destroy();
      });
    }
    if (dest) {
      try {
        rmSync(dest, { force: true });
      } catch {
        /* a cleanup failure must not mask the original error */
      }
    }
    return false;
  }
}

/**
 * Save the originals for the given photos into a folder the user picked, in the
 * background. Returns at once; the UI polls `getSaveStatus` for the climbing count.
 * This is what Download means with the Explorer mount off: there is no placeholder to
 * keep offline, so the photos become ordinary files the user owns. Streaming one file
 * at a time keeps the single RPC channel free for the polls and the rest of the app,
 * where one blocking call for the whole batch would hold it until the last byte.
 */
export function startSaveOriginals(photos: any, uids: string[], destDir: string): boolean {
  // One save at a time. The status is a single shared record, so a second run started
  // while one is going would reset its counters and interleave a second loop against
  // them, ending both polls early with wrong counts (and, into the same folder, a
  // filename-collision race that could clobber a file). Refuse instead; the caller
  // learns nothing started and can retry once the first finishes.
  if (saveState.running) return false;
  saveState.running = true;
  saveState.total = uids.length;
  saveState.done = 0;
  saveState.failed = 0;
  void (async () => {
    // The count is enough to follow a save in the log; never the photo names or the
    // destination path, which are the user's own.
    process.stderr.write(`[download] save start: ${uids.length} files\n`);
    try {
      for (const uid of uids) {
        if (await saveOne(photos, uid, destDir)) saveState.done++;
        else saveState.failed++;
      }
    } finally {
      saveState.running = false;
      process.stderr.write(`[download] save done: ${saveState.done}/${saveState.total} saved\n`);
    }
  })();
  return true;
}

/** How many metadata entries one turn handles before the background scan yields. */
const MOUNT_META_BATCH = 32;

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Names and claimed sizes for a page of mount photos, cache-first and in one round-trip.
 *
 * A node is immutable — a re-upload is a new uid — so once its name and the revision's
 * claimedSize are known they never change. The encrypted meta cache is therefore
 * authoritative whenever it holds a positive size: that value was written from the very
 * claimedSize this pass would compute, so the size the mount hands the reconcile guard is
 * byte-for-byte the cloud size either way.
 *
 * Cache misses — a fresh uid, or an entry the search index wrote before it recorded sizes
 * (name + media type, no size) — are resolved together through one `iterateNodes` call.
 * That decrypts each node exactly as a per-uid getNode would (getNode is a one-element
 * iterateNodes internally, sharing the same revision and the same XAttr size), so the
 * claimedSize is identical; batching only folds N round-trips into one. Each result is
 * written back with its size, so a later pass and the search index both reuse it and
 * neither decrypts the name again. A uid whose node carries no positive-size revision, or
 * that vanished server-side, is omitted — the same photos the old inline path skipped.
 */
export async function resolveMountMetaBatch(
  photos: any,
  uids: string[],
): Promise<Map<string, { name: string; size: number; mediaType: string | null }>> {
  const out = new Map<string, { name: string; size: number; mediaType: string | null }>();
  const missing: string[] = [];
  let checked = 0;
  for (const uid of uids) {
    const cached = metaGet(uid);
    if (cached && typeof cached.size === "number" && cached.size > 0) {
      out.set(uid, { name: cached.name || uid, size: cached.size, mediaType: cached.mediaType ?? null });
    } else {
      missing.push(uid);
    }
    if (++checked % MOUNT_META_BATCH === 0) await nextTurn();
  }
  if (missing.length === 0) return out;

  try {
    let seen = 0;
    for await (const node of withStallGuard(photos.iterateNodes(missing), SDK_STALL_MS, "iterateNodes")) {
      if (++seen % MOUNT_META_BATCH === 0) await nextTurn();
      const n: any = node;
      if (n.missingUid) continue; // vanished server-side
      const revision = activeRevisionOf(n);
      const size = Number(revision?.claimedSize ?? 0);
      if (size <= 0) continue; // no positive-size revision: never cache a zero
      const name = nodeName(n) || n.uid;
      // This decrypt already holds the revision, so take the video length off it while
      // it is here. The grid's own resolver then finds it cached and never spends a
      // second decrypt on a node the mount has already been through.
      metaPut(n.uid, {
        name,
        mediaType: n.mediaType ?? null,
        size,
        durationMs: nodeDurationMs(n) ?? 0,
      });
      out.set(n.uid, { name, size, mediaType: n.mediaType ?? null });
    }
  } catch {
    // A lookup that fails partway still returns what it resolved; the rest carry no size
    // yet, so they are simply left out of this page and retried on the next pass.
  }
  return out;
}

/**
 * Video lengths in milliseconds for a batch of uids, cache-first and in one round-trip.
 *
 * The SDK exposes no duration of its own: it lives in the node's decrypted extended
 * attributes, which means a node decrypt per video. So this rides the same encrypted
 * meta cache the mount and the search index already fill — a uid either of those has
 * been through is answered from disk with no lookup at all — and resolves whatever is
 * left through a single `iterateNodes`, never one call per photo.
 *
 * A resolved length is cached, and so is the absence of one (as a zero): an image, or a
 * video uploaded before the attribute existed, is asked about exactly once instead of on
 * every scroll past it. Only positive lengths are returned, because only those have a
 * pill to draw.
 */
export async function resolveDurationsBatch(
  photos: any,
  uids: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const missing: string[] = [];
  for (const uid of uids) {
    const cached = metaGet(uid);
    if (cached && typeof cached.durationMs === "number") {
      if (cached.durationMs > 0) out.set(uid, cached.durationMs);
    } else {
      missing.push(uid);
    }
  }
  if (missing.length === 0) return out;

  try {
    for await (const node of withStallGuard(photos.iterateNodes(missing), SDK_STALL_MS, "iterateNodes")) {
      const n: any = node;
      if (n.missingUid) continue; // vanished server-side
      const revision = activeRevisionOf(n);
      const size = Number(revision?.claimedSize ?? 0);
      const durationMs = nodeDurationMs(n) ?? 0;
      const name = nodeName(n) || n.uid;
      // A zero size is never written: the mount reads `size` as the cloud size and a
      // zero there would be taken for a real one.
      metaPut(n.uid, {
        name,
        mediaType: n.mediaType ?? null,
        durationMs,
        ...(size > 0 ? { size } : {}),
      });
      if (durationMs > 0) out.set(n.uid, durationMs);
    }
  } catch {
    // Whatever resolved before the failure still counts; the rest stay uncached and are
    // asked for again the next time those cells come round.
  }
  return out;
}

/**
 * Media types for a batch of uids, cache-first and in one round-trip.
 *
 * This is what tells the grid and the viewer that a photo is really a video. The tag
 * would be cheaper, since the timeline already carries it, but it is not the truth: a
 * file uploaded by a client that set no tag has none, and nothing about the tag being
 * absent says the file is a still. The media type is the file's own account of itself
 * and is the same for every client that ever wrote it.
 *
 * The timeline listing does not carry it. The server's photo listing returns the link id,
 * the capture time, the hashes and the tags, and nothing more, so it has to be resolved
 * per node. That is done here rather than by widening the timeline, which walks
 * the whole library: this rides the same encrypted meta cache the mount, the search index
 * and the duration resolver already fill, so a uid any of them has been through costs no
 * lookup at all, and the callers ask only for what is on screen.
 *
 * A resolved absence is cached as a null, so a node that will not answer is asked about
 * once rather than on every scroll past it.
 */
export async function resolveMediaTypesBatch(
  photos: any,
  uids: string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const missing: string[] = [];
  for (const uid of uids) {
    const cached = metaGet(uid);
    if (cached) out.set(uid, cached.mediaType);
    else missing.push(uid);
  }
  if (missing.length === 0) return out;

  try {
    for await (const node of withStallGuard(photos.iterateNodes(missing), SDK_STALL_MS, "iterateNodes")) {
      const n: any = node;
      if (n.missingUid) continue; // vanished server-side
      const revision = activeRevisionOf(n);
      const size = Number(revision?.claimedSize ?? 0);
      const mediaType = n.mediaType ?? null;
      // This decrypt already holds the revision, so the length and the claimed size go in
      // beside it: the grid's pill and the Explorer mount then find them cached and spend
      // no second decrypt on a node this has already been through.
      metaPut(n.uid, {
        name: nodeName(n) || n.uid,
        mediaType,
        durationMs: nodeDurationMs(n) ?? 0,
        ...(size > 0 ? { size } : {}),
      });
      out.set(n.uid, mediaType);
    }
  } catch {
    // Whatever resolved before the failure still counts; the rest stay uncached and are
    // asked for again the next time those cells come round.
  }
  return out;
}

/**
 * One page of cloud photos as {uid, name, size, captureTime} for the Explorer mount.
 * `offset === 0` (re)builds the lightweight uid list once (a single cheap timeline pass);
 * later pages slice it. Names and claimed sizes come from `resolveMountMetaBatch`, which
 * decrypts only the page's cache misses and does so in one lookup, so a startup with no
 * new photos does zero node decrypts and returns in milliseconds. Paging still lets the
 * Rust host release the RPC lock between pages so thumbnails keep loading on a cold run.
 */
export async function listForMount(
  photos: any,
  offset: number,
  limit: number,
  hidden: (uid: string) => boolean = () => false,
): Promise<MountPage> {
  if (offset === 0 || !mountUids) {
    const picks: { uid: string; captureTime: number; favorite: boolean }[] = [];
    for await (const item of withStallGuard(
      photos.iterateTimeline(),
      SDK_STALL_MS,
      "iterateTimeline(listForMount)",
    )) {
      const uid = (item as any).nodeUid ?? (item as any).uid;
      // A photo hidden in the app stays out of the folder too.
      if (!uid || hidden(uid)) continue;
      const ct = (item as any).captureTime;
      const tags: number[] = (item as any).tags ?? [];
      picks.push({
        uid,
        captureTime: ct instanceof Date ? ct.getTime() : Number(ct) * 1000,
        favorite: tags.includes(PhotoTag.Favorites),
      });
    }
    mountUids = picks;
  }

  const slice = mountUids.slice(offset, offset + limit);
  const resolved = await resolveMountMetaBatch(photos, slice.map((p) => p.uid));
  const items: MountItem[] = [];
  for (const p of slice) {
    const m = resolved.get(p.uid);
    if (m) {
      // Both drives show this name as a file a double-click opens, so it always ends
      // in what it is: see `withMediaExtension`.
      items.push({
        uid: p.uid,
        name: withMediaExtension(m.name, m.mediaType),
        size: m.size,
        captureTime: p.captureTime,
        favorite: p.favorite,
      });
    }
  }
  return { items, total: mountUids.length };
}

/**
 * The SHA-1 of each photo's current revision, as its uploader recorded it in the revision's
 * encrypted extended attributes (`Common.Digests.SHA1`), lowercase hex. A revision Drive
 * answered for without one is `null`; a photo it did not answer for is left out, so the host
 * tells "no digest" from "not known" and never takes the second for the first. Host-only: the
 * Explorer folder marks a downloaded copy in sync, or frees it, only on a matching digest.
 */
export async function mountDigests(photos: any, uids: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const asked = new Set(uids);
  if (uids.length === 0) return out;
  try {
    for await (const node of withStallGuard(photos.iterateNodes(uids), SDK_STALL_MS, "iterateNodes(digests)")) {
      const n: any = node;
      if (!n?.uid || !asked.has(n.uid)) continue;
      const revision = activeRevisionOf(n);
      if (!revision) continue;
      const sha1 = revision.claimedDigests?.sha1;
      out[n.uid] = typeof sha1 === "string" && /^[0-9a-f]{40}$/i.test(sha1) ? sha1.toLowerCase() : null;
    }
  } catch {
    // What was answered before the failure stands; the rest stays unknown.
  }
  return out;
}

/** What became of a photo the Explorer folder kept a copy of, once it left the listing. */
export type MountFate = "trashed" | "gone" | "hidden" | "present" | "unknown";

/**
 * Asks Drive itself what became of each photo, so the host lets go of a kept copy only on
 * a positive answer. Leaving the listing is not one: a page that failed, a node that could
 * not be read for a moment, or a sidecar that restarted mid-fill drops photos from it just
 * the same. A photo the lookup never answered for stays "unknown", and the host does nothing.
 *
 * A hidden photo is asked about too: "hidden" means hidden and still on Drive, the one answer
 * on which its copy leaves the plain folder whatever the mode. Hidden and in the trash answers
 * "trashed", hidden and deleted for good "gone", as for any photo, so a copy that is all that
 * is left of a hidden photo stays as the user's own.
 */
export async function mountFates(
  photos: any,
  uids: string[],
  hidden: (uid: string) => boolean = () => false,
): Promise<Record<string, MountFate>> {
  const out: Record<string, MountFate> = {};
  for (const uid of uids) out[uid] = "unknown";
  if (uids.length === 0) return out;
  try {
    for await (const node of withStallGuard(photos.iterateNodes(uids), SDK_STALL_MS, "iterateNodes(fates)")) {
      const n: any = node;
      if (n?.missingUid && n.missingUid in out) out[n.missingUid] = "gone";
      else if (n?.uid && n.uid in out) out[n.uid] = n.trashTime ? "trashed" : hidden(n.uid) ? "hidden" : "present";
    }
  } catch {
    // What was answered before the failure stands; the rest stays unknown.
  }
  return out;
}

/**
 * Stream one file's decrypted bytes to a temp file on disk and return its path,
 * for the host to transfer into the Explorer placeholder in small chunks. The full
 * file is never resident in memory: buffering it (plus a base64 copy for the RPC)
 * needed several times the file size at once, so a run of large videos starved the
 * single-threaded sidecar and stalled the whole app. Streaming keeps memory flat,
 * so there is also no size cap. The host deletes the temp file after the transfer.
 *
 * `dir` is the Linux drive's own staging folder: the sandbox's /tmp is a RAM-backed tmpfs
 * too small for a long video, so the host names a folder on disk instead. Only a folder
 * named for that purpose is taken, so this can never be pointed at anywhere else.
 */
export function hydrateDir(dir?: string): string {
  return dir && isAbsolute(dir) && basename(dir) === "pfp-hyd" ? dir : tmpdir();
}

/** A streamed download's state, by the file it is written to. */
type Streaming = { done: boolean; error: string | null; started: number; cancelled: boolean };
const streaming = new Map<string, Streaming>();

/**
 * Start downloading one file into `dir` and answer at once with where it is going: the
 * Linux drive serves the bytes while they arrive, so a video starts playing rather than
 * waiting for all of it. The file exists (empty) before this returns, and
 * `hydrateProgress` says when it is complete or failed. A failed one is deleted.
 */
export function startHydrate(photos: any, uid: string, dir?: string): { path: string } {
  const now = Date.now();
  for (const [path, s] of streaming) {
    if ((s.done || s.error) && now - s.started > 60 * 60_000) streaming.delete(path);
  }
  const base = hydrateDir(dir);
  if (base !== tmpdir()) mkdirSync(base, { recursive: true, mode: 0o700 });
  const dest = join(base, `pfp-hyd-${randomUUID()}.bin`);
  const state: Streaming = { done: false, error: null, started: now, cancelled: false };
  streaming.set(dest, state);
  const file = guarded(createWriteStream(dest, { fd: openSync(dest, "w", 0o600) }));
  void (async () => {
    try {
      const { downloader } = await openDownloader(photos, uid);
      const stream = new WritableStream<Uint8Array>({
        write(chunk) {
          // Refusing the next chunk is what stops a download nobody wants any more.
          if (state.cancelled) throw new Error("cancelled");
          return writeChunk(file, chunk);
        },
        abort() {
          file.destroy();
        },
      });
      await downloader.downloadToStream(stream as any).completion();
      await new Promise<void>((resolve, reject) => {
        file.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
      state.done = true;
    } catch (e) {
      if (!file.destroyed) {
        await new Promise<void>((resolve) => {
          file.once("close", () => resolve());
          file.destroy();
        });
      }
      rmSync(dest, { force: true });
      state.error = (e as Error).message || "download failed";
    }
  })();
  return { path: dest };
}

/** Stop a download `startHydrate` began, when its file has been let go of. */
export function cancelHydrate(path: string): void {
  const s = streaming.get(path);
  if (s && !s.done) s.cancelled = true;
}

/** Where a download `startHydrate` began stands. An unknown path reads as failed. */
export function hydrateProgress(path: string): { done: boolean; error: string | null } {
  const s = streaming.get(path);
  if (!s) return { done: false, error: "unknown download" };
  return { done: s.done, error: s.error };
}

export async function hydrateFile(photos: any, uid: string, dir?: string): Promise<HydratedFile> {
  const base = hydrateDir(dir);
  if (base !== tmpdir()) mkdirSync(base, { recursive: true, mode: 0o700 });
  const dest = join(base, `pfp-hyd-${randomUUID()}.bin`);
  const { downloader } = await openDownloader(photos, uid);
  const file = guarded(createWriteStream(dest));
  let total = 0;
  const stream = new WritableStream<Uint8Array>({
    write(chunk) {
      total += chunk.byteLength;
      // Respect backpressure so a large file cannot balloon the write buffer.
      return writeChunk(file, chunk);
    },
    abort() {
      file.destroy();
    },
  });
  try {
    await downloader.downloadToStream(stream as any).completion();
    // Close ourselves and wait for the flush; end(cb) cannot hang the way waiting
    // on the SDK to call the stream's close() could (which froze the serial RPC).
    await new Promise<void>((resolve, reject) => {
      file.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
  } catch (e) {
    // Close our own handle and WAIT for it before deleting: on Windows an open handle
    // blocks the delete, so a bare destroy() then rmSync races the still-open fd, fails,
    // and strands a partial decrypted file (swept only at next startup). Same
    // close-before-delete the save path uses.
    if (!file.destroyed) {
      const handle = file;
      await new Promise<void>((resolve) => {
        handle.once("close", () => resolve());
        handle.destroy();
      });
    }
    try {
      rmSync(dest, { force: true });
    } catch {
      /* a cleanup failure must not mask the original error */
    }
    throw e;
  }
  return { path: dest, size: total };
}

// ---- Full-resolution originals for the viewer ----
//
// The viewer shows three things in turn: the grid thumbnail at once, then the Type2
// preview, then the photo's own bytes. That last step is a whole file, so it never
// travels over the JSON-RPC channel — base64 would inflate it by a third and pin the
// single channel for the whole transfer. It is streamed to a temp file exactly the way
// a placeholder hydration is, and the webview reads that file over the asset protocol.
//
// The transfer runs OFF the channel too: `getOriginal` starts it and returns at once,
// and the viewer polls the same call for the outcome, the way a save-to-folder run is
// polled. A blocking call would hold the channel for the length of a 50 MB download and
// stall the next photo's preview behind it.
//
// Exactly one original exists at a time. Asking for a different photo aborts the one in
// flight and deletes its file, so decrypted copies never pile up on disk.

/**
 * Where the decrypted originals are staged. A directory of its own, rather than loose
 * files in the temp dir: it lets the asset protocol be scoped to that one folder instead
 * of anywhere the app can write, and it lets the startup sweep empty the lot outright.
 */
// One fixed folder in the app. The tests give each of their processes its own through
// PFP_VIEW_DIR, since test files run side by side and one file's sweep would otherwise
// delete what another is in the middle of writing.
export const VIEW_DIR = process.env.PFP_VIEW_DIR || join(tmpdir(), "pfp-view");

/**
 * What the webview can actually draw. HEIC, RAW and TIFF are absent: the browser engine
 * cannot decode them, so they take `originalRoute`'s other routes or keep their preview.
 * SVG is left off as well; a photo library has no use for it and it is the one image
 * type that carries markup.
 */
const VIEWABLE_MEDIA = new Set([
  "image/jpeg",
  "image/jpg",
  "image/pjpeg",
  "image/png",
  "image/apng",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-ms-bmp",
]);

const VIEWABLE_EXT = new Set(["jpg", "jpeg", "jpe", "png", "apng", "gif", "webp", "avif", "bmp"]);

/** The extension of `name`, lowercased, or "" when it has none. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/**
 * Whether the webview can draw this photo's own bytes.
 *
 * Either signal is enough. The media type is the better one, but a photo stored without
 * one — or with a generic one a re-upload stamped on it — would never upgrade if that
 * were the only test, so the filename extension can vouch for it too. A format neither
 * signal recognises is refused: keeping the preview beats downloading a file that cannot
 * be drawn.
 */
export function isViewableOriginal(mediaType: string | null | undefined, name: string): boolean {
  const mt = (mediaType ?? "").toLowerCase().split(";")[0].trim();
  return VIEWABLE_MEDIA.has(mt) || VIEWABLE_EXT.has(extensionOf(name));
}

const TIFF_MEDIA = new Set(["image/tiff", "image/tif", "image/x-tiff"]);
const TIFF_EXT = new Set(["tif", "tiff"]);

/** Media type to staged extension for the HEIF family and DNG. */
const DECODE_MEDIA: Record<string, string> = {
  "image/heic": "heic",
  "image/heic-sequence": "heic",
  "image/heif": "heif",
  "image/heif-sequence": "heif",
  "image/x-adobe-dng": "dng",
  "image/dng": "dng",
};
const DECODE_EXT = new Set(["heic", "heif", "hif", "dng"]);

/** Stills only the app's ffmpeg draws here, by media type and by extension, staged under the extension. */
const FFMPEG_MEDIA: Record<string, string> = { "image/jxl": "jxl" };
const FFMPEG_EXT = new Set(["jxl"]);

/** A camera RAW's media type to the extension it is staged under, the first the upload's table names for it. */
const RAW_MEDIA: Record<string, string> = Object.fromEntries(
  FILE_TYPES.filter(([ext]) => RAW_EXTENSIONS.has(ext))
    .map(([ext, mime]) => [mime, ext])
    .reverse(),
);

/**
 * What the host needs for a staged extension: a codec for the HEIF family or for DNG, and
 * nothing for any other camera RAW, which it draws from the preview the file embeds.
 */
export type CodecFamily = "heif" | "dng" | "raw";

function codecFamily(stagedExt: string): CodecFamily {
  if (stagedExt === "dng") return "dng";
  return RAW_EXTENSIONS.has(stagedExt) ? "raw" : "heif";
}

function mediaTypeOnly(mediaType: string | null | undefined): string {
  return (mediaType ?? "").toLowerCase().split(";")[0].trim();
}

/** `heif` is a HEIC or HEIF still the sidecar turns into a JPEG with the app's ffmpeg. */
export type OriginalRoute = "view" | "transcode" | "decode" | "heif";

/**
 * `decode` is the host: a camera RAW on every platform (a DNG through WIC on Windows first, any
 * other RAW by its largest embedded preview), and a HEIC only on Windows, through WIC. Null keeps
 * the preview.
 */
export function originalRoute(
  mediaType: string | null | undefined,
  name: string,
  platform: NodeJS.Platform = process.platform,
): OriginalRoute | null {
  if (isViewableOriginal(mediaType, name)) return "view";
  const mt = mediaTypeOnly(mediaType);
  const ext = extensionOf(name);
  // A RAW is mostly a TIFF whose first image is only a thumbnail, so its name, or a DNG's type, outranks a TIFF label.
  if (RAW_EXTENSIONS.has(ext) || DECODE_MEDIA[mt] === "dng") return "decode";
  if (TIFF_EXT.has(ext) || TIFF_MEDIA.has(mt)) return "transcode";
  if (mt in RAW_MEDIA) return "decode";
  if (mt in DECODE_MEDIA || DECODE_EXT.has(ext)) return platform === "win32" ? "decode" : "heif";
  if (mt in FFMPEG_MEDIA || FFMPEG_EXT.has(ext)) return "heif";
  return null;
}

// Photos whose TIFF label turned out to hide a DNG, so a later open routes them as one without downloading first.
const dngBehindTiff = new Set<string>();

/** The name a photo is routed by: a DNG found behind a TIFF label is taken by its DNG extension. */
function routingName(uid: string, name: string): string {
  return dngBehindTiff.has(uid) ? `${name}.dng` : name;
}

function routeFor(
  mediaType: string | null | undefined,
  name: string,
  noCodec: readonly string[],
): OriginalRoute | null {
  const route = originalRoute(mediaType, name);
  if (route !== "decode") return route;
  const family = codecFamily(stagedExtension(mediaType, name, route));
  if (!noCodec.includes(family)) return route;
  // Windows without the HEIF or HEVC extension: the app's own ffmpeg draws a HEIC instead.
  return family === "heif" ? "heif" : null;
}

/** A real extension for the staged file, so its type is right even without magic bytes. */
function stagedExtension(mediaType: string | null | undefined, name: string, route: OriginalRoute): string {
  const ext = extensionOf(name);
  const mt = mediaTypeOnly(mediaType);
  if (route === "heif" && (FFMPEG_EXT.has(ext) || mt in FFMPEG_MEDIA)) return FFMPEG_EXT.has(ext) ? ext : FFMPEG_MEDIA[mt];
  if (route === "decode" && RAW_EXTENSIONS.has(ext)) return ext;
  if (route === "decode" && mt in RAW_MEDIA) return RAW_MEDIA[mt];
  if (route === "decode" || route === "heif") return DECODE_EXT.has(ext) ? ext : (DECODE_MEDIA[mt] ?? "heic");
  if (route === "transcode") return TIFF_EXT.has(ext) ? ext : "tif";
  if (VIEWABLE_EXT.has(ext)) return ext;
  return mt.startsWith("image/") ? mt.slice("image/".length).replace(/[^a-z0-9]/g, "") || "img" : "img";
}

/** JPEG quality of a transcoded original: high enough that a full-size view keeps its detail. */
export const TRANSCODED_QUALITY = 92;

/** Turn an original the webview cannot draw into an upright JPEG it can, at its own size. */
async function transcodeForView(source: Buffer | string): Promise<Buffer> {
  return (await uprightJpeg(source, TRANSCODED_QUALITY)).data;
}

/** The TIFF tag only a DNG carries in its first directory. */
const DNG_VERSION_TAG = 0xc612;

/** Whether a TIFF's first directory names it a DNG; `read` returns what exists of `length` bytes at `offset`. */
export async function hasDngSignature(read: (offset: number, length: number) => Promise<Buffer>): Promise<boolean> {
  const header = await read(0, 8);
  if (header.length < 8) return false;
  const order = header.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return false;
  const le = order === "II";
  const u16 = (b: Buffer, at: number) => (le ? b.readUInt16LE(at) : b.readUInt16BE(at));
  if (u16(header, 2) !== 42) return false;
  const ifd = le ? header.readUInt32LE(4) : header.readUInt32BE(4);
  const countBytes = await read(ifd, 2);
  if (countBytes.length < 2) return false;
  const count = Math.min(u16(countBytes, 0), 1024);
  const entries = await read(ifd + 2, count * 12);
  for (let at = 0; at + 12 <= entries.length; at += 12) {
    if (u16(entries, at) === DNG_VERSION_TAG) return true;
  }
  return false;
}

async function isDngEntry(entry: ViewEntry): Promise<boolean> {
  const bytes = entry.bytes;
  if (bytes) return hasDngSignature(async (offset, length) => bytes.subarray(offset, offset + length));
  if (!entry.path) return false;
  const handle = await openAsync(entry.path, "r");
  try {
    return await hasDngSignature(async (offset, length) => {
      const out = Buffer.alloc(length);
      const { bytesRead } = await handle.read(out, 0, length, offset);
      return out.subarray(0, bytesRead);
    });
  } finally {
    await handle.close();
  }
}

/** Hand a DNG that arrived on the TIFF route to the host, staged under the extension it decodes. */
async function rerouteToHost(entry: ViewEntry): Promise<void> {
  const dest = join(VIEW_DIR, `${randomUUID()}.dng`);
  mkdirSync(VIEW_DIR, { recursive: true });
  const bytes = entry.bytes;
  const staged = entry.path;
  entry.route = "decode";
  entry.path = dest;
  entry.bytes = null;
  if (bytes) await writeFileAsync(dest, bytes);
  else if (staged) await renameAsync(staged, dest);
  else throw new Error("NO_SOURCE");
}

/** Extension to media type, for a photo stored without one the webview can use. */
const EXT_MEDIA: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  png: "image/png",
  apng: "image/apng",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
};

/**
 * What the host should label the bytes as. The stored media type wins; a photo
 * without a usable one falls back to its extension, and to JPEG past that — the
 * route is only ever taken for a format `isViewableOriginal` already vouched for.
 */
function mediaTypeFor(mediaType: string | null | undefined, name: string): string {
  const mt = mediaTypeOnly(mediaType);
  if (VIEWABLE_MEDIA.has(mt)) return mt;
  return EXT_MEDIA[extensionOf(name)] ?? "image/jpeg";
}

type ViewEntry = {
  uid: string;
  status: OriginalStatus;
  route: OriginalRoute;
  /** The codec families the host has no decoder for, as the viewer reported them. */
  noCodec: readonly string[];
  /** The staged plaintext file, when this one took the file route. */
  path: string | null;
  /** The decrypted bytes, when this one took the in-memory route. */
  bytes: Buffer | null;
  /** A transcoded original's JPEG: what the token serves, while `bytes` stays the original for readers. */
  shown: Buffer | null;
  /** A transcoded JPEG too large for the channel, staged beside the original for the asset protocol. */
  shownPath: string | null;
  /**
   * What the host redeems for those bytes. Unguessable and single-photo, so a URL
   * the webview kept from an earlier photo resolves to nothing rather than to
   * whatever is staged now.
   */
  token: string | null;
  /** The host's upright JPEG of a `decode` original once the viewer reports it; `path` null when the host could not make one. */
  hostJpeg: { path: string | null } | null;
  /** The extension its original is staged under, which tells the app's ffmpeg what a `heif` still is. */
  stagedExt: string;
};

function viewEntry(
  uid: string,
  status: OriginalStatus,
  route: OriginalRoute = "view",
  noCodec: readonly string[] = [],
): ViewEntry {
  return { uid, status, route, noCodec, path: null, bytes: null, shown: null, shownPath: null, token: null, hostJpeg: null, stagedExt: "" };
}

/** Delete whatever this entry staged on disk. */
function dropStaged(entry: ViewEntry): void {
  if (entry.path) removeStaged(entry.path);
  if (entry.shownPath) removeStaged(entry.shownPath);
}

/** Delete a failed entry's files, and mark it failed if the viewer is still on it. */
function failEntry(entry: ViewEntry): void {
  dropStaged(entry);
  if (viewing !== entry) return;
  entry.path = null;
  entry.bytes = null;
  entry.shown = null;
  entry.shownPath = null;
  entry.token = null;
  entry.status = { state: "error" };
}

/** Keep the preview for good: nothing here can draw this photo, so its downloaded bytes go. */
function settleUnsupported(entry: ViewEntry): void {
  dropStaged(entry);
  entry.path = null;
  entry.bytes = null;
  entry.status = { state: "unsupported" };
}

async function settleReady(entry: ViewEntry, size: number, mime: string): Promise<void> {
  if (entry.route === "transcode" && (await isDngEntry(entry))) {
    dngBehindTiff.add(entry.uid);
    if (entry.noCodec.includes("dng")) return settleUnsupported(entry);
    await rerouteToHost(entry);
  }
  if (entry.route === "transcode" || entry.route === "heif") {
    const source = entry.bytes ?? entry.path;
    if (!source) throw new Error("NO_SOURCE");
    const shown =
      entry.route === "heif" ? await heifJpeg(source, undefined, undefined, entry.stagedExt || "heic") : await transcodeForView(source);
    if (viewing !== entry) return;
    if (shown.length <= MAX_INMEMORY_ORIGINAL) {
      entry.shown = shown;
      entry.token = randomUUID();
      entry.status = { state: "ready", via: "memory", token: entry.token, size: shown.length, mime: "image/jpeg" };
      return;
    }
    // Past the channel's budget the JPEG takes the staged-file route, as an original of that size does.
    const dest = join(VIEW_DIR, `${randomUUID()}.jpg`);
    mkdirSync(VIEW_DIR, { recursive: true });
    entry.shownPath = dest; // recorded before the first byte, so a release can clean up
    await writeFileAsync(dest, shown);
    if (viewing !== entry) return;
    entry.status = { state: "ready", via: "file", path: dest, size: shown.length };
  } else if (entry.bytes) {
    entry.token = randomUUID();
    entry.status = { state: "ready", via: "memory", token: entry.token, size, mime };
  } else if (entry.path) {
    entry.status = { state: "ready", via: "file", path: entry.path, size };
    if (entry.route === "decode") entry.status.decode = codecFamily(extensionOf(entry.path));
  } else {
    throw new Error("NO_SOURCE");
  }
}

// The one original that exists at a time. Replacing it is what cancels the previous
// transfer: every step of a transfer checks that it is still the current entry.
let viewing: ViewEntry | null = null;

/**
 * The original the viewer holds for `uid`, once it has it: the bytes in memory, or the staged file
 * read back. Waits while it is still arriving; null when the viewer is on another photo, so the
 * caller fetches its own.
 */
export async function viewedOriginal(uid: string, waitMs = VIEWED_WAIT_MS): Promise<Buffer | null> {
  return readViewed(uid, waitMs, false);
}

/**
 * As `viewedOriginal`, but in a form sharp decodes: for a photo only the host can decode, the
 * upright JPEG it made at full size, waited for until the viewer reports it; null when it has none.
 */
export async function viewedDecodableOriginal(uid: string, waitMs = VIEWED_WAIT_MS): Promise<Buffer | null> {
  return readViewed(uid, waitMs, true);
}

/** The name the host gives the JPEG it decodes a staged original to; must match `staged_name` in the host. */
const HOST_JPEG_NAME = /^local-[0-9a-f]{32}\.jpg$/;

/**
 * The viewer's report of the host's decode of `uid`'s staged original: the JPEG's file name in
 * the staging folder, or null when the host could not decode it. Only a name, so nothing outside
 * the folder is ever read; the host keeps and deletes the file itself.
 */
export function noteHostDecoded(uid: string, name: string | null): void {
  const entry = viewing;
  if (!entry || entry.uid !== uid || entry.route !== "decode" || entry.status.state !== "ready") return;
  entry.hostJpeg = { path: name && HOST_JPEG_NAME.test(name) ? join(VIEW_DIR, name) : null };
}

async function readViewed(uid: string, waitMs: number, decodableOnly: boolean): Promise<Buffer | null> {
  const awaitingHost = (e: ViewEntry) => decodableOnly && e.route === "decode" && !e.hostJpeg;
  let seen = false;
  const pending = (): boolean => {
    const e = viewing;
    if (e?.uid === uid) seen = true;
    // A pixel reader can start before the viewer asks for the original; one let go of ends the wait.
    if (!e) return decodableOnly && !seen;
    return e.uid === uid && (e.status.state === "loading" || (e.status.state === "ready" && awaitingHost(e)));
  };
  const until = Date.now() + waitMs;
  while (pending() && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const entry = viewing;
  if (!entry || entry.uid !== uid || entry.status.state !== "ready") return null;
  const hostDecodes = decodableOnly && entry.route === "decode";
  if (!hostDecodes && entry.bytes) return entry.bytes;
  const path = hostDecodes ? (entry.hostJpeg?.path ?? null) : entry.path;
  if (!path) return null;
  try {
    return await readFileAsync(path);
  } catch {
    return null;
  }
}

/** How long a read waits for the original the viewer is still fetching. */
const VIEWED_WAIT_MS = 20_000;

/**
 * Delete a staged original, retrying for about a minute. On Windows a file cannot be deleted
 * while it is open, and the webview may still be reading the one it was just handed, or the
 * host still decoding it, so a first attempt can legitimately fail. After the retries the
 * startup sweep is the backstop: a decrypted photo is never left on disk on purpose.
 */
function removeStaged(path: string, attempt = 0): void {
  try {
    rmSync(path, { force: true });
  } catch {
    if (attempt < 15) {
      setTimeout(() => removeStaged(path, attempt + 1), Math.min(200 * 2 ** attempt, 5000)).unref();
    }
  }
}

const SEALED_PIECE = 1024 * 1024;

/**
 * A video kept offline past the in-memory cap, played a range at a time: the sealed copy is
 * decrypted and checked whole into the staging folder first, then read from there until closed.
 */
export async function sealedVideo(uid: string, mime: string): Promise<VideoSource> {
  mkdirSync(VIEW_DIR, { recursive: true });
  const path = join(VIEW_DIR, `${randomUUID()}.video`);
  let size: number;
  try {
    size = await decryptOriginalTo(uid, path);
  } catch (e) {
    removeStaged(path);
    throw e;
  }
  const file = await openAsync(path, "r");
  let closed = false;
  return {
    size,
    mime,
    async *read(start, end, gone) {
      for (let at = start; at <= end && !gone.aborted && !closed; at += SEALED_PIECE) {
        const piece = Buffer.alloc(Math.min(SEALED_PIECE, end + 1 - at));
        const { bytesRead } = await file.read(piece, 0, piece.length, at);
        if (bytesRead < piece.length) throw new Error("video shorter than stored");
        yield piece;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      void file.close().finally(() => removeStaged(path));
    },
  };
}

/** Empty the staging directory. Used when an account locks, and on a fresh start. */
export function clearViewDir(): void {
  try {
    rmSync(VIEW_DIR, { recursive: true, force: true });
  } catch {
    /* a sweep failure must not fail the caller; startup sweeps it again */
  }
}

/**
 * Stream one original for the viewer. Detached: the caller returns to the app
 * immediately and the entry's status carries the outcome. Aborts as soon as the viewer
 * moves on, so stepping through photos never pays for bytes nobody will look at.
 *
 * Ordinary photos are collected in memory and handed to the host over the channel, so
 * no decrypted copy is written anywhere. The staged-file route is kept for the ones too
 * large for that (see `MAX_INMEMORY_ORIGINAL`), and for a photo whose claimed size is
 * unknown, since guessing wrong there is what the spill below has to catch.
 */
async function streamOriginal(
  photos: any,
  entry: ViewEntry,
  ext: string,
  mime: string,
): Promise<void> {
  const dest = join(VIEW_DIR, `${randomUUID()}.${ext}`);
  let file: ReturnType<typeof createWriteStream> | null = null;
  let buffered: Buffer[] | null = null;
  let opened: OpenedDownloader | null = null;
  try {
    opened = await openDownloader(photos, entry.uid);
    const { downloader } = opened;
    if (viewing !== entry) {
      opened.unused(); // moved on while the downloader was being set up
      return;
    }

    const claimed = Number(downloader.getClaimedSizeInBytes?.() ?? 0);
    // Unknown size takes the file route: it is the one that cannot be caught out by
    // a photo that turns out to be far larger than it claimed. The host decodes only
    // from a file, so a photo it decodes always takes that route.
    if (claimed > 0 && claimed <= MAX_INMEMORY_ORIGINAL && entry.route !== "decode") buffered = [];

    /**
     * Move to the staged file, carrying over whatever is already buffered. The
     * carried write does not wait on drain the way the steady-state one below does:
     * what it hands over is bounded by `MAX_INMEMORY_ORIGINAL`, so it is one finite
     * burst rather than something that could grow with the file.
     */
    const spill = async (chunks: Buffer[]): Promise<void> => {
      mkdirSync(VIEW_DIR, { recursive: true });
      file = guarded(createWriteStream(dest));
      entry.path = dest; // recorded before the first byte, so an abort can clean up
      for (const chunk of chunks) file.write(chunk);
      buffered = null;
    };

    if (!buffered) await spill([]);

    let total = 0;
    const stream = new WritableStream<Uint8Array>({
      async write(chunk) {
        if (viewing !== entry) throw new Error("SUPERSEDED");
        total += chunk.byteLength;
        if (buffered) {
          buffered.push(Buffer.from(chunk));
          // The claimed size was wrong and this no longer belongs in memory. Carry
          // what we have to disk and finish there rather than fail the upgrade.
          if (total > MAX_INMEMORY_ORIGINAL) await spill(buffered);
          return;
        }
        const handle = file as ReturnType<typeof createWriteStream>;
        // Respect backpressure so a large file cannot balloon the write buffer.
        return writeChunk(handle, chunk);
      },
      abort() {
        file?.destroy();
      },
    });
    await downloader.downloadToStream(stream as any).completion();

    if (file) {
      const handle: ReturnType<typeof createWriteStream> = file;
      // Close ourselves and wait for the flush; end(cb) cannot hang the way waiting on
      // the SDK to call the stream's close() could.
      await new Promise<void>((resolve, reject) => {
        handle.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
    }

    if (viewing !== entry) {
      if (file) removeStaged(dest);
      return;
    }
    if (buffered) entry.bytes = Buffer.concat(buffered);
    await settleReady(entry, total, mime);
    if (viewing !== entry) {
      dropStaged(entry);
      return;
    }
    // The byte count and the route are enough to follow an upgrade in the log; never
    // the photo itself.
    process.stderr.write(
      `[view] original ready: ${total} bytes via ${entry.status.state === "ready" ? entry.status.via : "none"}, ${entry.route}\n`,
    );
  } catch {
    opened?.unused();
    // Close our own write handle before deleting: on Windows an open handle blocks the
    // delete, so cleanup cannot lean on the SDK aborting the stream.
    if (file) {
      const handle: ReturnType<typeof createWriteStream> = file;
      if (!handle.destroyed) {
        await new Promise<void>((resolve) => {
          handle.once("close", () => resolve());
          handle.destroy();
        });
      }
      removeStaged(dest);
    }
    failEntry(entry);
  }
}

/**
 * Bring a pinned original out of the sealed store for the viewer, off the channel.
 *
 * The other half of `openOffline`. Past the in-memory cap the bytes cannot go over the
 * channel, but the photo still has to open with no network, which is the whole reason
 * it was pinned. So it takes the same staged-file route the network path takes at this
 * size: the same folder, the same naming, and the same cleanup, which is what lets a
 * release, a lock and the host's startup sweep take it without knowing where it came
 * from. A photo the host decodes is staged the same way at any size, and a TIFF under
 * the cap is transcoded from memory. Detached like the network path too, so a large
 * decrypt never holds the channel.
 */
async function stageOffline(entry: ViewEntry): Promise<void> {
  const meta = metaGet(entry.uid);
  const name = routingName(entry.uid, meta?.name ?? "");
  const ext = stagedExtension(meta?.mediaType, name, entry.route);
  entry.stagedExt = ext;
  const dest = join(VIEW_DIR, `${randomUUID()}.${ext}`);
  try {
    const stored = originalSize(entry.uid);
    let size: number;
    if ((entry.route === "transcode" || entry.route === "heif") && stored !== null && stored <= MAX_INMEMORY_ORIGINAL) {
      entry.bytes = originalGet(entry.uid);
      if (!entry.bytes) throw new Error("NOT_STORED");
      size = entry.bytes.length;
    } else {
      mkdirSync(VIEW_DIR, { recursive: true });
      entry.path = dest; // recorded before the first byte, so a release can clean up
      size = await decryptOriginalTo(entry.uid, dest, () => viewing !== entry);
    }
    if (viewing === entry) await settleReady(entry, size, mediaTypeFor(meta?.mediaType, name));
    if (viewing !== entry) {
      dropStaged(entry);
      return;
    }
    process.stderr.write(
      `[view] offline original ready: ${size} bytes via ${entry.status.state === "ready" ? entry.status.via : "none"}, ${entry.route}\n`,
    );
  } catch {
    removeStaged(dest);
    failEntry(entry);
  }
}

/**
 * Serve a photo kept offline straight from the sealed store: no node lookup and no
 * transfer, nothing but a local read and a decrypt, so it works with the network away
 * entirely. Ordinary photos settle on the viewer's first call instead of after a poll.
 *
 * Past the in-memory cap it answers `loading` and stages the bytes to a file instead,
 * because the host admits one call at a time and holds it for the whole base64
 * hand-over. Both invariants then hold at once: the channel stays inside its budget and
 * a pinned photo still opens with nothing but the disk.
 *
 * A photo the webview cannot draw answers `loading` at any size, since its transcode or
 * its staged file for the host is work of the same kind.
 *
 * Returns null only when nothing usable is stored, which does mean "fall through to the
 * network" and is the honest answer to that.
 */
function openOffline(uid: string, noCodec: readonly string[]): ViewEntry | null {
  if (!isOfflineReady(uid)) return null;
  const meta = metaGet(uid);
  const name = meta?.name ?? "";
  const route = routeFor(meta?.mediaType, routingName(uid, name), noCodec);
  if (!route) return viewEntry(uid, { state: "unsupported" });
  // Read from the blob's length rather than its contents, so the route is chosen before
  // anything is decrypted; the staged path then never holds the whole photo at all.
  const storedSize = originalSize(uid);
  if (storedSize === null) return null;
  if (route !== "view" || storedSize > MAX_INMEMORY_ORIGINAL) {
    return viewEntry(uid, { state: "loading" }, route, noCodec);
  }
  const bytes = originalGet(uid);
  if (!bytes) return null;
  const entry = viewEntry(uid, { state: "loading" });
  entry.bytes = bytes;
  entry.token = randomUUID();
  entry.status = {
    state: "ready",
    via: "memory",
    token: entry.token,
    size: bytes.length,
    mime: mediaTypeFor(meta?.mediaType, name),
  };
  return entry;
}

/**
 * Redeem a token for the bytes the host is about to serve. Base64 because the channel
 * is JSON; only the in-memory route ever gets here, and it is bounded by
 * `MAX_INMEMORY_ORIGINAL` precisely so this stays a short hold on the channel.
 *
 * A token that is not the current one answers null rather than anything else's bytes.
 */
export function readOriginalBytes(token: string): { base64: string; mime: string } | null {
  if (!viewing || !viewing.token || viewing.token !== token) return null;
  const served = viewing.shown ?? viewing.bytes;
  if (!served) return null;
  const status = viewing.status;
  return {
    base64: served.toString("base64"),
    mime: status.state === "ready" && status.via === "memory" ? status.mime : "image/jpeg",
  };
}

/**
 * Start (or report on) the full-resolution original for one photo.
 *
 * Idempotent per photo: the first call kicks the transfer off and answers `loading`,
 * and every later call for the same photo reads the outcome back, so the viewer can
 * poll this one method. Asking for a different photo releases the previous one first.
 *
 * Returns without downloading anything when nothing on this machine can draw the format,
 * so a library of RAW files, or of HEIC files off Windows, costs nothing beyond the node
 * lookup. `noCodec` names the codec families the host has already failed to find a decoder for.
 * `knownType` stands in for the node's own media type where the caller knows it better.
 */
export async function getOriginal(
  photos: any,
  uid: string,
  noCodec: readonly string[] = [],
  knownType?: string,
  skipKept = false,
): Promise<OriginalStatus> {
  if (viewing?.uid === uid) return viewing.status;
  releaseOriginal();

  // A photo kept offline is already here. Answering before the node lookup is what
  // lets it open with no network, and what makes it skip straight to full quality
  // instead of climbing the preview step first.
  const offline = skipKept ? null : openOffline(uid, noCodec);
  if (offline) {
    viewing = offline;
    // Started only once `viewing` holds this entry, so the write's own cancel check
    // compares against the right one from its first chunk.
    if (offline.status.state === "loading") void stageOffline(offline);
    return offline.status;
  }

  let node: any;
  try {
    node = await photos.getNode(uid);
  } catch {
    viewing = viewEntry(uid, { state: "error" });
    return viewing.status;
  }

  const name = routingName(uid, nodeName(node) || "");
  const mediaType = knownType ?? node?.mediaType;
  const route = routeFor(mediaType, name, noCodec);
  if (!route) {
    viewing = viewEntry(uid, { state: "unsupported" });
    return viewing.status;
  }

  const entry = viewEntry(uid, { state: "loading" }, route, noCodec);
  entry.stagedExt = stagedExtension(mediaType, name, route);
  viewing = entry;
  void streamOriginal(photos, entry, entry.stagedExt, mediaTypeFor(mediaType, name));
  return entry.status;
}

/**
 * Drop the original the viewer was holding: aborts a transfer still running, deletes a
 * staged file and releases the in-memory bytes. Called when the viewer steps to another
 * photo or closes, so a decrypted copy lives only as long as it is on screen. With a uid
 * it releases only that photo, so a release racing a step to the next one cannot take
 * the new photo's copy with it.
 */
export function releaseOriginal(uid?: string): void {
  if (!viewing) return;
  if (uid !== undefined && viewing.uid !== uid) return;
  const entry = viewing;
  viewing = null; // this is what the in-flight transfer sees as its cancel
  dropStaged(entry);
}

