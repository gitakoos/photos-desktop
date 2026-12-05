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

// A Drive video the Windows webview cannot play, played as a fragmented MP4 the app's ffmpeg makes
// while it plays. The decrypted bytes go into ffmpeg's input pipe as Drive gives them, a range at a
// time, and its output pipe goes straight to the player, so neither the video nor the copy is ever
// written to the disk and a video of any size starts at once. A seek in a transport or program
// stream starts the feed near the place asked for rather than at the start.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import type { OpenedSeekable, VerifiedSeekable } from "./downloadSlots.ts";
import { probeBeside } from "./scanFrames.ts";
import type { VideoSource } from "./videoStream.ts";

/** How the picture reaches the player: copied as it is (an HEVC one tagged so the player knows it), or encoded as H.264. */
export type ConvertVideo = "copy" | "hvc1" | "x264";
/** How the sound reaches it: AAC or MP3 copied, encoded as AAC, or left out when there is none. */
export type ConvertAudio = "copy-aac" | "copy-mp3" | "aac" | "none";
export type ConvertPlan = { video: ConvertVideo; audio: ConvertAudio };

/**
 * What ffprobe read off a video: its codecs, null for a stream it does not have, its container as
 * ffprobe names it, and the time its first packet carries.
 */
export type ProbedVideo = { video: string | null; audio: string | null; format?: string | null; startS?: number | null };

/** How much of the start of a video ffprobe reads, enough for every container's header ahead of its pictures. */
export const PROBE_HEAD_BYTES = 8 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 30_000;
const PROBE_OUT_MAX_BYTES = 1024 * 1024;
/** The largest MP4 index moved ahead of its pictures in memory. */
const MAX_MOVED_INDEX = 64 * 1024 * 1024;

const MAX_START_S = 48 * 3600;

/**
 * What a converted video's address asks for: where to start, whether the webview plays HEVC, and
 * whether to encode the picture whatever it is. Null for an address this server does not answer.
 */
export type ConvertAsk = { startS: number; hevcPlays: boolean; encode: boolean };

export function askFromQuery(query: URLSearchParams): ConvertAsk | null {
  const ss = Number(query.get("ss") ?? 0);
  if (!Number.isFinite(ss) || ss < 0 || ss > MAX_START_S) return null;
  return { startS: ss, hevcPlays: query.get("hevc") === "1", encode: query.get("enc") === "1" };
}

/**
 * How a video is converted: its picture copied when the webview plays it in an MP4 (H.264, and HEVC
 * where the webview says so), its sound copied when it is AAC or MP3; the rest encoded. A video
 * ffprobe could not read is encoded whole, which is what ffmpeg has the best chance with.
 */
export function choosePlan(probed: ProbedVideo | null, hevcPlays: boolean, encode: boolean): ConvertPlan {
  if (!probed) return { video: "x264", audio: "aac" };
  const video: ConvertVideo = encode
    ? "x264"
    : probed.video === "h264"
      ? "copy"
      : probed.video === "hevc" && hevcPlays
        ? "hvc1"
        : "x264";
  const audio: ConvertAudio = !probed.audio
    ? "none"
    : encode
      ? "aac"
      : probed.audio === "aac"
        ? "copy-aac"
        : probed.audio === "mp3"
          ? "copy-mp3"
          : "aac";
  return { video, audio };
}

/** ffprobe's arguments for the streams and container of the video on its input pipe, as JSON. */
export function probeArgs(): string[] {
  return ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", "pipe:0"];
}

/** ffprobe's arguments for only the time the first packet on its input pipe carries, as JSON. */
export function startTimeArgs(): string[] {
  return ["-v", "error", "-print_format", "json", "-show_entries", "format=start_time", "pipe:0"];
}

type ProbeJson = {
  streams?: { codec_type?: string; codec_name?: string; disposition?: { attached_pic?: number } }[];
  format?: { format_name?: string; start_time?: string };
};

function parsed(json: string): ProbeJson | null {
  try {
    const read = JSON.parse(json);
    return read && typeof read === "object" ? read : null;
  } catch {
    return null;
  }
}

function startOf(read: ProbeJson): number | null {
  const start = Number(read.format?.start_time);
  return read.format?.start_time !== undefined && Number.isFinite(start) ? start : null;
}

