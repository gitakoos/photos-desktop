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

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ffmpegStillExtension, heifJpeg, isHeif } from "./heif.ts";
import { FrameTool, primaryPicture, probeBeside, stillArgs, type ToolRun } from "./scanFrames.ts";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pfp-heif-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("which photos are HEIC or HEIF stills", () => {
  it("knows them by media type", () => {
    expect(isHeif("image/heic")).toBe(true);
    expect(isHeif("image/HEIF; charset=binary")).toBe(true);
    expect(isHeif("image/heic-sequence")).toBe(true);
  });

  it("knows them by name when the media type says nothing", () => {
    expect(isHeif(null, "IMG_1.HEIC")).toBe(true);
    expect(isHeif("", "photo.heif")).toBe(true);
    expect(isHeif(undefined, "photo.hif")).toBe(true);
  });

  it("leaves out every other image", () => {
    expect(isHeif("image/jpeg", "IMG_1.jpg")).toBe(false);
    expect(isHeif("image/x-adobe-dng", "raw.dng")).toBe(false);
    expect(isHeif("image/avif", "photo.avif")).toBe(false);
    expect(isHeif(null, "heic")).toBe(false);
  });
});

describe("the primary picture of a HEIF", () => {
  it("is the tile grid marked default, even when an auxiliary grid comes first", () => {
    const probed = JSON.stringify({
      stream_groups: [
        { index: 0, type: "Tile Grid", disposition: { default: 0 } },
        { index: 1, type: "Tile Grid", disposition: { default: 1 } },
      ],
      streams: [{ index: 0, codec_type: "video", disposition: { default: 0 } }],
    });

    expect(primaryPicture(probed)).toEqual({ grid: 1 });
  });

  it("is the image stream marked default when the file has no tile grid", () => {
    const probed = JSON.stringify({
      streams: [
        { index: 0, codec_type: "video", disposition: { default: 0 } },
        { index: 1, codec_type: "video", disposition: { default: 1 } },
      ],
    });

    expect(primaryPicture(probed)).toEqual({ stream: 1 });
  });

  it("is the image stream marked default when no grid is marked", () => {
    const probed = JSON.stringify({
      stream_groups: [{ index: 0, type: "Tile Grid", disposition: { default: 0 } }],
      streams: [{ index: 3, codec_type: "video", disposition: { default: 1 } }],
    });

    expect(primaryPicture(probed)).toEqual({ stream: 3 });
  });

  it("is unknown when nothing is marked default", () => {
    const probed = JSON.stringify({
      stream_groups: [{ index: 0, type: "Tile Grid", disposition: { default: 0 } }],
      streams: [{ index: 0, codec_type: "video", disposition: { default: 0 } }],
    });

    expect(primaryPicture(probed)).toBeNull();
  });

  it("is unknown when ffprobe answers something that is not JSON", () => {
    expect(primaryPicture("not json")).toBeNull();
  });
});

describe("ffmpeg's arguments for a still", () => {
  it("puts a HEIC's tile grid together through the graph that names it, with no plain filter", () => {
    const args = stillArgs("in.heic", { grid: 2 });

    expect(args).toContain("[0:g:2]format=yuvj420p[still]");
    expect(args).toContain("[still]");
    expect(args).not.toContain("-vf");
  });

  it("draws one named stream through a plain filter", () => {
    const args = stillArgs("in.heic", { stream: 1 });

    expect(args.slice(args.indexOf("-map"), args.indexOf("-map") + 4)).toEqual(["-map", "0:1", "-vf", "format=yuvj420p"]);
    expect(args).not.toContain("-filter_complex");
  });

  it("leaves the picture to ffmpeg when none is named", () => {
    const args = stillArgs("in.heic", null);

    expect(args).toContain("-vf");
    expect(args).not.toContain("-map");
    expect(args).not.toContain("-filter_complex");
  });

  it("scales inside the grid's graph when a longest side is given", () => {
    const args = stillArgs("in.heic", { grid: 0 }, 2048);

    expect(args).toContain(
      "[0:g:0]scale=w='min(2048,iw)':h='min(2048,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuvj420p[still]",
    );
  });
});

describe("the ffprobe the app carries beside its ffmpeg", () => {
  it("is named like it in the same folder", () => {
    expect(probeBeside(join("tools", "ffmpeg.exe"))).toBe(join("tools", "ffprobe.exe"));
    expect(probeBeside(join("tools", "ffmpeg"))).toBe(join("tools", "ffprobe"));
  });
});

