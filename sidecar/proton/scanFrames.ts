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

// The picture the scan reads for a photo Drive keeps no preview of: its original, downloaded
// decrypted into a file of its own and drawn by the app's ffmpeg, the file deleted as soon as the
// frame is out. An answer that is about the photo is final; one about the connection waits.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

import sharp from "sharp";

import {
  NO_PREVIEW_NO_FRAME,
  NO_PREVIEW_NO_TOOL,
  NO_PREVIEW_TOO_LARGE,
  NO_PREVIEW_UNDECODABLE,
  failureOf,
  missFor,
  type ScanMiss,
} from "./scanMisses.ts";

/** The largest original downloaded for a frame. */
export const FRAME_ORIGINAL_MAX_BYTES = 500 * 1024 * 1024;
/** How long ffmpeg may take over one frame before it is stopped. */
export const FRAME_TOOL_TIMEOUT_MS = 60_000;
/** The frame's longer side at most, as large as a large preview's and enough for small faces. */
const FRAME_EDGE = 2048;
/** How far into a video the frame is taken, since an opening frame is often black. */
const FRAME_AT_S = 1;
/** The most a frame's JPEG may weigh as ffmpeg writes it. */
const FRAME_OUT_MAX_BYTES = 32 * 1024 * 1024;
/** How long ffmpeg may take over a still at its own size. */
const STILL_TIMEOUT_MS = 120_000;
/** The most a still's JPEG at its own size may weigh, room for a 200 megapixel photo. */
const STILL_OUT_MAX_BYTES = 256 * 1024 * 1024;
/** The most ffprobe's description of a still may weigh. */
const PROBE_OUT_MAX_BYTES = 1024 * 1024;

/** Runs a tool, answering what it wrote when it ended well in time, else null. */
export type ToolRun = (
  command: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  maxBytes?: number,
) => Promise<Buffer | null>;

/**
 * Runs `command` with no window, answering its output when it exits with 0 within `timeoutMs`,
 * else null. It is killed when it runs over, writes more than `maxBytes`, or `signal` fires.
 */
export const runTool: ToolRun = (command, args, timeoutMs, signal, maxBytes = FRAME_OUT_MAX_BYTES) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      return resolve(null);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let killed = false;
    const kill = () => {
      killed = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(kill, timeoutMs);
    signal?.addEventListener("abort", kill, { once: true });
    const done = (out: Buffer | null) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      resolve(out);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) kill();
      else chunks.push(chunk);
    });
    child.on("error", () => done(null));
    child.on("close", (code) => done(!killed && code === 0 ? Buffer.concat(chunks) : null));
  });

/** ffmpeg's arguments for one upright JPEG frame of `src`, `at` seconds in, written to its output. */
export function frameArgs(src: string, at: number, edge = FRAME_EDGE): string[] {
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    ...(at > 0 ? ["-ss", at.toFixed(3)] : []),
    "-i",
    src,
    "-frames:v",
    "1",
    "-an",
    "-vf",
    `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuvj420p`,
    "-c:v",
    "mjpeg",
    "-q:v",
    "3",
    "-f",
    "mjpeg",
    "pipe:1",
  ];
}

/**
 * Which picture of a still ffmpeg draws: a HEIC tile grid put together (its stream group's index),
 * one stream of the file, or, with null, the picture ffmpeg picks itself.
 */
export type StillPicture = { grid: number } | { stream: number } | null;

/** ffprobe's arguments for the stream groups and streams of `src` with their default mark, as JSON. */
export function stillProbeArgs(src: string): string[] {
  return [
    "-v",
    "error",
    "-show_entries",
    "stream_group=index,type:stream_group_disposition=default:stream=index,codec_type:stream_disposition=default",
    "-of",
    "json",
    src,
  ];
}

type ProbedEntry = { index?: unknown; type?: unknown; codec_type?: unknown; disposition?: { default?: unknown } };

const marked = (entry: ProbedEntry) => entry.disposition?.default === 1 && Number.isInteger(entry.index);

/**
 * The primary picture of a HEIF as ffprobe describes it: the tile grid marked default, else the image
 * stream marked default; null when the answer names neither. A file's first grid can be an auxiliary
 * one (a gain map, a depth map), so the mark decides, not the order.
 */
export function primaryPicture(probed: string): StillPicture {
  let parsed: { stream_groups?: ProbedEntry[]; streams?: ProbedEntry[] };
  try {
    parsed = JSON.parse(probed);
  } catch {
    return null;
  }
  const grid = (parsed.stream_groups ?? []).find((g) => g.type === "Tile Grid" && marked(g));
  if (grid) return { grid: grid.index as number };
  const stream = (parsed.streams ?? []).find((s) => s.codec_type === "video" && marked(s));
  return stream ? { stream: stream.index as number } : null;
}

