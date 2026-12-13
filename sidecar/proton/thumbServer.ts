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
 * Grid thumbnails (and, at `<uid>/f/<l,t,r,b>`, people's covers cut to the face, and at
 * `<uid>/v`, videos to play, a byte range at a time) served
 * to the window over loopback HTTP, the way a web page gets its
 * images: the webview fetches several at once, decodes them off its main thread, and
 * never waits on the one request channel to the host. Before, each thumbnail crossed
 * that channel as base64 inside JSON, a batch at a time behind whatever else was queued,
 * and was parsed on the main thread, which is what made a large library load late.
 *
 * Reachable by nothing but the app's own window:
 *   - it listens on 127.0.0.1 only, so nothing on the network can connect;
 *   - every request names a 256-bit token minted at unlock and dropped at lock, which
 *     lives only in this process and the window, so another program or a web page in a
 *     browser cannot guess a URL;
 *   - the Host header must be this address exactly, so a hostname rebound to 127.0.0.1
 *     by a web page is refused;
 *   - no CORS header is sent, so no other origin can read a response;
 *   - responses carry `no-store`: the webview must not keep a decrypted thumbnail in its
 *     own disk cache, where the only copy on disk until now has been the sealed one.
 */

import { createServer, type Server } from "node:http";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { coverSideFor, parseFaceBox, type FaceBox } from "./faceCover.ts";
import { NOT_STREAMABLE, parseRange, type VideoAnswer, type VideoSource } from "./videoStream.ts";
import { appTools, askFromQuery, choosePlan, containerLengthS, feedStart, probeSource, probeTrackStreams, seeksByBytes, serveConverted } from "./videoConvert.ts";
import { extractSubtitle, PENDING, ProbeJobs, TextJobs, type TextRead } from "./videoTracks.ts";
import { matroskaStreams, streamRange } from "./matroskaTracks.ts";
import type { OpenedSeekable } from "./downloadSlots.ts";
import { diag, logStamp } from "./diag.ts";

/**
 * The bytes of one grid thumbnail, or null when there is none to give. `gone` fires when
 * the webview stops waiting, as it does for a tile scrolled away, so the thumbnail is not
 * fetched ahead of the ones still on screen.
 */
export type ThumbnailSource = (uid: string, gone: AbortSignal) => Promise<Buffer | null>;

/**
 * A person's cover cut to the face in `box`, `side` pixels square, for
 * `/t/<token>/<uid>/f/<l,t,r,b>?w=<px>`.
 */
export type FaceSource = (uid: string, box: FaceBox, gone: AbortSignal, side: number) => Promise<Buffer | null>;

/** A video to play, for `/t/<token>/<uid>/v`, read a byte range at a time. */
export type VideoLookup = (uid: string) => Promise<VideoAnswer>;

/**
 * A video to convert, for `/t/<token>/<uid>/c`, opened for that one answer and closed by it: a
 * source with a `close` is the answer's own. `gone` fires when the player hangs up.
 */
export type ConvertLookup = (uid: string, gone: AbortSignal) => Promise<VideoAnswer>;

/**
 * The answer for a video that can never be streamed, apart from 404 for one that cannot be
 * had just now: the viewer then plays it the older way without asking again.
 */
export const NOT_STREAMABLE_STATUS = 415;

/** A node uid: base64url halves joined by a tilde. Anything else is refused unread. */
const UID_SHAPE = /^[A-Za-z0-9_=~-]{1,256}$/;

/**
 * What the server is doing, for the app's log: the answers still open and since when, and
 * how the ones that ended went. A thumbnail that never arrives was invisible: the window
 * shows an empty tile, and nothing anywhere said whether the sidecar was still fetching it
 * or had never been asked. Counts and ages only, never uids.
 */
export type ServerStats = {
  open: number;
  oldestMs: number;
  served: number;
  missing: number;
  failed: number;
  dropped: number;
};
const openSince = new Map<number, number>();
let nextRequest = 0;
const ended = { served: 0, missing: 0, failed: 0, dropped: 0 };

/** The server's state now, and how the answers that ended since the last call went. */
export function takeServerStats(now = Date.now()): ServerStats {
  let oldest = now;
  for (const since of openSince.values()) oldest = Math.min(oldest, since);
  const out = { open: openSince.size, oldestMs: now - oldest, ...ended };
  ended.served = ended.missing = ended.failed = ended.dropped = 0;
  return out;
}

