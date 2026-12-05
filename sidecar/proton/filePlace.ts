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

// The place a photo's own file records, for photos whose record on Drive carries none, read in ranges.

import exifr from "exifr";

import { openDownloader, openVerifiedSeekable, UNVERIFIED, type OpenedSeekable } from "./downloadSlots.ts";
import type { BoxSource } from "./mp4Date.ts";
import { validGeo } from "./nodes.ts";
import { SourceError, videoTagsIn } from "./videoTags.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

export type Geo = [number, number];

/** The smaller of the block sizes clients upload with; a ranged read downloads each block it touches whole. */
export const BLOCK_BYTES = 4_000_000;
/** How much of a picture is read first: its first block, which is downloaded whole either way. */
export const IMAGE_HEAD_BYTES = BLOCK_BYTES;
/** The most blocks of a video read for its tags. */
export const MAX_RANGE_BLOCKS = 6;
/** The most reads of a video's box headers, against a file laid out to walk for ever. */
export const MAX_RANGE_READS = 512;
/** A copy kept on this computer is opened whole for its place only up to this size. */
export const LOCAL_READ_MAX = 64 << 20;
/** A file read whole for its place is read only up to this size. */
export const WHOLE_READ_MAX = 16 << 20;
/** How long one file's read may take before it counts as failed. */
export const READ_DEADLINE_MS = 60_000;
/** Files read at once, so the viewer and the grid keep the SDK's download slots. */
export const READ_CONCURRENCY = 2;
/** Failed reads of one file in a session before it is left until the next. */
export const MAX_FAILURES = 5;
/** The wait after a failed read before the next try, doubled each time. */
export const RETRY_BASE_MS = 60_000;
/** The wait before a read held back for the connection or the battery is tried again. */
export const HELD_RETRY_MS = 60_000;
/** Reads the viewer's own requests may have running at once, beside the map's. */
export const URGENT_LANES = 1;
/** Files the map's background reads take in one pass; the viewer's own reads are not counted. */
export const PASS_READS = 100;
/** The least time between the last read of a pass and the first of the next. */
export const PASS_GAP_MS = 30 * 60_000;

/** The media types whose place the readers understand; any other is skipped without a mark. */
export const READABLE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/tiff",
  "image/heic",
  "image/heif",
  "image/avif",
  "image/x-adobe-dng",
  "video/mp4",
  "video/quicktime",
  "video/x-m4v",
  "video/3gpp",
  "video/3gpp2",
]);

const ISO_FIRST_BOXES = new Set(["ftyp", "moov", "wide", "free", "mdat", "skip"]);

/** A file not looked through at all this session (too old to read in ranges, not a picture or video): nothing is kept. */
export class NotReadable extends SourceError {}

/** A file looked through as far as the caps allow, with nothing found: kept as nothing. */
export class PartlyRead extends SourceError {}

/** A download held back on a metered connection or while saving power: nothing is kept, it is tried later. */
export class Held extends SourceError {}

/** Whether a file starting with `start` is one the readers understand: JPEG, PNG, TIFF or ISO media. */
export function readableStart(start: Buffer, video: boolean): boolean {
  const box = start.toString("latin1", 4, 8);
  if (video) return ISO_FIRST_BOXES.has(box);
  const tiff = start.toString("latin1", 0, 4);
  return (
    (start[0] === 0xff && start[1] === 0xd8 && start[2] === 0xff) ||
    start.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    tiff === "II*\0" ||
    tiff === "MM\0*" ||
    box === "ftyp"
  );
}

/** The first bytes of a file read through `source`. */
async function startOf(source: BoxSource): Promise<Buffer> {
  const start = Buffer.alloc(16);
  const { bytesRead } = await source.read(start, 0, start.length, 0);
  return start.subarray(0, bytesRead);
}

/** The place a picture's EXIF records, or null. */
export async function geoInImage(bytes: Buffer): Promise<Geo | null> {
  try {
    const exif = await exifr.parse(bytes, {
      pick: ["GPSLatitude", "GPSLatitudeRef", "GPSLongitude", "GPSLongitudeRef"],
      gps: true,
    });
    return validGeo(exif?.latitude, exif?.longitude);
  } catch {
    return null;
  }
}

/** The place a video's tags record, or null. Throws when `source` fails to read. */
export async function geoInVideo(source: BoxSource): Promise<Geo | null> {
  const tags = await videoTagsIn(source);
  return validGeo(tags.latitude, tags.longitude);
}

/** A file already in memory, read as box headers are. */
export function bufferSource(bytes: Buffer): BoxSource {
  return {
    async read(buffer, offset, length, position) {
      if (position >= bytes.length) return { bytesRead: 0 };
      return { bytesRead: bytes.copy(buffer, offset, position, Math.min(bytes.length, position + length)) };
    },
  };
}

