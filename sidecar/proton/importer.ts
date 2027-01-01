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

/**
 * Getting a Google Takeout or Ente export onto disk and into upload groups.
 *
 * A folder is read where it is. A zip is unpacked first into a folder of its own under
 * the temp directory, because everything downstream works on files: the hash, the
 * thumbnails, and the frames the host makes for videos. Only media and the sidecar JSON
 * come out of a zip, and only after checking the disk can hold them.
 */

import { mkdir, open, readFile, readdir, rm, stat, statfs, utimes, type FileHandle } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createInflateRaw } from "node:zlib";
import yauzl from "yauzl";

import { mapConcurrent } from "./concurrent.ts";
import { MAX_SIDECAR_BYTES, SidecarIndex, albumFolderOf, parseSidecar, type SidecarMeta } from "./takeout.ts";

/** Room left on the disk beyond the unpacked export, so unpacking never fills it up. */
const FREE_SPACE_MARGIN = 1024 * 1024 * 1024;

/**
 * The staging folder's name. The host names the folder in `PFP_IMPORT_DIR` when it starts the
 * sidecar: on Linux a folder on disk, as /tmp there is often a small RAM disk that a Takeout
 * export does not fit in.
 */
const IMPORT_STAGING = "pfp-import";

/** The folder every unpacked export lives in, and the only one an import may delete. */
export function importStagingDir(): string {
  const named = process.env.PFP_IMPORT_DIR;
  return named && isAbsolute(named) && basename(named) === IMPORT_STAGING
    ? named
    : join(tmpdir(), IMPORT_STAGING);
}

/** Whether `path` is one of this app's unpacked exports, never anything of the user's. */
export function isStagedImport(path: string): boolean {
  const base = importStagingDir() + sep;
  const full = resolve(path);
  return full.startsWith(base) && full.length > base.length;
}

/** Deletes an unpacked export. Anything outside the staging folder is left alone. */
export async function discardStagedImport(root: string): Promise<void> {
  if (isStagedImport(root)) await rm(root, { recursive: true, force: true }).catch(() => {});
}

/** How old an unpacked export must be before a new import clears it as left behind. */
const STALE_STAGING_MS = 24 * 3600_000;

/**
 * Deletes unpacked exports a crash or a forced quit left behind. Only ones older than a day go,
 * so an import another window of this app is still preparing is never touched. On disk, unlike
 * /tmp, nothing else would ever clear them.
 */
export async function sweepStaleStaging(now = Date.now()): Promise<void> {
  const dir = importStagingDir();
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    const root = join(dir, name);
    const info = await stat(root).catch(() => null);
    if (info && now - info.mtimeMs > STALE_STAGING_MS) await discardStagedImport(root);
  }
}

/** One photo or video of an export, as it will upload. */
export type ExportItem = {
  /** Full path on disk. */
  file: string;
  /** The album it was in, or null for the timeline. */
  album: string | null;
  /** Set when the album was picked itself: it is never looked up by its name. */
  albumUid?: string;
  sidecar?: SidecarMeta;
  /** A Live Photo's video: uploaded with the photo as one item rather than on its own. */
  liveVideo?: string;
  /** Other videos of the same still, from its copies in the export: each goes up on its own. */
  moreVideos?: string[];
  /** The other albums the export holds a copy of this photo in; it joins those too. */
  alsoIn?: string[];
};

export type ExportPlan = { items: ExportItem[] };

/** The still of a Live Photo: what Apple and Ente export beside the video of the same name. */
const LIVE_STILL = /\.(heic|heif|jpe?g)$/i;
/** The motion of a Live Photo. */
const LIVE_MOTION = /\.(mov|mp4)$/i;
/** How many files export planning reads at once: enough to fill a disk queue without flooding it. */
export const EXPORT_READ_CONCURRENCY = 4;

/**
 * Reads exports already on disk into items. Every root is one export, or one part of a
 * split one: they share a single sidecar index, because Takeout can put a photo in one
 * archive and its JSON in another. A photo's album is the folder it sits in, relative to
 * its root.
 *
 * A Live Photo is exported as two files, a still and a video, with the same name in the
 * same folder (`IMG_1234.HEIC` and `IMG_1234.MOV`). Exactly one of each under one name is
 * paired; anything less certain stays two separate items.
 */