/**
 * ffmpeg's arguments for `picture` of the still at `src` as one upright JPEG, written to its output,
 * at most `edge` on its longer side when given. ffmpeg takes no plain filter on a tile grid, so there
 * the scale goes into the graph that names it.
 */
export function stillArgs(src: string, picture: StillPicture, edge?: number): string[] {
  const scale =
    edge === undefined
      ? ""
      : `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,`;
  const drawn =
    picture === null
      ? ["-vf", `${scale}format=yuvj420p`]
      : "grid" in picture
        ? ["-filter_complex", `[0:g:${picture.grid}]${scale}format=yuvj420p[still]`, "-map", "[still]"]
        : ["-map", `0:${picture.stream}`, "-vf", `${scale}format=yuvj420p`];
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-i",
    src,
    ...drawn,
    "-frames:v",
    "1",
    "-an",
    "-c:v",
    "mjpeg",
    "-q:v",
    edge === undefined ? "2" : "3",
    "-f",
    "mjpeg",
    "pipe:1",
  ];
}

/** ffprobe beside the ffmpeg at `ffmpeg`, by the same naming. */
export function probeBeside(ffmpeg: string): string {
  return join(dirname(ffmpeg), basename(ffmpeg).replace(/ffmpeg(?=(\.exe)?$)/i, "ffprobe"));
}

/** A frame drawn from ffmpeg's own test pattern: what an ffmpeg that can write JPEG answers. */
const PROBE_ARGS = [
  "-hide_banner",
  "-loglevel",
  "error",
  "-nostdin",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=64x64:rate=1",
  "-frames:v",
  "1",
  "-c:v",
  "mjpeg",
  "-f",
  "mjpeg",
  "pipe:1",
];

const isJpeg = (bytes: Buffer) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;

/** The app's ffmpeg, as far as the scan's frames need it. */
export class FrameTool {
  private probed: Promise<boolean> | null = null;

  constructor(
    private readonly path: string | null,
    private readonly run: ToolRun = runTool,
    private readonly probePath: string | null = path && probeBeside(path),
  ) {}

  /** The ffmpeg the host named in `PFP_FFMPEG`, when it is there. */
  static fromEnv(): FrameTool {
    const named = process.env.PFP_FFMPEG;
    return new FrameTool(named && isAbsolute(named) && existsSync(named) ? named : null);
  }

  /** Whether the tool is here and writes a JPEG; tried once. */
  ready(): Promise<boolean> {
    if (!this.path) return Promise.resolve(false);
    this.probed ??= this.run(this.path, PROBE_ARGS, FRAME_TOOL_TIMEOUT_MS).then(
      (out) => !!out && isJpeg(out),
      () => false,
    );
    return this.probed;
  }

  /** One frame of the file at `src` as a JPEG, a moment into a video; null when none could be drawn. */
  async frame(src: string, video: boolean, signal?: AbortSignal): Promise<Buffer | null> {
    if (!this.path) return null;
    // A video shorter than the moment gives nothing there; its first frame is taken instead.
    const tries = video
      ? [frameArgs(src, FRAME_AT_S), frameArgs(src, 0)]
      : (await this.stillPictures(src, signal)).map((picture) => stillArgs(src, picture, FRAME_EDGE));
    for (const args of tries) {
      const out = await this.run(this.path, args, FRAME_TOOL_TIMEOUT_MS, signal);
      if (out && isJpeg(out)) return out;
      if (signal?.aborted) return null;
    }
    return null;
  }

  /**
   * The still at `src` as one upright JPEG at its own size (a HEIC's tiles put together), or null
   * when ffmpeg cannot draw it.
   */
  async still(src: string, signal?: AbortSignal): Promise<Buffer | null> {
    if (!this.path) return null;
    for (const picture of await this.stillPictures(src, signal)) {
      const out = await this.run(this.path, stillArgs(src, picture), STILL_TIMEOUT_MS, signal, STILL_OUT_MAX_BYTES);
      if (out && isJpeg(out)) return out;
      if (signal?.aborted) return null;
    }
    return null;
  }

  /**
   * The pictures of a still to try in turn: the primary one ffprobe names, else a HEIC's first tile
   * grid and then the picture ffmpeg picks itself.
   */
  private async stillPictures(src: string, signal?: AbortSignal): Promise<StillPicture[]> {
    const probed = this.probePath
      ? await this.run(this.probePath, stillProbeArgs(src), FRAME_TOOL_TIMEOUT_MS, signal, PROBE_OUT_MAX_BYTES)
      : null;
    const primary = probed ? primaryPicture(probed.toString("utf8")) : null;
    return primary ? [primary] : [{ grid: 0 }, null];
  }
}