/** The codecs, container and first time in ffprobe's JSON; null when it is not that. */
export function probedFrom(json: string): ProbedVideo | null {
  const read = parsed(json);
  if (!read) return null;
  const streams = Array.isArray(read.streams) ? read.streams : [];
  // A cover picture inside the file is a video stream to ffprobe and nothing to play.
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === "audio");
  return { video: video?.codec_name ?? null, audio: audio?.codec_name ?? null, format: read.format?.format_name ?? null, startS: startOf(read) };
}

/** The time of the first packet in ffprobe's JSON, null when it says none. */
export function startTimeFrom(json: string): number | null {
  const read = parsed(json);
  return read ? startOf(read) : null;
}

/**
 * ffmpeg's arguments for the fragmented MP4 of the video on its input pipe, from `startS` seconds
 * in. The start is cut on the output side, the only side a pipe can be cut on: a copied picture
 * starts at the first key frame from there.
 */
export function convertArgs(plan: ConvertPlan, startS: number): string[] {
  // Encoded no larger than 1920 on a side, so a 4K clip keeps up with the player.
  const video =
    plan.video === "x264"
      ? ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-vf", "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"]
      : plan.video === "hvc1"
        ? ["-c:v", "copy", "-tag:v", "hvc1"]
        : ["-c:v", "copy"];
  // AAC from a transport stream carries ADTS headers, which an MP4 holds without.
  const audio =
    plan.audio === "none"
      ? ["-an"]
      : plan.audio === "aac"
        ? ["-c:a", "aac", "-ac", "2"]
        : plan.audio === "copy-aac"
          ? ["-c:a", "copy", "-bsf:a", "aac_adtstoasc"]
          : ["-c:a", "copy"];
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-i",
    "pipe:0",
    ...(startS > 0 ? ["-ss", startS.toFixed(3)] : []),
    "-map",
    "0:v:0",
    ...(plan.audio === "none" ? [] : ["-map", "0:a:0?"]),
    "-sn",
    "-dn",
    ...video,
    ...audio,
    "-f",
    "mp4",
    "-movflags",
    "frag_keyframe+empty_moov+default_base_moof",
    "pipe:1",
  ];
}

// ---- An MP4 whose index sits behind its pictures ----

type Box = { type: string; start: number; size: number };

async function bytesOf(source: VideoSource, start: number, end: number, gone: AbortSignal): Promise<Buffer> {
  const pieces: Uint8Array[] = [];
  for await (const piece of source.read(start, end, gone)) pieces.push(piece);
  return Buffer.concat(pieces);
}

/** The most top-level boxes read before the index: a fragmented MP4 has thousands, and nothing to move. */
const MAX_TOP_BOXES = 64;

/**
 * The top-level boxes of an MP4 of `size` bytes up to its index, or null when it does not read as
 * one. Each box header is a read of its own, which on Drive is a range downloaded.
 */
async function topBoxes(source: VideoSource, gone: AbortSignal): Promise<Box[] | null> {
  const boxes: Box[] = [];
  let at = 0;
  while (at < source.size) {
    if (boxes.length >= MAX_TOP_BOXES) return null;
    if (source.size - at < 8) return null;
    const head = await bytesOf(source, at, Math.min(at + 15, source.size - 1), gone);
    if (head.length < 8) return null;
    let size = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    if (!/^[a-zA-Z0-9 ]{4}$/.test(type)) return null;
    if (size === 1) {
      if (head.length < 16) return null;
      size = Number(head.readBigUInt64BE(8));
    } else if (size === 0) size = source.size - at;
    if (size < 8 || at + size > source.size) return null;
    boxes.push({ type, start: at, size });
    if (type === "moov") return boxes;
    at += size;
  }
  return boxes;
}

const INDEX_PARENTS = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

/**
 * Adds `shift` to every chunk offset at or past `from` in the MP4 index `moov`, in place. False
 * when one no longer fits its field or the index does not read.
 */
export function shiftChunkOffsets(moov: Buffer, from: number, shift: number): boolean {
  const walk = (start: number, end: number): boolean => {
    let at = start;
    while (at + 8 <= end) {
      let size = moov.readUInt32BE(at);
      const type = moov.toString("latin1", at + 4, at + 8);
      let body = at + 8;
      if (size === 1) {
        if (at + 16 > end) return false;
        size = Number(moov.readBigUInt64BE(at + 8));
        body = at + 16;
      } else if (size === 0) size = end - at;
      if (size < body - at || at + size > end) return false;
      if (INDEX_PARENTS.has(type) && !walk(body, at + size)) return false;
      if (type === "stco" || type === "co64") {
        const wide = type === "co64";
        if (body + 8 > at + size) return false;
        const count = moov.readUInt32BE(body + 4);
        const step = wide ? 8 : 4;
        if (body + 8 + count * step > at + size) return false;
        for (let i = 0; i < count; i++) {
          const p = body + 8 + i * step;
          const offset = wide ? Number(moov.readBigUInt64BE(p)) : moov.readUInt32BE(p);
          if (offset < from) continue;
          const moved = offset + shift;
          if (wide) moov.writeBigUInt64BE(BigInt(moved), p);
          else if (moved > 0xffffffff) return false;
          else moov.writeUInt32BE(moved, p);
        }
      }
      at += size;
    }
    return true;
  };
  return walk(8, moov.length);
}