export async function planExport(roots: string[], isMedia: (name: string) => boolean): Promise<ExportPlan> {
  const index = new SidecarIndex();
  const media: { full: string; rel: string }[] = [];
  const sidecars: { full: string; rel: string }[] = [];

  for (const root of roots) {
    const files: string[] = [];
    const enteTops: string[] = [];
    for await (const full of walk(root)) {
      files.push(full);
      if (basename(full).toLowerCase() === ENTE_EXPORT_RECORD) enteTops.push(dirname(full));
    }
    // Ente moves what was deleted since the last export into a Trash folder of its own,
    // album by album: those were deleted, and never upload.
    const enteTrash = enteTops.map((top) => join(top, ENTE_TRASH).toLowerCase() + sep);
    for (const full of files) {
      if (enteTrash.some((trash) => full.toLowerCase().startsWith(trash))) continue;
      const rel = relative(root, full).split(sep).join("/");
      if (full.toLowerCase().endsWith(".json")) {
        sidecars.push({ full, rel });
      } else if (isMedia(full)) {
        media.push({ full, rel });
      }
    }
  }
  const metas = await mapConcurrent(sidecars, EXPORT_READ_CONCURRENCY, ({ full }) => readSidecar(full));
  for (let at = 0; at < sidecars.length; at++) {
    const meta = metas[at];
    if (meta) index.add(sidecars[at].rel, meta);
  }

  // Stills and videos by folder and name, to find the pairs.
  const byStem = new Map<string, { stills: string[]; motions: string[] }>();
  for (const { full, rel } of media) {
    const key = rel.replace(/\.[^./]+$/, "").toLowerCase();
    let entry = byStem.get(key);
    if (!entry) byStem.set(key, (entry = { stills: [], motions: [] }));
    if (LIVE_STILL.test(full)) entry.stills.push(full);
    else if (LIVE_MOTION.test(full)) entry.motions.push(full);
  }
  const liveVideoOf = new Map<string, string>();
  const pairedVideos = new Set<string>();
  const sidecarOf = new Map(media.map(({ full, rel }) => [full, index.find(rel)]));
  for (const { stills, motions } of byStem.values()) {
    if (stills.length === 1 && motions.length === 1 && sameMoment(sidecarOf.get(stills[0]), sidecarOf.get(motions[0]))) {
      liveVideoOf.set(stills[0], motions[0]);
      pairedVideos.add(motions[0]);
    }
  }

  const candidates: ExportItem[] = [];
  for (const { full, rel } of media) {
    if (pairedVideos.has(full)) continue;
    const item: ExportItem = { file: full, album: albumFolderOf(rel) };
    const meta = index.find(rel);
    if (meta) item.sidecar = meta;
    const video = liveVideoOf.get(full);
    if (video) item.liveVideo = video;
    candidates.push(item);
  }
  const keys = await mapConcurrent(candidates, EXPORT_READ_CONCURRENCY, (item) => sameFileKey(item.file));
  const items: ExportItem[] = [];
  const favourites: { item: ExportItem; key: string }[] = [];
  const keyOf = new Map<ExportItem, string>();
  for (let at = 0; at < candidates.length; at++) {
    const item = candidates[at];
    const key = keys[at];
    keyOf.set(item, key);
    if (item.album !== null && item.album.toLowerCase() === ENTE_FAVOURITES) favourites.push({ item, key });
    else items.push(item);
  }

  // Ente keeps favourites as a collection of their own, and its export writes a second
  // copy of each favourite into a Favorites folder. They are favourites, not an album:
  // the copy marks the photo it copies, and only a favourite with no other copy uploads
  // from there, onto the timeline.
  if (favourites.length > 0) {
    const byKey = new Map<string, ExportItem>();
    for (const item of items) {
      const key = keyOf.get(item)!;
      if (!byKey.has(key)) byKey.set(key, item);
    }
    for (const { item, key } of favourites) {
      const target = byKey.get(key) ?? item;
      target.sidecar = { ...(target.sidecar ?? item.sidecar ?? { favorited: false }), favorited: true };
      if (target === item) {
        item.album = null;
        items.push(item);
      }
    }
  }
  return { items: mergeCopies(items, keyOf) };
}

/** The file at the top of an Ente export, which tells one apart from any other folder. */
const ENTE_EXPORT_RECORD = "export_status.json";

/** Ente's folder for what was deleted since the last export, under the export's top. */
const ENTE_TRASH = "Trash";

/** How far apart a Live Photo's still and video may be dated and still be one photo. */
const LIVE_DATE_SLACK_MS = 3000;