/** A file on Drive read in ranges, each range once; past `maxBlocks` blocks it throws PartlyRead. */
export function rangeSource(stream: OpenedSeekable["stream"], size: number, maxBlocks = MAX_RANGE_BLOCKS): BoxSource {
  const kept: { at: number; bytes: Buffer }[] = [];
  const blocks = new Set<number>();
  let reads = 0;
  return {
    async read(buffer, offset, length, position) {
      const want = Math.max(0, Math.min(length, size - position));
      if (want === 0) return { bytesRead: 0 };
      let range = kept.find((k) => position >= k.at && position + want <= k.at + k.bytes.length);
      if (!range) {
        const first = Math.floor(position / BLOCK_BYTES);
        const last = Math.floor((position + want - 1) / BLOCK_BYTES);
        for (let b = first; b <= last; b++) blocks.add(b);
        if (blocks.size > maxBlocks || ++reads > MAX_RANGE_READS) throw new PartlyRead("too much of the file to read");
        let got: Uint8Array;
        try {
          await stream.seek(position);
          got = (await stream.read(want)).value;
        } catch (e) {
          throw new SourceError(String(e));
        }
        range = { at: position, bytes: Buffer.from(got.buffer, got.byteOffset, got.byteLength) };
        kept.push(range);
      }
      const from = position - range.at;
      return { bytesRead: range.bytes.copy(buffer, offset, from, from + want) };
    },
  };
}

