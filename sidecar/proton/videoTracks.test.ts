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

import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractSubtitle, PENDING, ProbeJobs, subtitleArgs, TextJobs, type ProbeRead } from "./videoTracks.ts";
import { spawnHidden, type Spawn } from "./videoConvert.ts";
import { videoFromBytes } from "./videoStream.ts";

const tool =
  (script: string): Spawn =>
  () =>
    spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "ignore"] });

const ECHO = "process.stdin.pipe(process.stdout)";
const never = new AbortController().signal;

const BUILT_FFMPEG = fileURLToPath(new URL("../../app/src-tauri/binaries/ffmpeg-windows/ffmpeg.exe", import.meta.url));
const hasBuiltFfmpeg = process.platform === "win32" && existsSync(BUILT_FFMPEG);

const SRT = "1\r\n00:00:01,000 --> 00:00:04,000\r\nHello <i>there</i>\r\n\r\n2\r\n00:00:05,500 --> 00:00:08,000\r\nSecond line\r\ntwo rows\r\n";
const ASS = [
  "[Script Info]",
  "ScriptType: v4.00+",
  "",
  "[V4+ Styles]",
  "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
  "Style: Default,Arial,28,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1",
  "",
  "[Events]",
  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  "Dialogue: 0,0:00:02.00,0:00:06.00,Default,,0,0,0,,{\\b1}Szia{\\b0}\\Nvilág",
  "",
].join("\n");

async function extracted(file: string): Promise<{ ok: boolean; text: string }> {
  let text = "";
  const ok = await extractSubtitle(BUILT_FFMPEG, videoFromBytes(Buffer.from(file), "text/plain"), 0, (t) => ((text += t), true), never, spawnHidden);
  return { ok, text };
}

describe("ffmpeg's arguments for a subtitle track", () => {
  it("read the input pipe and write the chosen subtitle stream as WebVTT, a cue at a time", () => {
    expect(subtitleArgs(2).join(" ")).toBe("-hide_banner -loglevel error -nostdin -i pipe:0 -map 0:s:2 -c:s webvtt -flush_packets 1 -f webvtt pipe:1");
  });
});