/**
 * The bytes of `source` in an order ffmpeg can read from a pipe: as they are, or for an MP4 whose
 * index comes after its pictures, with the index moved ahead of them and its offsets moved along.
 */
export async function* pipeOrder(source: VideoSource, gone: AbortSignal): AsyncGenerator<Uint8Array> {
  const boxes = await topBoxes(source, gone).catch(() => null);
  const moov = boxes?.find((b) => b.type === "moov");
  const mdat = boxes?.find((b) => b.type === "mdat");
  if (!moov || !mdat || moov.start < mdat.start || moov.size > MAX_MOVED_INDEX) {
    yield* source.read(0, source.size - 1, gone);
    return;
  }
  const index = await bytesOf(source, moov.start, moov.start + moov.size - 1, gone);
  if (gone.aborted) return;
  if (!shiftChunkOffsets(index, mdat.start, moov.size)) {
    yield* source.read(0, source.size - 1, gone);
    return;
  }
  if (mdat.start > 0) yield* source.read(0, mdat.start - 1, gone);
  yield index;
  yield* source.read(mdat.start, moov.start - 1, gone);
  const after = moov.start + moov.size;
  if (after < source.size) yield* source.read(after, source.size - 1, gone);
}

// ---- A Drive video read in ranges ----

/** How much is read from Drive at a time, and how many of those pieces are kept to be read again. */
const RANGE_PIECE = 1024 * 1024;
const KEPT_PIECES = 16;

/**
 * A Drive video read in ranges, a piece at a time as it is asked for, the last few pieces kept: the
 * probe, an index read from the end and the feed then read the start once. Once the read is refused
 * (a block did not match the file's signed list) nothing more is given, kept pieces included, and
 * the source says so. `close` gives its download slot back.
 */
export function rangedSource(opened: OpenedSeekable & Partial<Pick<VerifiedSeekable, "refused">>, mime: string, durationS?: number): VideoSource {
  const kept = new Map<number, Buffer>();
  const refused = () => opened.refused?.() ?? false;
  const unlessRefused = () => {
    if (!refused()) return;
    kept.clear();
    throw new Error("a block of the video does not match its signed list");
  };
  let line: Promise<unknown> = Promise.resolve();
  const fetch = async (index: number): Promise<Buffer> => {
    const at = index * RANGE_PIECE;
    const want = Math.min(RANGE_PIECE, opened.size - at);
    await opened.stream.seek(at);
    const parts: Uint8Array[] = [];
    let got = 0;
    while (got < want) {
      const { value, done } = await opened.stream.read(want - got);
      if (value?.byteLength) {
        parts.push(value);
        got += value.byteLength;
      }
      if (done || !value?.byteLength) break;
    }
    if (got < want) throw new Error("the video ended before the size Drive gives it");
    return Buffer.concat(parts);
  };
  const piece = async (index: number): Promise<Buffer> => {
    const have = kept.get(index);
    if (have) {
      kept.delete(index);
      kept.set(index, have);
      return have;
    }
    // One seek and read at a time: the stream has one position.
    const run = line.then(() => fetch(index));
    line = run.catch(() => {});
    const bytes = await run;
    kept.set(index, bytes);
    if (kept.size > KEPT_PIECES) kept.delete(kept.keys().next().value!);
    return bytes;
  };
  return {
    size: opened.size,
    mime,
    durationS,
    async *read(start, end, gone) {
      let at = start;
      while (at <= end && !gone.aborted) {
        const index = Math.floor(at / RANGE_PIECE);
        unlessRefused();
        const bytes = await piece(index);
        unlessRefused();
        const base = index * RANGE_PIECE;
        const to = Math.min(bytes.length, end - base + 1);
        yield bytes.subarray(at - base, to);
        at = base + to;
      }
    },
    close: () => opened.close(),
    refused,
  };
}

// ---- Starting the feed near a seek ----

