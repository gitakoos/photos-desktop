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

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  FRAME_ORIGINAL_MAX_BYTES,
  FrameTool,
  frameArgs,
  pictureFromOriginal,
  removeQuietly,
  runTool,
  type FrameSource,
  type OriginalDownload,
  type ToolRun,
} from "./scanFrames.ts";
import type { ScanMiss } from "./scanMisses.ts";

const jpeg = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 90, g: 120, b: 150 } } }).jpeg().toBuffer();
const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 90, g: 120, b: 150 } } }).png().toBuffer();

/** A stand-in for ffmpeg: the probe answers `probe`, and a frame `at` a given second answers `frames[at]`. */
function fakeFfmpeg(probe: Buffer | null, frames: Record<string, Buffer | null>) {
  const calls: string[][] = [];
  const run: ToolRun = async (_command, args) => {
    calls.push(args);
    if (args.includes("lavfi")) return probe;
    const seek = args.indexOf("-ss");
    return frames[seek < 0 ? "0" : args[seek + 1]] ?? null;
  };
  return { run, calls };
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pfp-frames-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The way to the original: writes `bytes` where it is asked to, or answers or throws as told. */
function downloadOf(answer: Buffer | "tooLarge" | Error): { download: OriginalDownload; asked: number[] } {
  const asked: number[] = [];
  const download: OriginalDownload = async (path, cap) => {
    asked.push(cap);
    if (answer instanceof Error) throw answer;
    if (answer === "tooLarge") return "tooLarge";
    writeFileSync(path, answer);
    return "ok";
  };
  return { download, asked };
}

function source(tool: FrameTool, download: OriginalDownload, decodable = false): FrameSource {
  return { tool, dir: join(dir, "frames"), download, readWholeMax: 1024 * 1024, decodable: async () => decodable };
}

const leftOver = () => readdirSync(join(dir, "frames"));
const causeOf = (got: Buffer | ScanMiss) => (Buffer.isBuffer(got) ? "picture" : got.cause);

describe("a tool run for a frame", () => {
  it("answers what the tool wrote when it ends well", async () => {
    const out = await runTool(process.execPath, ["-e", "process.stdout.write('frame')"], 10_000);
    expect(out?.toString()).toBe("frame");
  });

  it("answers nothing when the tool fails", async () => {
    expect(await runTool(process.execPath, ["-e", "process.exit(1)"], 10_000)).toBeNull();
  });

  it("stops a tool that runs over its time", async () => {
    const started = Date.now();
    expect(await runTool(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], 300)).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("stops a tool when the scan stops", async () => {
    const stop = new AbortController();
    const run = runTool(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], 60_000, stop.signal);
    stop.abort();
    expect(await run).toBeNull();
  });

  it("answers nothing for a tool that is not there", async () => {
    expect(await runTool(join(dir, "missing-tool"), [], 10_000)).toBeNull();
  });
});

describe("ffmpeg's arguments for a frame", () => {
  it("take one JPEG frame a moment in, written to the output", () => {
    const args = frameArgs("in.mp4", 1);
    expect(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 4)).toEqual(["-ss", "1.000", "-i", "in.mp4"]);
    expect(args.slice(-7)).toEqual(["-c:v", "mjpeg", "-q:v", "3", "-f", "mjpeg", "pipe:1"]);
  });

  it("take the first frame when asked for the start", () => {
    expect(frameArgs("in.mp4", 0)).not.toContain("-ss");
  });
});

describe("the app's ffmpeg", () => {
  it("is ready when it writes a JPEG of its test pattern, and is tried once", async () => {
    const ffmpeg = fakeFfmpeg(await jpeg(64, 64), {});
    const tool = new FrameTool("ffmpeg", ffmpeg.run);
    expect(await tool.ready()).toBe(true);
    expect(await tool.ready()).toBe(true);
    expect(ffmpeg.calls).toHaveLength(1);
  });

  it("is not ready when it cannot write a JPEG", async () => {
    expect(await new FrameTool("ffmpeg", fakeFfmpeg(null, {}).run).ready()).toBe(false);
  });

  it("is not ready when the host named none", async () => {
    expect(await new FrameTool(null).ready()).toBe(false);
  });
});