/** How often the server's line is written while it has anything to say. */
const STATS_EVERY_MS = 5_000;
let statsTimer: ReturnType<typeof setInterval> | null = null;

/**
 * With Detailed logging on, every few seconds while answers are open or have ended, one line
 * in the app's log:
 *   [HH:MM:SS] [sidecar] [thumbs] open=<n> oldest=<ms> served=<n> missing=<n> failed=<n> dropped=<n>
 * `dropped` is answers the window stopped waiting for (a tile scrolled away).
 */
function watchServer(): void {
  if (statsTimer || !diag.isDetailed()) return;
  statsTimer = setInterval(() => serverLogTick(), STATS_EVERY_MS);
  statsTimer.unref?.();
}

/** One look of the server's line; stops it once there is nothing to say or Detailed logging is off. */
export function serverLogTick(write: (line: string) => void = (line) => process.stderr.write(line)): void {
  const s = takeServerStats();
  if (!diag.isDetailed() || s.open + s.served + s.missing + s.failed + s.dropped === 0) {
    if (statsTimer) clearInterval(statsTimer);
    statsTimer = null;
    return;
  }
  write(
    `${logStamp()} [sidecar] [thumbs] open=${s.open} oldest=${s.oldestMs} served=${s.served} ` +
      `missing=${s.missing} failed=${s.failed} dropped=${s.dropped}\n`,
  );
}

let server: Server | null = null;
let port = 0;
let token: Buffer | null = null;
let source: ThumbnailSource | null = null;
let faces: FaceSource | null = null;
let videos: VideoLookup | null = null;
let converts: ConvertLookup | null = null;
/** A quick look at a video's first bytes, checked against nothing, for its track list only. */
export type HeadLookup = (uid: string, gone: AbortSignal) => Promise<OpenedSeekable | null>;
let heads: HeadLookup | null = null;

/** The IANA dynamic range: the browser blocks some lower ports a plain `listen(0)` can be given, such as 6667. */
const DYNAMIC_PORT_MIN = 49152;
const DYNAMIC_PORT_MAX = 65535;

export async function listenInDynamicRange(created: Server, pick = () => DYNAMIC_PORT_MIN + randomInt(DYNAMIC_PORT_MAX - DYNAMIC_PORT_MIN + 1)): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const candidate = pick();
    try {
      await new Promise<void>((resolve, reject) => {
        created.once("error", reject);
        created.listen(candidate, "127.0.0.1", () => {
          created.off("error", reject);
          resolve();
        });
      });
      const address = created.address();
      return typeof address === "object" && address ? address.port : candidate;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EADDRINUSE" || attempt >= 50) throw e;
    }
  }
}

/**
 * Starts serving (or keeps serving) and mints a fresh token, so a URL from before the
 * last lock is dead. Returns the base the window appends a uid to.
 */
export async function startThumbServer(
  from: ThumbnailSource,
  faceFrom?: FaceSource,
  videoFrom?: VideoLookup,
  convertFrom?: ConvertLookup,
  headFrom?: HeadLookup,
): Promise<string> {
  source = from;
  faces = faceFrom ?? null;
  videos = videoFrom ?? null;
  converts = convertFrom ?? null;
  heads = headFrom ?? null;
  token = randomBytes(32);
  if (!server) {
    const created = createServer((req, res) => void handle(req, res));
    port = await listenInDynamicRange(created);
    server = created;
  }
  return `http://127.0.0.1:${port}/t/${token.toString("base64url")}/`;
}

/** Stops answering: the token is forgotten at once, and the port is let go. */
export async function stopThumbServer(): Promise<void> {
  subtitleJobs.clear();
  token = null;
  source = null;
  faces = null;
  videos = null;
  converts = null;
  const running = server;
  server = null;
  port = 0;
  if (running) {
    running.closeAllConnections?.();
    await new Promise<void>((resolve) => running.close(() => resolve()));
  }
}