describe("a subtitle read out of a video", () => {
  it("hands on what ffmpeg writes for the whole video fed to it", async () => {
    let text = "";
    const ok = await extractSubtitle("tool", videoFromBytes(Buffer.from("WEBVTT\n\nvilág"), "video/x-matroska"), 0, (t) => ((text += t), true), never, tool(ECHO));
    expect(ok).toBe(true);
    expect(text).toBe("WEBVTT\n\nvilág");
  });

  it("stops ffmpeg once the text is more than is kept, keeping what came", async () => {
    let calls = 0;
    const ok = await extractSubtitle("tool", videoFromBytes(Buffer.alloc(4 * 1024 * 1024, 65), "video/mp4"), 0, () => ++calls < 2, never, tool(ECHO));
    expect(ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("fails when ffmpeg fails", async () => {
    const ok = await extractSubtitle("tool", videoFromBytes(Buffer.from("x"), "video/mp4"), 0, () => true, never, tool("process.stdin.resume(); process.stdin.on('end', () => process.exit(1))"));
    expect(ok).toBe(false);
  });

  it.skipIf(!hasBuiltFfmpeg)("turns SubRip into WebVTT with the app's ffmpeg", async () => {
    const { ok, text } = await extracted(SRT);
    expect(ok).toBe(true);
    expect(text).toBe("WEBVTT\n\n00:01.000 --> 00:04.000\nHello <i>there</i>\n\n00:05.500 --> 00:08.000\nSecond line\ntwo rows\n");
  });

  it.skipIf(!hasBuiltFfmpeg)("turns ASS into WebVTT with the app's ffmpeg", async () => {
    const { ok, text } = await extracted(ASS);
    expect(ok).toBe(true);
    expect(text).toBe("WEBVTT\n\n00:02.000 --> 00:06.000\n<b>Szia</b>\nvilág\n");
  });
});

describe("text made in the background and read by polling", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("gives what was written past the place asked for, and where it ends", async () => {
    const jobs = new TextJobs();
    const id = jobs.start(async (write) => write("WEBVTT\n\n") && write("cue"));
    await settle();

    expect(jobs.read(id, 0)).toEqual({ text: "WEBVTT\n\ncue", next: 11, done: true, failed: false });
    expect(jobs.read(id, 8)).toEqual({ text: "cue", next: 11, done: true, failed: false });
    jobs.clear();
  });

  it("says a job that did not get to the end failed", async () => {
    const jobs = new TextJobs();
    const id = jobs.start(async () => false);
    await settle();

    expect(jobs.read(id, 0)).toMatchObject({ done: true, failed: true });
    jobs.clear();
  });

  it("stops a job and forgets it", async () => {
    const jobs = new TextJobs();
    let stopped = false;
    const id = jobs.start((_, gone) => new Promise((resolve) => gone.addEventListener("abort", () => ((stopped = true), resolve(false)))));

    jobs.stop(id);

    expect(stopped).toBe(true);
    expect(jobs.read(id, 0)).toBeNull();
  });

  it("keeps no more text than its limit", async () => {
    const jobs = new TextJobs(Date.now, 60_000, 5);
    let second = true;
    const id = jobs.start(async (write) => {
      write("abc");
      second = write("def");
      return true;
    });
    await settle();

    expect(second).toBe(false);
    expect(jobs.read(id, 0)?.text).toBe("abc");
    jobs.clear();
  });

  it("stops the oldest job when a fifth starts", () => {
    const jobs = new TextJobs();
    const ids = [1, 2, 3, 4, 5].map(() => jobs.start(() => new Promise(() => {})));

    expect(jobs.read(ids[0], 0)).toBeNull();
    expect(jobs.read(ids[4], 0)).not.toBeNull();
    jobs.clear();
  });

  it("stops a job nobody read for the idle time", () => {
    let now = 1_000;
    const jobs = new TextJobs(() => now, 60_000);
    const id = jobs.start(() => new Promise(() => {}));

    now += 60_000;
    jobs.closeIdle();

    expect(jobs.read(id, 0)).toBeNull();
  });
});

describe("track probes run in the background", () => {
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const reading = (key: string, answer: string[] | null, counts: { probes: number; closed: number }) => async (): Promise<ProbeRead<string[] | null>> => ({
    key,
    probe: async () => {
      counts.probes++;
      return answer;
    },
    done: () => counts.closed++,
  });

  it("answers pending first and the streams on the next ask", async () => {
    const jobs = new ProbeJobs<string[] | null>(null);
    const counts = { probes: 0, closed: 0 };
    expect(jobs.ask("v1", reading("v1|10", ["hun"], counts))).toBe(PENDING);
    await settled();
    expect(jobs.ask("v1", reading("v1|10", ["hun"], counts))).toEqual(["hun"]);
    expect(counts).toEqual({ probes: 1, closed: 1 });
  });

  it("stays pending while its probe runs, without starting another", async () => {
    const jobs = new ProbeJobs<string[] | null>(null);
    let opens = 0;
    const slow = async (): Promise<ProbeRead<string[] | null>> => {
      opens++;
      return new Promise(() => {});
    };
    expect(jobs.ask("v2", slow)).toBe(PENDING);
    expect(jobs.ask("v2", slow)).toBe(PENDING);
    expect(opens).toBe(1);
  });

  it("probes the same video once and answers later asks from what it kept", async () => {
    const jobs = new ProbeJobs<string[] | null>(null);
    const counts = { probes: 0, closed: 0 };
    jobs.ask("v3", reading("v3|10", ["eng"], counts));
    await settled();
    jobs.ask("v3", reading("v3|10", ["eng"], counts));
    jobs.ask("v3", reading("v3|10", ["eng"], counts));
    await settled();
    expect(jobs.ask("v3", reading("v3|10", ["eng"], counts))).toEqual(["eng"]);
    expect(counts).toEqual({ probes: 1, closed: 2 });
  });

  it("probes again when the video changed", async () => {
    const jobs = new ProbeJobs<string[] | null>(null);
    const counts = { probes: 0, closed: 0 };
    jobs.ask("v4", reading("v4|10", ["hun"], counts));
    await settled();
    jobs.ask("v4", reading("v4|10", ["hun"], counts));
    jobs.ask("v4", reading("v4|20", ["eng"], counts));
    await settled();
    expect(jobs.ask("v4", reading("v4|20", ["eng"], counts))).toEqual(["eng"]);
    expect(counts.probes).toBe(2);
  });

  it("answers the failure when the video cannot be opened, and tries again next time", async () => {
    const jobs = new ProbeJobs<string[] | null>(null);
    jobs.ask("v5", async () => null);
    await settled();
    expect(jobs.ask("v5", async () => null)).toBeNull();
    expect(jobs.ask("v5", async () => null)).toBe(PENDING);
  });

  it("answers the failure when the probe throws, and closes what it opened", async () => {
    const jobs = new ProbeJobs<string[] | null>(null);
    let closed = 0;
    const broken = async (): Promise<ProbeRead<string[] | null>> => ({
      key: "v6|1",
      probe: async () => {
        throw new Error("ffprobe");
      },
      done: () => closed++,
    });
    jobs.ask("v6", broken);
    await settled();
    expect(jobs.ask("v6", broken)).toBeNull();
    expect(closed).toBe(1);
  });
});