describe("a HEIC turned into a JPEG", () => {
  const PRIMARY_GRID_1 = Buffer.from(
    JSON.stringify({ stream_groups: [{ index: 1, type: "Tile Grid", disposition: { default: 1 } }] }),
  );

  it("is the primary tile grid ffprobe names", async () => {
    const calls: string[][] = [];
    const run: ToolRun = async (command, args) => {
      if (command === "ffprobe") return PRIMARY_GRID_1;
      calls.push(args);
      return JPEG;
    };

    const out = await heifJpeg(Buffer.from("heic"), new FrameTool("ffmpeg", run), dir);

    expect(out.equals(JPEG)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("[0:g:1]format=yuvj420p[still]");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("is nothing when ffmpeg cannot draw the primary picture, never another one", async () => {
    const run: ToolRun = async (command, args) =>
      command === "ffprobe" ? PRIMARY_GRID_1 : args.includes("[0:g:1]format=yuvj420p[still]") ? null : JPEG;

    await expect(heifJpeg(Buffer.from("heic"), new FrameTool("ffmpeg", run), dir)).rejects.toThrow("UNSUPPORTED");
  });

  it("is the first tile grid when ffprobe says nothing", async () => {
    const calls: string[][] = [];
    const run: ToolRun = async (command, args) => {
      if (command === "ffprobe") return null;
      calls.push(args);
      return JPEG;
    };

    await heifJpeg(Buffer.from("heic"), new FrameTool("ffmpeg", run), dir);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("[0:g:0]format=yuvj420p[still]");
  });

  it("is the picture ffmpeg picks when ffprobe says nothing and the file has no tile grid", async () => {
    const run: ToolRun = async (command, args) => (command === "ffprobe" || args.includes("-filter_complex") ? null : JPEG);

    const out = await heifJpeg(Buffer.from("heic"), new FrameTool("ffmpeg", run), dir);

    expect(out.equals(JPEG)).toBe(true);
  });

  it("reads a file in place without copying it", async () => {
    const inputs: string[] = [];
    const run: ToolRun = async (command, args) => {
      if (command === "ffprobe") return null;
      inputs.push(args[args.indexOf("-i") + 1]);
      return JPEG;
    };

    await heifJpeg("/photos/IMG_1.heic", new FrameTool("ffmpeg", run), dir);

    expect(inputs).toEqual(["/photos/IMG_1.heic"]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("throws UNSUPPORTED when ffmpeg draws nothing, and leaves no copy behind", async () => {
    const run: ToolRun = async () => null;

    await expect(heifJpeg(Buffer.from("heic"), new FrameTool("ffmpeg", run), dir)).rejects.toThrow("UNSUPPORTED");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("throws UNSUPPORTED when ffmpeg answers something that is not a JPEG", async () => {
    const run: ToolRun = async () => Buffer.from("not a jpeg");

    await expect(heifJpeg(Buffer.from("heic"), new FrameTool("ffmpeg", run), dir)).rejects.toThrow("UNSUPPORTED");
  });

  it("throws UNSUPPORTED when the app has no ffmpeg", async () => {
    await expect(heifJpeg(Buffer.from("heic"), new FrameTool(null), dir)).rejects.toThrow("UNSUPPORTED");
  });

  it("stages bytes under the extension given, so ffmpeg reads a JPEG XL as one", async () => {
    const inputs: string[] = [];
    const run: ToolRun = async (command, args) => {
      if (command === "ffprobe") return null;
      inputs.push(args[args.indexOf("-i") + 1]);
      return JPEG;
    };

    await heifJpeg(Buffer.from("jxl"), new FrameTool("ffmpeg", run), dir, "jxl");

    expect(inputs.every((i) => i.endsWith(".jxl"))).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("which stills the app's ffmpeg draws", () => {
  it("names a HEIC or HEIF by its own extension, else as a HEIC", () => {
    expect(ffmpegStillExtension("image/heif", "IMG_1.HIF")).toBe("hif");
    expect(ffmpegStillExtension("image/heic", "photo")).toBe("heic");
  });

  it("names a JPEG XL and a BMP by name or by type", () => {
    expect(ffmpegStillExtension(null, "scan.JXL")).toBe("jxl");
    expect(ffmpegStillExtension("image/jxl", "scan")).toBe("jxl");
    expect(ffmpegStillExtension("image/bmp", "paint")).toBe("bmp");
    expect(ffmpegStillExtension("image/x-ms-bmp", "paint")).toBe("bmp");
  });

  it("names nothing for a photo sharp reads or a RAW", () => {
    expect(ffmpegStillExtension("image/jpeg", "a.jpg")).toBeNull();
    expect(ffmpegStillExtension("image/x-canon-cr3", "a.cr3")).toBeNull();
  });
});