async function handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
  const refuse = (code: number) => {
    res.writeHead(code, { "Cache-Control": "no-store" });
    res.end();
  };
  const head = req.method === "HEAD";
  if (req.method !== "GET" && !head) return refuse(405);
  if (req.headers.host !== `127.0.0.1:${port}`) return refuse(403);

  // `/t/<token>/<uid>`, `/t/<token>/<uid>/f/<l,t,r,b>` for a cover cut to a face,
  // `/t/<token>/<uid>/v` for a video to play, or `/t/<token>/<uid>/c?ss=&hevc=&enc=` for one
  // the webview cannot play, converted while it plays.
  const [path, query = ""] = (req.url ?? "").split("?", 2);
  const parts = path.split("/");
  const face = parts.length === 6 && parts[4] === "f";
  const video = parts.length === 5 && parts[4] === "v";
  const converted = parts.length === 5 && parts[4] === "c";
  if ((parts.length !== 4 && !face && !video && !converted) || parts[0] !== "" || parts[1] !== "t") return refuse(404);
  // A player may ask what a video is before it asks for it; a picture is only fetched, and a
  // conversion is only started for a player that takes it.
  if (head && !video) return refuse(405);
  const given = Buffer.from(parts[2], "base64url");
  const current = token;
  if (!current || given.length !== current.length || !timingSafeEqual(given, current)) {
    return refuse(403);
  }
  let uid: string;
  try {
    uid = decodeURIComponent(parts[3]);
  } catch {
    return refuse(400);
  }
  if (!UID_SHAPE.test(uid) || !source) return refuse(404);
  const box = face ? parseFaceBox(parts[5]) : null;
  if (face && (!box || !faces)) return refuse(404);
  // How large the window draws the circle, in device pixels: a small one is cut small.
  const side = coverSideFor(Number(new URLSearchParams(query).get("w") ?? NaN));

  const gone = new AbortController();
  // A video's answer stays open for as long as it plays: counted with the pictures, it
  // would read as a stall in the server's line, so only pictures are counted.
  const id = nextRequest++;
  const plays = video || converted;
  if (!plays) {
    openSince.set(id, Date.now());
    watchServer();
  }
  res.on("close", () => {
    if (!res.writableFinished) gone.abort();
    if (plays) return;
    openSince.delete(id);
    if (!res.writableFinished) ended.dropped++;
  });
  if (video) return serveVideo(uid, req, res, head, gone.signal, refuse);
  if (converted) return serveConversion(uid, new URLSearchParams(query), res, gone.signal, refuse);
  try {
    const bytes = box && faces ? await faces(uid, box, gone.signal, side) : await source(uid, gone.signal);
    if (gone.signal.aborted) return;
    if (!bytes) {
      ended.missing++;
      return refuse(404);
    }
    ended.served++;
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(bytes);
  } catch {
    ended.failed++;
    refuse(500);
  }
}

/**
 * A video as a fragmented MP4 from `ss` seconds in, made while it plays. Read through the
 * conversion lookup when there is one, which opens the video for this answer alone, and closed
 * however the answer ends; otherwise through the player's own lookup, which keeps its videos.
 */
async function serveConversion(
  uid: string,
  query: URLSearchParams,
  res: import("node:http").ServerResponse,
  gone: AbortSignal,
  refuse: (code: number) => void,
): Promise<void> {
  const asked = askFromQuery(query);
  const tools = appTools();
  const own = converts;
  const shared = videos;
  if (!asked) return refuse(400);
  if (!tools || (!own && !shared)) return refuse(404);
  let found: VideoAnswer;
  try {
    found = await diag.time("drive", "convert_open", () => (own ? own(uid, gone) : shared!(uid)));
  } catch {
    return refuse(500);
  }
  if (found === NOT_STREAMABLE) return refuse(NOT_STREAMABLE_STATUS);
  const video = found;
  try {
    if (gone.aborted) return;
    if (!video || video.size <= 0) return refuse(404);
    const probed = await diag.time("drive", "convert_probe", () => probeSource(tools.ffprobe, video, gone));
    if (gone.aborted) return;
    if (video.refused?.()) return refuse(NOT_STREAMABLE_STATUS);
    if (asked.startS > 0 && !video.durationS && seeksByBytes(probed)) {
      video.durationS = (await lengthOf(`${uid}|${video.size}`, () => containerLengthS(tools.ffprobe, video, gone, probed))) ?? undefined;
      if (gone.aborted) return;
    }
    const fed = await diag.time("drive", "convert_feed", () => feedStart(tools.ffprobe, video, probed, asked.startS, gone));
    if (gone.aborted) return;
    if (video.refused?.()) return refuse(NOT_STREAMABLE_STATUS);
    const plan = choosePlan(probed, asked.hevcPlays, asked.encode, asked.audio, asked.burn !== null);
    await serveConverted(tools.ffmpeg, video, plan, fed.cutS, res, gone, undefined, fed.from, asked.audio, asked.burn, fed.head);
  } finally {
    if (own) video?.close?.();
  }
}