/**
 * The containers a feed can start anywhere in, as ffprobe names them: a transport stream (TS, MTS,
 * M2TS) and a program stream (MPG, VOB), whose packets each carry their own time and whose demuxer
 * finds the next packet from any byte. Every other container starts from its beginning.
 */
const BYTE_SEEKABLE = new Set(["mpegts", "mpeg"]);
/** How much of the stream at an offset ffprobe reads for the time there. */
export const SEEK_PROBE_BYTES = 2 * 1024 * 1024;
/** The furthest before the place asked for a feed may start: the rest is decoded only to be dropped. */
const MAX_SEEK_GAP_S = 30;
const SEEK_TRIES = 3;

/** Where a feed starts, and how much of it ffmpeg then cuts off the front. */
export type FeedStart = { from: number; cutS: number };

/** The bytes one packet takes, which an offset is rounded down to: 188 for TS, 192 for M2TS, 1 for anything else. */
export function packetBytes(head: Uint8Array): number {
  if (head.length > 196 && head[4] === 0x47 && head[196] === 0x47 && head[0] !== 0x47) return 192;
  if (head.length > 188 && head[0] === 0x47 && head[188] === 0x47) return 188;
  return 1;
}

/** Where a feed is tried for `targetS`: in proportion to the size, a little before, on a packet's start. */
export function offsetFor(size: number, durationS: number, targetS: number, packet: number): number {
  const at = Math.floor((size * Math.max(0, Math.min(targetS, durationS))) / durationS);
  return Math.max(0, Math.min(at - (at % packet), size - packet));
}

/** How far before the place asked for the first try aims, so the time found there falls short of it. */
export function seekLeadS(durationS: number): number {
  return Math.max(3, durationS * 0.02);
}

/**
 * Where to feed `source` from for a play that starts `startS` in: for a stream whose packets carry
 * their times, an offset estimated from its size and Drive's duration, moved until the time ffprobe
 * finds there falls before `startS` by less than `MAX_SEEK_GAP_S`; else, or when the times do not add
 * up (a clock that wrapped, clips joined), the start, with ffmpeg cutting the whole way.
 */
export async function feedStart(
  ffprobe: string,
  source: VideoSource,
  probed: ProbedVideo | null,
  startS: number,
  gone: AbortSignal,
  run: Spawn = spawnHidden,
): Promise<FeedStart> {
  const fromStart = { from: 0, cutS: startS };
  const durationS = source.durationS ?? 0;
  const firstS = probed?.startS ?? null;
  if (startS <= 0 || durationS <= 0 || firstS === null || !BYTE_SEEKABLE.has(probed?.format ?? "")) return fromStart;
  const packet = packetBytes(await bytesOf(source, 0, Math.min(source.size, 200) - 1, gone));
  let aimS = startS - seekLeadS(durationS);
  for (let tries = 0; tries < SEEK_TRIES && !gone.aborted; tries++) {
    const from = offsetFor(source.size, durationS, aimS, packet);
    if (from === 0) return fromStart;
    const end = Math.min(source.size, from + SEEK_PROBE_BYTES) - 1;
    const json = await runProbe(ffprobe, startTimeArgs(), source.read(from, end, gone), gone, run);
    const thereS = json === null ? null : startTimeFrom(json);
    if (thereS === null) return fromStart;
    const atS = thereS - firstS;
    if (atS < 0 || atS > durationS) return fromStart;
    if (atS > startS) aimS -= atS - startS + seekLeadS(durationS);
    else if (startS - atS > MAX_SEEK_GAP_S) aimS += startS - atS - seekLeadS(durationS);
    else return { from, cutS: startS - atS };
  }
  return fromStart;
}

// ---- Running the tools ----

/** The app's ffmpeg and ffprobe, as the host names them in `PFP_FFMPEG`; null when they are not there. */
export function appTools(named = process.env.PFP_FFMPEG): { ffmpeg: string; ffprobe: string } | null {
  if (!named || !isAbsolute(named) || !existsSync(named)) return null;
  const ffprobe = probeBeside(named);
  return existsSync(ffprobe) ? { ffmpeg: named, ffprobe } : null;
}

export type Spawn = (command: string, args: string[]) => ChildProcess;

const spawnHidden: Spawn = (command, args) => spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });

/**
 * Writes `bytes` into the child's input until they end, `gone` fires or the child stops reading,
 * then closes it. A child that exits early breaks the pipe, which is no error here.
 */