/**
 * Whether a still and a video of one name were taken together, as far as their sidecars
 * tell: Ente dates both halves of a Live Photo alike. Two photos that only share a name
 * (Ente numbers the second `IMG_1(1).jpg` but its video may keep `IMG_1.mov`) are dated
 * apart. Without a date on both, the name is all there is, and it decides.
 */
function sameMoment(still: SidecarMeta | undefined, motion: SidecarMeta | undefined): boolean {
  if (still?.takenMs === undefined || motion?.takenMs === undefined) return true;
  return Math.abs(still.takenMs - motion.takenMs) <= LIVE_DATE_SLACK_MS;
}

/** Ente's name for the collection of favourites, and so for its folder in an export. */
const ENTE_FAVOURITES = "favorites";

/**
 * What makes two copies of a photo in an export the same file: its name, its size and its
 * first 64 KB. Exports copy a photo byte for byte into every folder that holds it, so
 * these agree for copies and almost never for two different photos that only happen to
 * share a name and a size.
 */
async function sameFileKey(path: string): Promise<string> {
  let size = -1;
  let head = "";
  try {
    const file = await open(path, "r");
    try {
      size = (await file.stat()).size;
      const buffer = Buffer.alloc(Math.min(size, 64 * 1024));
      await file.read(buffer, 0, buffer.length, 0);
      head = createHash("sha1").update(buffer).digest("hex");
    } finally {
      await file.close();
    }
  } catch {
    /* unreadable: its key matches nothing else */
    head = path;
  }
  return `${basename(path).toLowerCase()}|${size}|${head}`;
}

/**
 * One item per photo, however many folders the export copied it into. Ente writes a copy
 * into each album the photo is in, and Takeout puts an album's photos in their year
 * folders as well. The copy in an album is the one kept; the other albums go on its
 * `alsoIn`, so it uploads once and joins every one of them.
 */
function mergeCopies(items: ExportItem[], keyOf: Map<ExportItem, string>): ExportItem[] {
  const byKey = new Map<string, ExportItem>();
  const out: ExportItem[] = [];
  for (const item of items) {
    const key = keyOf.get(item)!;
    const kept = byKey.get(key);
    if (!kept) {
      byKey.set(key, item);
      out.push(item);
      continue;
    }
    // The copy in an album outranks one on the timeline, which an album implies anyway.
    if (kept.album === null && item.album !== null) {
      kept.album = item.album;
      kept.file = item.file;
    } else if (item.album !== null && item.album !== kept.album && !kept.alsoIn?.includes(item.album)) {
      kept.alsoIn = [...(kept.alsoIn ?? []), item.album];
    }
    kept.sidecar = kept.sidecar ?? item.sidecar;
    if (item.sidecar?.favorited && kept.sidecar) kept.sidecar = { ...kept.sidecar, favorited: true };
    // A copy's own video goes up too unless it is the kept one: the review matches the bytes.
    if (!kept.liveVideo) kept.liveVideo = item.liveVideo;
    else if (item.liveVideo && item.liveVideo !== kept.liveVideo) kept.moreVideos = [...(kept.moreVideos ?? []), item.liveVideo];
  }
  return out;
}

/** Progress of an unpack, in bytes of the entries kept. */
export type UnpackProgress = (done: number, total: number) => void;

/** How many bytes of one entry are written between two progress reports. */
const UNPACK_PROGRESS_STEP = 4 * 1024 * 1024;

/**
 * Creates `path` for writing, never over a file already there: two entries whose names differ
 * only in case are one file on a disk that ignores case (APFS, NTFS), and the second would
 * replace the first. The second becomes `name (2).ext`, the next `name (3).ext`, and so on.
 */