/** The video `uid` opened for one reader, from the player's download when `fromPlayer`, and how to let it go. */
async function openToRead(uid: string, gone: AbortSignal, fromPlayer: boolean): Promise<{ video: VideoSource; done: () => void } | null> {
  const shared = videos;
  if (!UID_SHAPE.test(uid)) return null;
  if (fromPlayer && shared) {
    const held = await shared(uid).catch(() => null);
    if (held && held !== NOT_STREAMABLE && held.size > 0 && !gone.aborted) return { video: held, done: () => {} };
  }
  const own = converts;
  if (!own && !shared) return null;
  const found = await (own ? own(uid, gone) : shared!(uid)).catch(() => null);
  if (!found || found === NOT_STREAMABLE) return null;
  if (gone.aborted || found.size <= 0) {
    if (own) found.close?.();
    return null;
  }
  return { video: found, done: () => (own ? found.close?.() : undefined) };
}

const trackProbes = new ProbeJobs<unknown[] | null>(null);
const TRACK_PROBE_MAX_MS = 90_000;

/** The sound and subtitle streams of the video `uid` as ffprobe lists them, null when they cannot be read, PENDING while read. */
export function videoTrackStreams(uid: string, fromPlayer: boolean): unknown[] | null | typeof PENDING {
  const tools = appTools();
  if (!tools || !UID_SHAPE.test(uid)) return null;
  return trackProbes.ask(uid, async () => {
    const gone = AbortSignal.timeout(TRACK_PROBE_MAX_MS);
    const head = await heads?.(uid, gone).catch(() => null);
    if (head && head.size > 0) {
      const probe = async () => {
        const own = await matroskaStreams(streamRange(head.stream), head.size).catch(() => null);
        head.close();
        return own ? own.filter((s) => s.codec_type !== "video") : playerTracks(uid, gone, fromPlayer, tools.ffprobe);
      };
      return { key: `${uid}|${head.size}`, probe, done: head.close };
    }
    head?.close();
    const opened = await openToRead(uid, gone, fromPlayer);
    if (!opened) return null;
    return { key: `${uid}|${opened.video.size}`, probe: () => trackStreamsOf(opened.video, tools.ffprobe, gone), done: opened.done };
  });
}

/** The track list from the video the player opens, for a file whose head is not Matroska. */
async function playerTracks(uid: string, gone: AbortSignal, fromPlayer: boolean, ffprobe: string): Promise<unknown[] | null> {
  const opened = await openToRead(uid, gone, fromPlayer);
  if (!opened) return null;
  try {
    return await trackStreamsOf(opened.video, ffprobe, gone);
  } finally {
    opened.done();
  }
}

/** A video's sound and subtitle streams: a Matroska file's from the few ranges that hold them, any other through ffprobe. */
async function trackStreamsOf(video: VideoSource, ffprobe: string, gone: AbortSignal): Promise<unknown[] | null> {
  const read = async (start: number, end: number) => {
    const parts: Uint8Array[] = [];
    for await (const part of video.read(start, end, gone)) parts.push(part);
    return Buffer.concat(parts);
  };
  const own = await matroskaStreams(read, video.size).catch(() => null);
  if (own) return own.filter((s) => s.codec_type !== "video");
  return probeTrackStreams(ffprobe, video, gone);
}

const lengthProbes = new ProbeJobs<number | null>(null);
const LENGTH_PROBE_MAX_MS = 90_000;
const LENGTHS_KEPT = 64;
/** Container lengths by video and size, read once for the viewer's bar and a seek that needs them. */
const lengthsRead = new Map<string, Promise<number | null>>();