/** Writes `bytes` to the child's input and ends it; false when the source broke off, which the caller stops the child for. */
async function feed(child: ChildProcess, bytes: AsyncIterable<Uint8Array>, gone: AbortSignal): Promise<boolean> {
  const stdin = child.stdin;
  if (!stdin) return true;
  stdin.on("error", () => {});
  try {
    for await (const piece of bytes) {
      if (gone.aborted || stdin.destroyed) break;
      if (!stdin.write(piece)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            stdin.off("drain", done);
            stdin.off("close", done);
            resolve();
          };
          stdin.on("drain", done);
          stdin.on("close", done);
        });
      }
    }
  } catch {
    return false;
  }
  if (!stdin.destroyed) stdin.end();
  return true;
}

async function* headOf(bytes: AsyncIterable<Uint8Array>, limit: number): AsyncGenerator<Uint8Array> {
  let given = 0;
  for await (const piece of bytes) {
    const room = limit - given;
    if (room <= 0) return;
    yield piece.length > room ? piece.subarray(0, room) : piece;
    given += Math.min(piece.length, room);
  }
}

/** The codecs of `source`, read by ffprobe at `ffprobe` from the start of it; null when it could not say. */
export async function probeSource(ffprobe: string, source: VideoSource, gone: AbortSignal, run: Spawn = spawnHidden): Promise<ProbedVideo | null> {
  const json = await runProbe(ffprobe, probeArgs(), headOf(pipeOrder(source, gone), PROBE_HEAD_BYTES), gone, run);
  return json === null ? null : probedFrom(json);
}

/** What ffprobe at `ffprobe`, run with `args`, writes for `bytes` fed to it; null when it fails. */
async function runProbe(ffprobe: string, args: string[], bytes: AsyncIterable<Uint8Array>, gone: AbortSignal, run: Spawn): Promise<string | null> {
  if (gone.aborted) return null;
  let child: ChildProcess;
  try {
    child = run(ffprobe, args);
  } catch {
    return null;
  }
  const stop = () => child.kill("SIGKILL");
  const timer = setTimeout(stop, PROBE_TIMEOUT_MS);
  gone.addEventListener("abort", stop, { once: true });
  const out: Buffer[] = [];
  let size = 0;
  child.stdout?.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > PROBE_OUT_MAX_BYTES) stop();
    else out.push(chunk);
  });
  const ended = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code));
  });
  const fed = await feed(child, bytes, gone);
  if (!fed) stop();
  const code = await ended;
  clearTimeout(timer);
  gone.removeEventListener("abort", stop);
  return fed && code === 0 && size <= PROBE_OUT_MAX_BYTES ? Buffer.concat(out).toString("utf8") : null;
}

/**
 * Answers `res` with the fragmented MP4 ffmpeg at `ffmpeg` makes of `source` by `plan`, fed from
 * byte `from` and cut `startS` seconds into that feed. The answer starts with ffmpeg's first bytes:
 * one that gives none is a 500, and one that fails partway is cut off, so the player errors rather
 * than ending quietly. ffmpeg is stopped the moment `gone` fires or the source breaks off.
 */
export function serveConverted(
  ffmpeg: string,
  source: VideoSource,
  plan: ConvertPlan,
  startS: number,
  res: ServerResponse,
  gone: AbortSignal,
  run: Spawn = spawnHidden,
  from = 0,
): Promise<void> {
  return new Promise((resolve) => {
    if (gone.aborted) return resolve();
    let child: ChildProcess;
    try {
      child = run(ffmpeg, convertArgs(plan, startS));
    } catch {
      res.writeHead(500, { "Cache-Control": "no-store" });
      res.end();
      return resolve();
    }
    const stop = () => child.kill("SIGKILL");
    gone.addEventListener("abort", stop, { once: true });
    let started = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (gone.aborted) return;
      if (!started) {
        started = true;
        res.writeHead(200, { "Content-Type": "video/mp4", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      }
      if (!res.write(chunk)) {
        child.stdout?.pause();
        res.once("drain", () => child.stdout?.resume());
      }
    });
    let finished = false;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      gone.removeEventListener("abort", stop);
      if (!gone.aborted) {
        if (!started) {
          res.writeHead(500, { "Cache-Control": "no-store" });
          res.end();
        } else if (code === 0) res.end();
        else res.destroy();
      }
      resolve();
    };
    let broke = false;
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(broke ? null : code));
    void feed(child, from > 0 ? source.read(from, source.size - 1, gone) : pipeOrder(source, gone), gone).then((fed) => {
      if (fed) return;
      broke = true;
      stop();
    });
  });
}