/** Writes the photo's decrypted original to `path`; "tooLarge" past `cap`. Throws what the download threw. */
export type OriginalDownload = (path: string, cap: number, signal?: AbortSignal) => Promise<"ok" | "tooLarge">;

export type FrameSource = {
  tool: FrameTool;
  /** The folder the originals are written into while their frame is drawn. */
  dir: string;
  download: OriginalDownload;
  /** A still up to this size is read whole and handed over as it is when the decoder reads it. */
  readWholeMax: number;
  decodable(bytes: Buffer): Promise<boolean>;
};

const swept = new Set<string>();

/** Deletes a file or folder, trying again while Windows still holds it; never throws. */
export function removeQuietly(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* the staging folder is emptied again at the next start */
  }
}

/** The folder ready for a file, emptied of what an earlier run may have left the first time; false when it cannot be made. */
function prepare(dir: string): boolean {
  if (!swept.has(dir)) {
    swept.add(dir);
    removeQuietly(dir);
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return true;
  } catch {
    return false;
  }
}

/** The cause of a failed download of the original: one that would not decrypt is final. */
function downloadMiss(e: unknown): ScanMiss {
  const miss = failureOf(e);
  return miss.cause === "crypto" ? missFor(NO_PREVIEW_UNDECODABLE) : miss;
}

type Size = { width: number; height: number };

/** The size of the picture in a file, when the decoder knows it for an image; null for anything else. */
async function imageSize(path: string): Promise<Size | null> {
  try {
    const meta = await sharp(path, { failOn: "none" }).metadata();
    return meta.width && meta.height ? { width: meta.width, height: meta.height } : null;
  } catch {
    return null;
  }
}

/** Whether a frame has the original's shape and size, so it is the whole picture and not one tile of it. */
async function wholePicture(o: Size, frame: Buffer): Promise<boolean> {
  try {
    const f = await sharp(frame).metadata();
    if (!f.width || !f.height) return false;
    const long = Math.min(FRAME_EDGE, Math.max(o.width, o.height));
    if (Math.abs(Math.max(f.width, f.height) - long) > 4) return false;
    const shape = (w: number, h: number) => Math.max(w, h) / Math.min(w, h);
    return Math.abs(shape(o.width, o.height) - shape(f.width, f.height)) <= 0.02 * shape(o.width, o.height);
  } catch {
    return false;
  }
}

/**
 * The picture of a photo with no preview, from its original: a still the decoder reads as it is,
 * else a frame ffmpeg draws, a moment into a video. A file that is no image the decoder knows is
 * drawn as a video, whatever its type said. The original's file is deleted before this answers,
 * whatever the answer.
 */
export async function pictureFromOriginal(
  video: boolean,
  source: FrameSource,
  signal?: AbortSignal,
): Promise<Buffer | ScanMiss> {
  const ready = await source.tool.ready();
  // Nothing to draw the video with: nothing is downloaded, and the photo waits for an ffmpeg that can.
  if (video && !ready) return missFor(NO_PREVIEW_NO_TOOL);
  if (signal?.aborted) return missFor("offline");
  if (!prepare(source.dir)) return missFor("other:frameFile");
  const file = join(source.dir, `${randomUUID()}.bin`);
  try {
    let got: "ok" | "tooLarge";
    try {
      got = await source.download(file, FRAME_ORIGINAL_MAX_BYTES, signal);
    } catch (e) {
      return downloadMiss(e);
    }
    if (got === "tooLarge") return missFor(NO_PREVIEW_TOO_LARGE);
    if (!video) {
      const length = statSync(file).size;
      if (length === 0) return missFor("empty");
      if (length <= source.readWholeMax) {
        const bytes = readFileSync(file);
        if (await source.decodable(bytes)) return bytes;
      }
      if (!ready) return missFor(NO_PREVIEW_NO_TOOL);
      const size = await imageSize(file);
      if (size) {
        const frame = await source.tool.frame(file, false, signal);
        if (signal?.aborted) return missFor("offline");
        return frame && (await wholePicture(size, frame)) ? frame : missFor(NO_PREVIEW_NO_FRAME);
      }
    }
    const frame = await source.tool.frame(file, true, signal);
    if (signal?.aborted) return missFor("offline");
    return frame ?? missFor(NO_PREVIEW_NO_FRAME);
  } catch {
    // The file on this computer failed, not the photo: it waits for another try.
    return missFor("other:frameFile");
  } finally {
    removeQuietly(file);
  }
}