describe("the picture of a photo with no preview", () => {
  it("is a frame of the video, its downloaded original deleted after", async () => {
    const frame = await jpeg(320, 180);
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), { "1.000": frame }).run);
    const got = await pictureFromOriginal(true, source(tool, downloadOf(Buffer.from("video")).download));
    expect(got).toEqual(frame);
    expect(leftOver()).toEqual([]);
  });

  it("asks for the video no larger than the limit", async () => {
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), { "1.000": await jpeg(32, 32) }).run);
    const way = downloadOf(Buffer.from("video"));
    await pictureFromOriginal(true, source(tool, way.download));
    expect(way.asked).toEqual([FRAME_ORIGINAL_MAX_BYTES]);
  });

  it("is the first frame of a video shorter than the moment it is taken at", async () => {
    const frame = await jpeg(320, 180);
    const ffmpeg = fakeFfmpeg(await jpeg(64, 64), { "1.000": Buffer.alloc(0), "0": frame });
    const got = await pictureFromOriginal(true, source(new FrameTool("ffmpeg", ffmpeg.run), downloadOf(Buffer.from("v")).download));
    expect(got).toEqual(frame);
  });

  it("is skipped as having no frame when ffmpeg draws none, the original deleted", async () => {
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), {}).run);
    const got = await pictureFromOriginal(true, source(tool, downloadOf(Buffer.from("video")).download));
    expect(causeOf(got)).toBe("noPreview:noFrame");
    expect(leftOver()).toEqual([]);
  });

  it("is skipped as too large past the limit, with nothing left on disk", async () => {
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), {}).run);
    const got = await pictureFromOriginal(true, source(tool, downloadOf("tooLarge").download));
    expect(causeOf(got)).toBe("noPreview:tooLarge");
    expect(leftOver()).toEqual([]);
  });

  it("is not downloaded for a video with no working ffmpeg here", async () => {
    const way = downloadOf(Buffer.from("video"));
    const got = await pictureFromOriginal(true, source(new FrameTool("ffmpeg", fakeFfmpeg(null, {}).run), way.download));
    expect(causeOf(got)).toBe("noPreview:noTool");
    expect(way.asked).toEqual([]);
  });

  it("waits for the connection when the download fails on the way", async () => {
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), {}).run);
    const dropped = Object.assign(new Error("reset"), { code: "ECONNRESET" });
    const got = await pictureFromOriginal(true, source(tool, downloadOf(dropped).download));
    expect(got).toEqual({ kind: "transient", cause: "network" });
    expect(leftOver()).toEqual([]);
  });

  it("is skipped when the original will not decrypt, or Drive no longer has it", async () => {
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), {}).run);
    const broken = Object.assign(new Error("bad"), { name: "DecryptionError" });
    const gone = Object.assign(new Error("gone"), { status: 404 });
    expect(await pictureFromOriginal(true, source(tool, downloadOf(broken).download))).toEqual({
      kind: "permanent",
      cause: "noPreview:undecodable",
    });
    expect(await pictureFromOriginal(true, source(tool, downloadOf(gone).download))).toEqual({
      kind: "permanent",
      cause: "notFound",
    });
  });

  it("is nothing filed against the photo when the scan stops", async () => {
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), {}).run);
    const stop = new AbortController();
    stop.abort();
    const way = downloadOf(Buffer.from("video"));
    const got = await pictureFromOriginal(true, source(tool, way.download), stop.signal);
    expect(got).toEqual({ kind: "transient", cause: "offline" });
    expect(way.asked).toEqual([]);
  });

  it("is a still's own bytes when the decoder reads them, with no ffmpeg needed", async () => {
    const still = await png(40, 30);
    const got = await pictureFromOriginal(false, source(new FrameTool(null), downloadOf(still).download, true));
    expect(got).toEqual(still);
  });

  it("is a frame of a still the decoder cannot read, when it is the whole picture", async () => {
    const frame = await jpeg(400, 300);
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), { "0": frame }).run);
    const got = await pictureFromOriginal(false, source(tool, downloadOf(await png(400, 300)).download));
    expect(got).toEqual(frame);
  });

  it("is skipped as having no frame when ffmpeg draws only a part of a still", async () => {
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), { "0": await jpeg(256, 256) }).run);
    const got = await pictureFromOriginal(false, source(tool, downloadOf(await png(400, 300)).download));
    expect(causeOf(got)).toBe("noPreview:noFrame");
  });

  it("is a frame a moment in of a file that is no image, whatever its type said", async () => {
    const frame = await jpeg(320, 180);
    const tool = new FrameTool("ffmpeg", fakeFfmpeg(await jpeg(64, 64), { "1.000": frame }).run);
    const got = await pictureFromOriginal(false, source(tool, downloadOf(Buffer.from("a video in disguise")).download));
    expect(got).toEqual(frame);
    expect(leftOver()).toEqual([]);
  });

  it("is skipped for want of ffmpeg for a still the decoder cannot read and no ffmpeg can draw", async () => {
    const got = await pictureFromOriginal(false, source(new FrameTool(null), downloadOf(await png(40, 30)).download));
    expect(causeOf(got)).toBe("noPreview:noTool");
    expect(leftOver()).toEqual([]);
  });
});

describe("deleting a downloaded original", () => {
  it("never throws, even for a path that cannot be deleted", () => {
    expect(() => removeQuietly(join(dir, "bad name"))).not.toThrow();
  });

  it("deletes the file", () => {
    const file = join(dir, "original.bin");
    writeFileSync(file, "x");
    removeQuietly(file);
    expect(readdirSync(dir)).toEqual([]);
  });
});