export async function openFresh(path: string): Promise<{ handle: FileHandle; path: string }> {
  const ext = extname(path);
  const stem = path.slice(0, path.length - ext.length);
  for (let n = 1; n <= 10_000; n++) {
    const candidate = n === 1 ? path : `${stem} (${n})${ext}`;
    try {
      return { handle: await open(candidate, "wx"), path: candidate };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new Error("no free name to unpack an entry to");
}

/**
 * An unpacked zip: the folder it went into, how many of its entries could not be read, and whether the
 * file itself ends early (a download cut short), so the photos that followed are not in it at all.
 */
export type UnpackedZip = { root: string; unreadable: number; cutShort: boolean };

/**
 * Unpacks the media and sidecars of one zip into a fresh folder under the staging
 * folder. Refuses before writing anything when the disk cannot hold them with room to
 * spare. An entry whose own bytes cannot be read (an unsupported compression method,
 * encryption, a damaged stream or checksum) is left out and counted, and the rest is
 * unpacked; any other failure removes the half-written folder. A zip whose central
 * directory cannot be found or read (a download cut short) is read front to back instead.
 */
export async function unpackZip(
  zipPath: string,
  isMedia: (name: string) => boolean,
  onProgress: UnpackProgress = () => {},
  signal?: AbortSignal,
): Promise<UnpackedZip> {
  const keep = (name: string | null, size: number): name is string =>
    name !== null &&
    !name.endsWith("/") &&
    (isMedia(name) || (name.toLowerCase().endsWith(".json") && size <= MAX_SIDECAR_BYTES));

  // First the central directory alone, to know what unpacking will cost.
  let total = 0;
  try {
    await eachEntry(zipPath, async (entry) => {
      if (keep(entryPath(entry), entry.uncompressedSize)) total += entry.uncompressedSize;
    });
  } catch (e) {
    if (isDiskFault(e)) throw e;
    return unpackByLocalHeaders(zipPath, keep, isMedia, onProgress, signal, e as Error);
  }
  await ensureFreeSpace(total, "to unpack this export");

  const root = join(importStagingDir(), randomBytes(8).toString("hex"));
  await mkdir(root, { recursive: true });
  let done = 0;
  let unreadable = 0;
  onProgress(0, total);
  try {
    await eachEntry(zipPath, async (entry, zip) => {
      if (signal?.aborted) throw new Error("cancelled");
      const name = entryPath(entry);
      if (!keep(name, entry.uncompressedSize)) return;
      const dest = destinationIn(root, name);
      if (!dest) return;
      const before = done;
      const ok = await writeEntry(dest, entry, signal, async (out) => {
        const stream = await zip.openReadStreamPromise(entry);
        // Counted as it is written, so one large video does not hold the bar still until it ends.
        let written = 0;
        let reported = 0;
        stream.on("data", (chunk: Buffer) => {
          written += chunk.length;
          if (written - reported >= UNPACK_PROGRESS_STEP) {
            reported = written;
            onProgress(before + Math.min(written, entry.uncompressedSize), total);
          }
        });
        await pipeline(stream, checkedAgainst(entry.crc32), out);
      });
      if (!ok && isMedia(name)) unreadable++;
      done = before + entry.uncompressedSize;
      onProgress(done, total);
    });
  } catch (e) {
    await discardStagedImport(root);
    throw e;
  }
  return { root, unreadable, cutShort: false };
}

/** Where an entry named `name` unpacks to under `root`, or null when that would land outside it. */
function destinationIn(root: string, name: string): string | null {
  const dest = resolve(root, ...name.split("/"));
  return dest.startsWith(root + sep) ? dest : null;
}

/** Writes one entry through `copy` and dates it; false, with nothing left, when its own bytes are unreadable. */
async function writeEntry(
  dest: string,
  entry: yauzl.Entry,
  signal: AbortSignal | undefined,
  copy: (out: Writable) => Promise<void>,
): Promise<boolean> {
  await mkdir(dirname(dest), { recursive: true });
  const { handle, path: file } = await openFresh(dest);
  const out = handle.createWriteStream();
  try {
    await copy(out);
    const modified = entryModified(entry);
    if (modified) await utimes(file, modified, modified).catch(() => {});
    return true;
  } catch (e) {
    if (!out.closed) await new Promise((closed) => out.once("close", closed).destroy());
    await rm(file, { force: true }).catch(() => {});
    if (signal?.aborted || isDiskFault(e)) throw e;
    process.stderr.write(`[import] left out an unreadable zip entry: ${(e as Error).message}\n`);
    return false;
  }
}

const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const END_RECORD = 0x06054b50;
const END_RECORD_SIZE = 22;
/** What follows the last entry of a whole zip: its central directory, or one of its end records. */
const DIRECTORY_SIGNATURES = new Set([0x02014b50, 0x06064b50, 0x07064b50, 0x06054b50]);
/** How much of the zip one read takes while walking it front to back. */
const WALK_CHUNK = 256 * 1024;

/** A local file header, read into a zip reader entry so the name and time rules apply to it unchanged. */
type LocalHeader = {
  entry: yauzl.Entry;
  dataStart: number;
  /** The sizes and the CRC come after the data, in a data descriptor. */
  trailing: boolean;
};

/**
 * Where the next header starts (null: the walk cannot get past this entry), whether the entry's bytes checked
 * out, and, when the walk cannot get past it, whether that is because the file ends inside it.
 */
type EntryRead = { next: number | null; ok: boolean; fileEnds?: boolean };

/**
 * Walks the local headers front to back; stopping anywhere short of the directory counts as one entry left out.
 * The zip is cut short when the walk runs into the end of the file, inside an entry or where the next header
 * should start, and the file does not close with the end record of a central directory; any other stop is
 * damage further in.
 */
async function unpackByLocalHeaders(
  zipPath: string,
  keep: (name: string | null, size: number) => name is string,
  isMedia: (name: string) => boolean,
  onProgress: UnpackProgress,
  signal: AbortSignal | undefined,
  directoryError: Error,
): Promise<UnpackedZip> {
  const zip = await open(zipPath, "r");
  try {
    const size = (await zip.stat()).size;
    if (!startsWith(await readAt(zip, 0, 4), LOCAL_HEADER)) throw directoryError;
    process.stderr.write(`[import] reading a zip front to back: ${directoryError.message}\n`);
    const room = await ensureFreeSpace(size, "to unpack this export");

    const root = join(importStagingDir(), randomBytes(8).toString("hex"));
    await mkdir(root, { recursive: true });
    let unreadable = 0;
    let endsInEntries = false;
    let written = 0;
    let reached = 0;
    let reported = 0;
    const advance = (pos: number) => {
      reached = Math.max(reached, Math.min(pos, size));
      if (reached - reported >= UNPACK_PROGRESS_STEP) {
        reported = reached;
        onProgress(reached, size);
      }
    };
    onProgress(0, size);
    try {
      for (let pos = 0; ; ) {
        if (signal?.aborted) throw new Error("cancelled");
        const header = await readLocalHeader(zip, pos);
        if (!header || header === "file ends") {
          const next = await readAt(zip, pos, 4);
          if (next.length < 4 || !DIRECTORY_SIGNATURES.has(next.readUInt32LE(0))) unreadable++;
          endsInEntries = header === "file ends";
          break;
        }
        const name = entryPath(header.entry);
        const dest = keep(name, header.trailing ? 0 : header.entry.uncompressedSize) ? destinationIn(root, name) : null;
        let read: EntryRead = { next: null, ok: false };
        let counted = false;
        if (name !== null && dest) {
          const media = isMedia(name);
          let needed = 0;
          const ok = await writeEntry(dest, header.entry, signal, async (out) => {
            const sink = tally(media ? room - written : MAX_SIDECAR_BYTES);
            read = await readLocalEntry(zip, size, header, sink, out, advance);
            if (sink.over && media) needed = written + sink.bytes;
            written += Math.min(sink.bytes, sink.limit);
            if (!read.ok || sink.over) throw new Error("damaged, cut off or oversized zip entry");
          });
          if (needed > 0) throw notEnoughSpace("to unpack this export", needed + FREE_SPACE_MARGIN, room + FREE_SPACE_MARGIN);
          if (!ok && media) {
            unreadable++;
            counted = true;
          }
        } else {
          read = await readLocalEntry(zip, size, header, tally(0), null, advance);
        }
        if (read.next === null) {
          if (!counted) unreadable++;
          endsInEntries = read.fileEnds === true;
          break;
        }
        pos = read.next;
        advance(pos);
      }
    } catch (e) {
      await discardStagedImport(root);
      throw e;
    }
    onProgress(size, size);
    return { root, unreadable, cutShort: endsInEntries && !(await endsWithEndRecord(zip, size)) };
  } finally {
    await zip.close();
  }
}

/** True when the zip's last bytes are the end record of a central directory and its comment. */
async function endsWithEndRecord(zip: FileHandle, size: number): Promise<boolean> {
  const from = Math.max(0, size - END_RECORD_SIZE - 0xffff);
  const tail = await readAt(zip, from, size - from);
  for (let at = tail.length - END_RECORD_SIZE; at >= 0; at--) {
    if (tail.readUInt32LE(at) === END_RECORD && tail.readUInt16LE(at + 20) === tail.length - at - END_RECORD_SIZE) return true;
  }
  return false;
}

/**
 * The local file header at `pos`; null when none starts there, "file ends" when the file ends before one
 * that has started (or where one should start) is complete.
 */
async function readLocalHeader(zip: FileHandle, pos: number): Promise<LocalHeader | "file ends" | null> {
  const fixed = await readAt(zip, pos, 30);
  if (fixed.length < 30 && (fixed.length < 4 || startsWith(fixed, LOCAL_HEADER))) return "file ends";
  if (fixed.length < 30 || !startsWith(fixed, LOCAL_HEADER)) return null;
  const nameLength = fixed.readUInt16LE(26);
  const extraLength = fixed.readUInt16LE(28);
  const rest = await readAt(zip, pos + 30, nameLength + extraLength);
  if (rest.length < nameLength) return "file ends";
  let extraFields: yauzl.ExtraField[] = [];
  try {
    extraFields = yauzl.parseExtraFields(rest.subarray(nameLength));
  } catch {
    /* a malformed extra field: the name and the header's own sizes still stand */
  }
  const flags = fixed.readUInt16LE(6);
  let compressedSize = fixed.readUInt32LE(18);
  let uncompressedSize = fixed.readUInt32LE(22);
  const zip64 = extraFields.find((field) => field.id === 0x0001)?.data;
  if (zip64) {
    let at = 0;
    if (uncompressedSize === 0xffffffff && zip64.length >= at + 8) {
      uncompressedSize = Number(zip64.readBigUInt64LE(at));
      at += 8;
    }
    if (compressedSize === 0xffffffff && zip64.length >= at + 8) compressedSize = Number(zip64.readBigUInt64LE(at));
  }
  const entry = Object.assign(new yauzl.Entry(), {
    generalPurposeBitFlag: flags,
    compressionMethod: fixed.readUInt16LE(8),
    lastModFileTime: fixed.readUInt16LE(10),
    lastModFileDate: fixed.readUInt16LE(12),
    crc32: fixed.readUInt32LE(14),
    compressedSize,
    uncompressedSize,
    fileNameRaw: rest.subarray(0, nameLength),
    extraFields,
  });
  return { entry, dataStart: pos + 30 + nameLength + extraLength, trailing: (flags & 0x08) !== 0 };
}

/** Reads one entry through `sink` into `out`, or only finds its end when `out` is null. */
async function readLocalEntry(
  zip: FileHandle,
  size: number,
  header: LocalHeader,
  sink: Tally,
  out: Writable | null,
  advance: (pos: number) => void,
): Promise<EntryRead> {
  const { entry, dataStart } = header;
  const deflated = entry.compressionMethod === 8;
  const decodable = !entry.isEncrypted() && (deflated || entry.compressionMethod === 0);
  if (header.trailing && decodable && deflated) {
    const inflate = createInflateRaw();
    try {
      await pipeline(chunksOf(zip, dataStart, size, advance, () => inflate.readableEnded), inflate, sink, out ?? discard());
    } catch (e) {
      if (isDiskFault(e)) throw e;
      // The data runs to the file's end, so input that stops before the deflate stream does is a cut, not bad data.
      return { next: null, ok: false, fileEnds: (e as NodeJS.ErrnoException).code === "Z_BUF_ERROR" };
    }
    const descriptor = await descriptorAt(zip, dataStart + inflate.bytesWritten, inflate.bytesWritten, sink.bytes);
    if (descriptor === "file ends") return { next: null, ok: false, fileEnds: true };
    return descriptor ? { next: descriptor.next, ok: descriptor.crc === sink.crc } : { next: null, ok: false };
  }

  let end = dataStart + entry.compressedSize;
  let next = end;
  let crc = entry.crc32;
  if (header.trailing) {
    const found = await findDescriptor(zip, dataStart, size);
    if (!found) return { next: null, ok: false, fileEnds: true };
    ({ end, next, crc } = found);
  } else if (end > size) {
    return { next: null, ok: false, fileEnds: true };
  }
  if (!decodable) return { next, ok: false };
  if (!out) return { next, ok: true };
  const inflate = deflated ? createInflateRaw() : null;
  const source = chunksOf(zip, dataStart, end, advance, () => inflate?.readableEnded ?? false);
  try {
    await pipeline(inflate ? [source, inflate, sink, out] : [source, sink, out]);
  } catch (e) {
    if (isDiskFault(e)) throw e;
    return { next, ok: false };
  }
  return { next, ok: sink.crc === crc };
}

/** The zip's bytes from `start` to `end`, a chunk at a time, until `stop()`. */
function chunksOf(zip: FileHandle, start: number, end: number, advance: (pos: number) => void, stop: () => boolean): Readable {
  return Readable.from(
    (async function* () {
      for (let pos = start; pos < end && !stop(); ) {
        const chunk = await readAt(zip, pos, Math.min(WALK_CHUNK, end - pos));
        if (chunk.length === 0) return;
        pos += chunk.length;
        advance(pos);
        yield chunk;
      }
    })(),
    { highWaterMark: 1 },
  );
}

/**
 * The descriptor at `pos` whose sizes match the data's, in any of its four layouts; one followed by a header
 * wins a tie. "file ends" when none matches and the file ends before a whole descriptor of every layout.
 */
async function descriptorAt(
  zip: FileHandle,
  pos: number,
  compressed: number,
  uncompressed: number,
): Promise<{ crc: number; next: number } | "file ends" | null> {
  const bytes = await readAt(zip, pos, 28);
  const at = startsWith(bytes, DATA_DESCRIPTOR) ? 4 : 0;
  let match: { crc: number; next: number } | null = null;
  for (const wide of [false, true]) {
    const length = at + (wide ? 20 : 12);
    if (bytes.length < length) continue;
    const c = wide ? Number(bytes.readBigUInt64LE(at + 4)) : bytes.readUInt32LE(at + 4);
    const u = wide ? Number(bytes.readBigUInt64LE(at + 12)) : bytes.readUInt32LE(at + 8);
    if (c !== (wide ? compressed : compressed % 2 ** 32) || u !== (wide ? uncompressed : uncompressed % 2 ** 32)) continue;
    const found = { crc: bytes.readUInt32LE(at), next: pos + length };
    if (bytes.length === length || isHeaderAt(bytes, length)) return found;
    match ??= found;
  }
  return match ?? (bytes.length < at + 20 ? "file ends" : null);
}

/** Finds a descriptor by the header after it: the one just before records its own distance from the data. */
async function findDescriptor(
  zip: FileHandle,
  dataStart: number,
  size: number,
): Promise<{ end: number; next: number; crc: number } | null> {
  let carry = Buffer.alloc(0);
  for (let pos = dataStart; pos < size; ) {
    const chunk = await readAt(zip, pos, WALK_CHUNK);
    if (chunk.length === 0) break;
    const window = Buffer.concat([carry, chunk]);
    const base = pos - carry.length;
    for (let i = window.indexOf("PK"); i >= 0; i = window.indexOf("PK", i + 1)) {
      const found = isHeaderAt(window, i) ? descriptorBefore(window, base, i, dataStart) : null;
      if (found) return found;
    }
    pos += chunk.length;
    carry = window.subarray(Math.max(0, window.length - 27));
  }
  const tailStart = Math.max(dataStart, size - 24);
  const tail = await readAt(zip, tailStart, size - tailStart);
  return descriptorBefore(tail, tailStart, tail.length, dataStart);
}

/** The descriptor ending at `ends` in `window` (at `base` in the zip), if it records its distance from `dataStart`. */
function descriptorBefore(
  window: Buffer,
  base: number,
  ends: number,
  dataStart: number,
): { end: number; next: number; crc: number } | null {
  for (const [signed, wide] of [[true, false], [false, false], [true, true], [false, true]]) {
    const p = ends - (signed ? 4 : 0) - (wide ? 20 : 12);
    if (p < 0 || base + p < dataStart) continue;
    if (signed && window.readUInt32LE(p) !== DATA_DESCRIPTOR) continue;
    const at = p + (signed ? 4 : 0);
    const distance = base + p - dataStart;
    const c = wide ? Number(window.readBigUInt64LE(at + 4)) : window.readUInt32LE(at + 4);
    if (c === (wide ? distance : distance % 2 ** 32)) return { end: base + p, next: base + ends, crc: window.readUInt32LE(at) };
  }
  return null;
}

function isHeaderAt(bytes: Buffer, at: number): boolean {
  if (at + 4 > bytes.length) return false;
  const signature = bytes.readUInt32LE(at);
  return signature === LOCAL_HEADER || DIRECTORY_SIGNATURES.has(signature);
}

function startsWith(bytes: Buffer, signature: number): boolean {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === signature;
}

/** Up to `length` bytes of the zip from `position`: fewer where the file ends. */
async function readAt(zip: FileHandle, position: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await zip.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** Counts and checksums every byte that passes, and passes on only the first `limit`. */
type Tally = Transform & { readonly limit: number; crc: number; bytes: number; over: boolean };

function tally(limit: number): Tally {
  const counter = Object.assign(
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        counter.crc = crc32(chunk, counter.crc);
        const room = limit - counter.bytes;
        counter.bytes += chunk.length;
        if (room >= chunk.length) return callback(null, chunk);
        counter.over = true;
        callback(null, room > 0 ? chunk.subarray(0, room) : undefined);
      },
    }),
    { limit, crc: 0, bytes: 0, over: false },
  );
  return counter;
}