/** `count` bytes of a file read in ranges, from `position`. */
async function bytesAt(opened: OpenedSeekable, position: number, count: number): Promise<Buffer> {
  await opened.stream.seek(position);
  const { value } = await opened.stream.read(count);
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

/** Whether `head` holds a JPEG's whole header, where its EXIF can only be. */
export function jpegHeaderIn(head: Buffer): boolean {
  if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return false;
  let at = 2;
  while (at + 4 <= head.length) {
    if (head[at] !== 0xff) return false;
    const marker = head[at + 1]!;
    if (marker === 0xda) return true;
    if (marker === 0xff) at++;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    else at += 2 + head.readUInt16BE(at + 2);
  }
  return false;
}

/** Where a picture on Drive says it was taken: its first block, and past it only where its EXIF can be. */
async function geoInRemoteImage(opened: OpenedSeekable): Promise<Geo | null> {
  const size = opened.size;
  const head = await bytesAt(opened, 0, size > 0 ? Math.min(size, IMAGE_HEAD_BYTES) : IMAGE_HEAD_BYTES);
  if (!readableStart(head, false)) throw new NotReadable("not a picture the place reader understands");
  const geo = await geoInImage(head);
  const whole = size > 0 ? head.length >= size : head.length < IMAGE_HEAD_BYTES;
  if (geo || whole || jpegHeaderIn(head)) return geo;
  if (size <= 0 || size > WHOLE_READ_MAX) throw new PartlyRead("picture too large to read on for its place");
  const rest = await bytesAt(opened, head.length, size - head.length);
  return geoInImage(Buffer.concat([head, rest]));
}

/** A small file read whole; NotReadable when it is larger than `cap`. */
async function wholeUpTo(client: any, uid: string, cap: number, signal?: AbortSignal): Promise<Buffer> {
  const { downloader, unused } = await openDownloader(client, uid, signal);
  if (Number(downloader.getClaimedSizeInBytes?.() ?? 0) > cap) {
    unused();
    throw new NotReadable("file too large to read for its place");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const sink = new WritableStream<Uint8Array>({
    write(chunk) {
      total += chunk.byteLength;
      if (total > cap) throw new Error("larger than its record says");
      chunks.push(chunk);
    },
  });
  await downloader.downloadToStream(sink).completion();
  return Buffer.concat(chunks);
}

export type FileGeoDeps = {
  /** The photos client, or null without one. */
  client: any | null;
  /** The file's bytes already on this computer, or null. */
  local(uid: string): Promise<Buffer | null>;
  /** Whether a download may start now: unmetered and not saving power, as Keep on this PC waits for. */
  mayDownload(): Promise<boolean>;
};

/** The place in a video read through `source`, after checking it is ISO media. */
async function geoInVideoSource(source: BoxSource): Promise<Geo | null> {
  if (!readableStart(await startOf(source), true)) throw new NotReadable("not a video the place reader understands");
  return geoInVideo(source);
}

/** Where the file of `uid` says it was taken, or null for nowhere; throws when it could not be read. */
export async function readFileGeo(deps: FileGeoDeps, uid: string, mediaType: string, signal?: AbortSignal): Promise<Geo | null> {
  if (!READABLE_TYPES.has(mediaType.toLowerCase())) throw new NotReadable("a type the place reader does not understand");
  const video = mediaType.startsWith("video/");
  const local = await deps.local(uid);
  if (local) {
    if (video) return geoInVideoSource(bufferSource(local));
    if (!readableStart(local, false)) throw new NotReadable("not a picture the place reader understands");
    return geoInImage(local);
  }
  if (!deps.client) throw new Error("Not signed in");
  if (!(await deps.mayDownload())) throw new Held("held for a metered connection or saving power");
  const opened = await openVerifiedSeekable(deps.client, uid, signal);
  if (opened === UNVERIFIED) throw new NotReadable("a file whose blocks do not match its signed list");
  if (!opened) {
    if (video) throw new NotReadable("video too old to read in ranges");
    const whole = await wholeUpTo(deps.client, uid, WHOLE_READ_MAX, signal);
    if (!readableStart(whole, false)) throw new NotReadable("not a picture the place reader understands");
    return geoInImage(whole);
  }
  try {
    return video ? await geoInVideoSource(rangeSource(opened.stream, opened.size)) : await geoInRemoteImage(opened);
  } finally {
    opened.close();
  }
}

export type FileGeoReply = { state: "working" } | { state: "held" } | { state: "done"; geo: Geo | null };

type GeoStore = {
  get(uid: string): { geo: Geo | null } | null;
  put(uid: string, geo: Geo | null): void;
};

/** The files waiting to be read for their place, a few at a time, the viewer's first; what was found is kept. */
export class FilePlaces {
  private readonly line: string[] = [];
  private readonly waiting = new Set<string>();
  private readonly running = new Map<string, AbortController>();
  private readonly failures = new Map<string, { count: number; until: number; held?: true }>();
  private readonly urgent = new Set<string>();
  private readonly parked = new Set<string>();
  private wake: ReturnType<typeof setTimeout> | null = null;
  private wakeTime = Number.POSITIVE_INFINITY;
  private passUsed = 0;
  private passOpensAt = Number.NEGATIVE_INFINITY;
  private generation = 0;
  private tally = { read: 0, found: 0, held: 0, failed: 0 };

  constructor(
    private readonly read: (uid: string, signal: AbortSignal) => Promise<Geo | null>,
    private readonly store: GeoStore,
    private readonly opts: { concurrency?: number; deadlineMs?: number; now?: () => number; passReads?: number; passGapMs?: number; log?: (line: string) => void } = {},
  ) {}

  /** What the file was read to say before: a place, null for none, undefined when not read yet. */
  stored(uid: string): Geo | null | undefined {
    const kept = this.store.get(uid);
    return kept ? kept.geo : undefined;
  }

  /** Whether the file is waiting to be read, being read, or pausing after a failed read. */
  busy(uid: string): boolean {
    if (this.waiting.has(uid) || this.running.has(uid)) return true;
    const failed = this.failures.get(uid);
    return !!failed && failed.count < MAX_FAILURES && this.now() < failed.until;
  }

  /** Puts the file in line (first with `first`); false once it is left until the next session. */
  want(uid: string, first = false): boolean {
    if (first) this.urgent.add(uid);
    if (this.running.has(uid)) return true;
    if (this.waiting.has(uid)) {
      if (first) {
        this.line.splice(this.line.indexOf(uid), 1);
        this.line.unshift(uid);
        this.pump();
      }
      return true;
    }
    const failed = this.failures.get(uid);
    if (failed && failed.count >= MAX_FAILURES) return false;
    if (failed && this.now() < failed.until) return true;
    if (first) this.line.unshift(uid);
    else this.line.push(uid);
    this.waiting.add(uid);
    this.pump();
    return true;
  }

  /** For the viewer: the place once read, the file put first in line until then. */
  ask(uid: string): FileGeoReply {
    const geo = this.stored(uid);
    if (geo !== undefined) return { state: "done", geo };
    const failed = this.failures.get(uid);
    if (failed?.held && this.now() < failed.until) return { state: "held" };
    return this.want(uid, true) ? { state: "working" } : { state: "done", geo: null };
  }

  /** Forgets the line and stops the reads under way, for a sign-out or a lock. */
  clear(): void {
    this.generation++;
    for (const stop of this.running.values()) stop.abort();
    this.running.clear();
    this.line.length = 0;
    this.waiting.clear();
    this.failures.clear();
    this.urgent.clear();
    this.parked.clear();
    if (this.wake) clearTimeout(this.wake);
    this.wake = null;
    this.wakeTime = Number.POSITIVE_INFINITY;
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** Whether the pass has reads left, a new one opening once the gap after the last has passed. */
  private passOpen(): boolean {
    if (this.passUsed < (this.opts.passReads ?? PASS_READS)) return true;
    if (this.now() < this.passOpensAt) return false;
    this.passUsed = 0;
    return true;
  }

  private spend(back = false): void {
    this.passUsed = Math.max(0, this.passUsed + (back ? -1 : 1));
    if (this.passUsed >= (this.opts.passReads ?? PASS_READS)) this.passOpensAt = this.now() + (this.opts.passGapMs ?? PASS_GAP_MS);
  }

  /** Takes the file up again by itself once its pause is over. */
  private park(uid: string, until: number): void {
    this.parked.add(uid);
    this.wakeAt(until);
  }

  private wakeAt(at: number): void {
    if (this.wake && this.wakeTime <= at) return;
    if (this.wake) clearTimeout(this.wake);
    this.wakeTime = at;
    this.wake = setTimeout(() => {
      this.wake = null;
      this.wakeTime = Number.POSITIVE_INFINITY;
      const due = [...this.parked].filter((uid) => this.now() >= (this.failures.get(uid)?.until ?? 0));
      for (const uid of due) {
        this.parked.delete(uid);
        this.want(uid);
      }
      this.pump();
      if (this.parked.size > 0) this.wakeAt(Math.min(...[...this.parked].map((uid) => this.failures.get(uid)?.until ?? 0)));
    }, Math.max(0, at - this.now()));
    this.wake.unref?.();
  }

  /** The next file to read: the viewer's in their own lane, else the map's while the pass and the slots allow. */
  private next(): number {
    const urgentRunning = [...this.running.keys()].filter((uid) => this.urgent.has(uid)).length;
    if (urgentRunning < URGENT_LANES) {
      const urgent = this.line.findIndex((uid) => this.urgent.has(uid));
      if (urgent >= 0) return urgent;
    }
    if (this.running.size - urgentRunning >= (this.opts.concurrency ?? READ_CONCURRENCY)) return -1;
    const background = this.line.findIndex((uid) => !this.urgent.has(uid));
    if (background < 0) return -1;
    if (!this.passOpen()) {
      this.wakeAt(this.passOpensAt);
      return -1;
    }
    this.spend();
    return background;
  }

  private pump(): void {
    for (let index = this.next(); index >= 0; index = this.next()) {
      const uid = this.line.splice(index, 1)[0]!;
      this.waiting.delete(uid);
      const stop = new AbortController();
      this.running.set(uid, stop);
      void this.run(uid, stop, this.generation);
    }
    if (this.running.size === 0) this.report();
  }

  /** One line for the reads since the last: how many, what they found and what was held back. */
  private report(): void {
    const t = this.tally;
    if (t.read + t.held + t.failed === 0) return;
    (this.opts.log ?? ((line: string) => process.stderr.write(`${line}\n`)))(
      `[fileplace] pass: ${t.read} read, ${t.found} with a place, ${t.held} held, ${t.failed} failed, ${this.line.length} waiting`,
    );
    this.tally = { read: 0, found: 0, held: 0, failed: 0 };
  }

  private async run(uid: string, stop: AbortController, generation: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stop.abort();
        reject(new Error("file read timed out"));
      }, this.opts.deadlineMs ?? READ_DEADLINE_MS);
    });
    try {
      const geo = await Promise.race([this.read(uid, stop.signal), deadline]);
      if (generation !== this.generation) return;
      this.store.put(uid, geo);
      this.failures.delete(uid);
      this.tally.read++;
      if (geo) this.tally.found++;
    } catch (e) {
      if (generation !== this.generation) return;
      if (e instanceof PartlyRead) {
        this.tally.read++;
        this.store.put(uid, null);
        this.failures.delete(uid);
        return;
      }
      if (e instanceof Held) {
        this.tally.held++;
        if (!this.urgent.has(uid)) this.spend(true);
        const count = this.failures.get(uid)?.count ?? 0;
        this.failures.set(uid, { count, until: this.now() + HELD_RETRY_MS, held: true });
        this.park(uid, this.now() + HELD_RETRY_MS);
        return;
      }
      if (!(e instanceof NotReadable)) this.tally.failed++;
      const count = e instanceof NotReadable ? MAX_FAILURES : (this.failures.get(uid)?.count ?? 0) + 1;
      const until = this.now() + RETRY_BASE_MS * 2 ** (count - 1);
      this.failures.set(uid, { count, until });
      if (count < MAX_FAILURES) this.park(uid, until);
    } finally {
      clearTimeout(timer);
      if (generation === this.generation) {
        this.running.delete(uid);
        this.urgent.delete(uid);
        this.pump();
      }
    }
  }
}