/** The length kept for `key`, else the one `read` gives, kept unless it says none. */
function lengthOf(key: string, read: () => Promise<number | null>): Promise<number | null> {
  const kept = lengthsRead.get(key);
  if (kept) {
    lengthsRead.delete(key);
    lengthsRead.set(key, kept);
    return kept;
  }
  const reading = read().catch(() => null).then((s) => {
    if (s === null && lengthsRead.get(key) === reading) lengthsRead.delete(key);
    return s;
  });
  lengthsRead.set(key, reading);
  while (lengthsRead.size > LENGTHS_KEPT) lengthsRead.delete(lengthsRead.keys().next().value!);
  return reading;
}

/** How long the video `uid` plays in seconds, from Drive or else its container; null when neither says, PENDING while read. */
export function videoLength(uid: string, fromPlayer: boolean): number | null | typeof PENDING {
  const tools = appTools();
  if (!tools || !UID_SHAPE.test(uid)) return null;
  return lengthProbes.ask(uid, async () => {
    const gone = AbortSignal.timeout(LENGTH_PROBE_MAX_MS);
    const opened = await openToRead(uid, gone, fromPlayer);
    if (!opened) return null;
    const key = `${uid}|${opened.video.size}`;
    const own = () => containerLengthS(tools.ffprobe, opened.video, gone);
    // A read another asker started and lost is made again with this one's own download.
    const probe = async () => opened.video.durationS || ((await lengthOf(key, own)) ?? (await lengthOf(key, own)));
    return { key, probe, done: opened.done };
  });
}

const subtitleJobs = new TextJobs();

/** Starts reading subtitle stream `n` of the video `uid` as WebVTT; the id to read it by, or null without the app's ffmpeg. */
export function startSubtitle(uid: string, n: number, fromPlayer: boolean): string | null {
  const tools = appTools();
  if (!tools || !UID_SHAPE.test(uid)) return null;
  return subtitleJobs.start(async (write, gone) => {
    const opened = await openToRead(uid, gone, fromPlayer);
    if (!opened) return false;
    try {
      return await extractSubtitle(tools.ffmpeg, opened.video, n, write, gone);
    } finally {
      opened.done();
    }
  });
}

export const readSubtitle = (id: string, from: number): TextRead | null => subtitleJobs.read(id, from);
export const stopSubtitle = (id: string): void => subtitleJobs.stop(id);

/**
 * One range of a video, or all of it, as a player asks: `206 Partial Content` for a
 * `Range`, written as it is decrypted and no faster than the player takes it, and stopped
 * as soon as the player hangs up (it does, every time it seeks).
 */
async function serveVideo(
  uid: string,
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
  head: boolean,
  gone: AbortSignal,
  refuse: (code: number) => void,
): Promise<void> {
  const lookup = videos;
  if (!lookup) return refuse(404);
  let found: VideoAnswer;
  try {
    found = await lookup(uid);
  } catch {
    return refuse(500);
  }
  if (gone.aborted) return;
  if (found === NOT_STREAMABLE) return refuse(NOT_STREAMABLE_STATUS);
  const video: VideoSource | null = found;
  if (!video || video.size <= 0) return refuse(404);
  const range = parseRange(req.headers.range, video.size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { "Content-Range": `bytes */${video.size}`, "Cache-Control": "no-store" });
    res.end();
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? video.size - 1;
  res.writeHead(range ? 206 : 200, {
    "Content-Type": video.mime,
    "Content-Length": String(end - start + 1),
    "Accept-Ranges": "bytes",
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${video.size}` } : {}),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (head) {
    res.end();
    return;
  }
  const length = end - start + 1;
  let sent = 0;
  try {
    for await (const piece of video.read(start, end, gone)) {
      if (gone.aborted) break;
      sent += piece.length;
      if (!res.write(piece)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            res.off("drain", done);
            res.off("close", done);
            resolve();
          };
          res.on("drain", done);
          res.on("close", done);
        });
      }
    }
    if (gone.aborted) return;
    // Fewer bytes than were promised: ending the answer normally would leave the player
    // waiting for the rest for ever. Cutting the connection makes it give up, and the
    // viewer falls back.
    if (sent < length) {
      diag.log("drive", "video_cut", { start, sent, length });
      res.destroy();
    } else res.end();
  } catch {
    // The headers are out: all that can be said now is that the answer stops short.
    diag.log("drive", "video_cut", { start, sent, length, failed: 1 });
    res.destroy();
  }
}