function discard(): Writable {
  return new Writable({ write: (_chunk, _encoding, callback) => callback() });
}

/** Passes an entry's bytes through and fails at the end when they do not match the CRC the zip records. */
function checkedAgainst(expected: number): Transform {
  let crc = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      crc = crc32(chunk, crc);
      callback(null, chunk);
    },
    flush(callback) {
      callback(crc === expected ? null : new Error("invalid entry CRC"));
    },
  });
}

/** A failure of the disk or the file itself (it carries the system call that failed), not of one entry's bytes. */
function isDiskFault(e: unknown): boolean {
  return typeof (e as NodeJS.ErrnoException | null)?.syscall === "string";
}

/**
 * Refuses before anything is written when the staging folder's disk cannot hold `bytes` with
 * room to spare, and otherwise gives the room left short of that margin. `what` says what the room was for.
 */
export async function ensureFreeSpace(bytes: number, what = "to bring these files in"): Promise<number> {
  await mkdir(importStagingDir(), { recursive: true });
  const free = await statfs(importStagingDir()).then(
    (s) => s.bavail * s.bsize,
    () => Number.POSITIVE_INFINITY,
  );
  if (free < bytes + FREE_SPACE_MARGIN) throw notEnoughSpace(what, bytes + FREE_SPACE_MARGIN, free);
  return free - FREE_SPACE_MARGIN;
}

function notEnoughSpace(what: string, needed: number, free: number): Error {
  return new Error(`Not enough free disk space ${what}: it needs ${gigabytes(needed)}, ${gigabytes(free)} is free.`);
}

/** Whether a picked path is a zip, by its name. */
export function isZip(path: string): boolean {
  return path.toLowerCase().endsWith(".zip");
}

async function readSidecar(path: string): Promise<SidecarMeta | null> {
  try {
    const info = await stat(path);
    if (info.size > MAX_SIDECAR_BYTES) return null;
    return parseSidecar(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/** Every file under `root`, depth first. Links are not followed. */
async function* walk(root: string): AsyncGenerator<string> {
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) pending.push(full);
      else if (e.isFile()) yield full;
    }
  }
}

/**
 * An entry's path inside the zip with any leading slashes dropped, or null when it is not one to
 * unpack: a drive letter, or a `..` step out of the folder. A Dropbox download carries a `/` entry of
 * its own, which the zip reader would otherwise refuse together with the whole archive.
 */
function entryPath(entry: yauzl.Entry): string | null {
  const name = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, false);
  const path = name.replace(/^\/+/, "");
  if (!path || /^[a-zA-Z]:/.test(path) || path.split("/").includes("..")) return null;
  return path;
}

/** 1980-01-02T00:00:00Z: a zip with no time stores 1 January 1980, which is no date at all. */
const DOS_EPOCH_END_MS = 315_619_200_000;
const FUTURE_SLACK_MS = 24 * 3600_000;

/** When the entry was last changed by the zip's own record, or null when it holds no real time. */
function entryModified(entry: yauzl.Entry, now = Date.now()): Date | null {
  const when = entry.getLastModDate();
  const ms = when.getTime();
  return Number.isFinite(ms) && ms > DOS_EPOCH_END_MS && ms <= now + FUTURE_SLACK_MS ? when : null;
}

/** Visits a zip's entries one at a time, each awaited before the next is read. */
function eachEntry(
  zipPath: string,
  visit: (entry: yauzl.Entry, zip: yauzl.ZipFile) => Promise<void>,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, decodeStrings: false }, (err, zip) => {
      if (err || !zip) {
        reject(err ?? new Error("could not open the zip"));
        return;
      }
      let failed = false;
      zip.on("entry", (entry: yauzl.Entry) => {
        visit(entry, zip).then(
          () => zip.readEntry(),
          (e) => {
            failed = true;
            zip.close();
            reject(e);
          },
        );
      });
      zip.on("end", () => {
        if (!failed) resolvePromise();
      });
      zip.on("error", (e) => {
        failed = true;
        reject(e);
      });
      zip.readEntry();
    });
  });
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
