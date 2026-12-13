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

import { describe, it, expect, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { createServer, get, type Server } from "node:http";

import {
  askFromQuery,
  choosePlan,
  containerLengthS,
  convertArgs,
  feedStart,
  offsetFor,
  lastTimeFrom,
  packetBytes,
  pipeOrder,
  probedFrom,
  probeSource,
  rangedSource,
  seekLeadS,
  serveConverted,
  shiftChunkOffsets,
  type Spawn,
} from "./videoConvert.ts";
import { videoFromBytes, type VideoSource } from "./videoStream.ts";

function box(type: string, ...body: Buffer[]): Buffer {
  const content = Buffer.concat(body);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(content.length + 8, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, content]);
}

function stco(...offsets: number[]): Buffer {
  const body = Buffer.alloc(8 + offsets.length * 4);
  body.writeUInt32BE(offsets.length, 4);
  offsets.forEach((o, i) => body.writeUInt32BE(o, 8 + i * 4));
  return box("stco", body);
}

function co64(...offsets: number[]): Buffer {
  const body = Buffer.alloc(8 + offsets.length * 8);
  body.writeUInt32BE(offsets.length, 4);
  offsets.forEach((o, i) => body.writeBigUInt64BE(BigInt(o), 8 + i * 8));
  return box("co64", body);
}

const indexWith = (table: Buffer) => box("moov", box("trak", box("mdia", box("minf", box("stbl", table)))));

function offsetsIn(moov: Buffer, kind: "stco" | "co64"): number[] {
  const at = moov.indexOf(kind, 0, "latin1") + 4;
  const count = moov.readUInt32BE(at + 4);
  const step = kind === "co64" ? 8 : 4;
  return Array.from({ length: count }, (_, i) =>
    kind === "co64" ? Number(moov.readBigUInt64BE(at + 8 + i * step)) : moov.readUInt32BE(at + 8 + i * step),
  );
}

async function collect(pieces: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const out: Uint8Array[] = [];
  for await (const piece of pieces) out.push(piece);
  return Buffer.concat(out);
}

/** A stand-in for ffmpeg or ffprobe: a Node script run with the given source. */
const tool =
  (script: string): Spawn =>
  () =>
    spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "ignore"] });

const ECHO = "process.stdin.pipe(process.stdout)";

describe("what a converted video's address asks for", () => {
  it("starts at the beginning, copying what the webview plays, when nothing is said", () => {
    expect(askFromQuery(new URLSearchParams(""))).toEqual({ startS: 0, hevcPlays: false, encode: false, audio: 0, burn: null });
  });

  it("reads the start, HEVC playback and a forced encode", () => {
    expect(askFromQuery(new URLSearchParams("ss=12.5&hevc=1&enc=1"))).toEqual({ startS: 12.5, hevcPlays: true, encode: true, audio: 0, burn: null });
  });

  it("reads the sound track and the picture subtitle to draw in", () => {
    expect(askFromQuery(new URLSearchParams("ss=3&a=2&sub=0"))).toMatchObject({ audio: 2, burn: 0 });
  });

  it("refuses a track that is no number or past the highest one", () => {
    expect(askFromQuery(new URLSearchParams("a=64"))).toBeNull();
    expect(askFromQuery(new URLSearchParams("a=-1"))).toBeNull();
    expect(askFromQuery(new URLSearchParams("sub=x"))).toBeNull();
    expect(askFromQuery(new URLSearchParams("sub="))).toBeNull();
  });

  it("refuses a start that is negative, not a number, or past two days", () => {
    expect(askFromQuery(new URLSearchParams("ss=-1"))).toBeNull();
    expect(askFromQuery(new URLSearchParams("ss=abc"))).toBeNull();
    expect(askFromQuery(new URLSearchParams("ss=172801"))).toBeNull();
  });
});

describe("how a video is converted", () => {
  it("copies H.264 with AAC or MP3 as they are", () => {
    expect(choosePlan({ video: "h264", audio: "aac" }, false, false)).toEqual({ video: "copy", audio: "copy-aac" });
    expect(choosePlan({ video: "h264", audio: "mp3" }, false, false)).toEqual({ video: "copy", audio: "copy-mp3" });
  });

  it("copies the picture of a camera clip and encodes its AC-3 sound", () => {
    expect(choosePlan({ video: "h264", audio: "ac3" }, false, false)).toEqual({ video: "copy", audio: "aac" });
  });

  it("copies HEVC only where the webview plays it", () => {
    expect(choosePlan({ video: "hevc", audio: "aac" }, true, false)).toEqual({ video: "hvc1", audio: "copy-aac" });
    expect(choosePlan({ video: "hevc", audio: "aac" }, false, false)).toEqual({ video: "x264", audio: "copy-aac" });
  });

  it("encodes a picture and sound no MP4 in the webview plays", () => {
    expect(choosePlan({ video: "wmv2", audio: "wmav2" }, true, false)).toEqual({ video: "x264", audio: "aac" });
    expect(choosePlan({ video: "mpeg2video", audio: "mp2" }, true, false)).toEqual({ video: "x264", audio: "aac" });
  });

  it("leaves the sound out of a video that has none", () => {
    expect(choosePlan({ video: "h264", audio: null }, false, false)).toEqual({ video: "copy", audio: "none" });
  });

  it("encodes everything when asked to, after a copy would not play", () => {
    expect(choosePlan({ video: "h264", audio: "mp3" }, true, true)).toEqual({ video: "x264", audio: "aac" });
  });

  it("encodes a video ffprobe could not read", () => {
    expect(choosePlan(null, true, false)).toEqual({ video: "x264", audio: "aac" });
  });

  it("copies or encodes the sound by the track chosen", () => {
    const two = { video: "h264", audio: "aac", audios: ["aac", "dts"] };
    expect(choosePlan(two, false, false, 1)).toEqual({ video: "copy", audio: "aac" });
    expect(choosePlan(two, false, false, 0)).toEqual({ video: "copy", audio: "copy-aac" });
  });

  it("leaves the sound out when the chosen track is not there", () => {
    expect(choosePlan({ video: "h264", audio: "aac", audios: ["aac"] }, false, false, 3)).toEqual({ video: "copy", audio: "none" });
  });

  it("encodes the picture a subtitle is drawn onto", () => {
    expect(choosePlan({ video: "h264", audio: "aac" }, true, false, 0, true)).toEqual({ video: "x264", audio: "copy-aac" });
  });
});

describe("what ffprobe read off a video", () => {
  it("names the first picture and sound, passing over a cover picture", () => {
    const json = JSON.stringify({
      streams: [
        { codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
        { codec_type: "audio", codec_name: "ac3" },
        { codec_type: "video", codec_name: "h264", disposition: { attached_pic: 0 } },
      ],
    });
    expect(probedFrom(json)).toMatchObject({ video: "h264", audio: "ac3" });
  });

  it("says null for a stream the video does not have, and for output that is not JSON", () => {
    expect(probedFrom(JSON.stringify({ streams: [{ codec_type: "audio", codec_name: "aac" }] }))).toEqual({ video: null, audio: "aac", format: null, startS: null, audios: ["aac"], durationS: null });
    expect(probedFrom("not json")).toBeNull();
  });

  it("reads the container and the time of its first packet", () => {
    const json = JSON.stringify({ streams: [], format: { format_name: "mpegts", start_time: "1.400000" } });
    expect(probedFrom(json)).toEqual({ video: null, audio: null, format: "mpegts", startS: 1.4, audios: [], durationS: null });
  });

  it("reads the length the container's header gives", () => {
    const json = JSON.stringify({ streams: [], format: { format_name: "avi", duration: "2453.984000" } });
    expect(probedFrom(json)?.durationS).toBe(2453.984);
    expect(probedFrom(JSON.stringify({ format: { duration: "N/A" } }))?.durationS).toBeNull();
  });

  it("lists every sound track's codec in file order", () => {
    const json = JSON.stringify({
      streams: [
        { codec_type: "video", codec_name: "h264" },
        { codec_type: "audio", codec_name: "aac" },
        { codec_type: "subtitle", codec_name: "subrip" },
        { codec_type: "audio", codec_name: "dts" },
      ],
    });
    expect(probedFrom(json)?.audios).toEqual(["aac", "dts"]);
  });
});

describe("ffmpeg's arguments for a converted video", () => {
  it("reads the input pipe and writes a fragmented MP4 to the output pipe", () => {
    const args = convertArgs({ video: "copy", audio: "copy-mp3" }, 0).join(" ");
    expect(args).toContain("-i pipe:0");
    expect(args).toContain("-c:v copy -c:a copy -f mp4");
    expect(args).toContain("-f mp4 -movflags frag_keyframe+empty_moov+default_base_moof pipe:1");
    expect(args).not.toContain("-ss");
  });

  it("cuts a later start after the input, the only side a pipe can be cut on", () => {
    const args = convertArgs({ video: "copy", audio: "copy-mp3" }, 75.25).join(" ");
    expect(args).toContain("-i pipe:0 -ss 75.250 -map 0:v:0");
  });

  it("tags copied HEVC for the player, and encodes H.264 at most 1920 on a side, at an even size, with AAC", () => {
    expect(convertArgs({ video: "hvc1", audio: "copy-mp3" }, 0).join(" ")).toContain("-c:v copy -tag:v hvc1");
    const encoded = convertArgs({ video: "x264", audio: "aac" }, 0).join(" ");
    expect(encoded).toContain("-c:v libx264 -preset veryfast -pix_fmt yuv420p -vf scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2");
    expect(encoded).toContain("-c:a aac -ac 2");
  });

  it("copies AAC without the transport stream's headers, which an MP4 cannot hold", () => {
    expect(convertArgs({ video: "copy", audio: "copy-aac" }, 0).join(" ")).toContain("-c:a copy -bsf:a aac_adtstoasc");
  });

  it("maps the sound track chosen", () => {
    expect(convertArgs({ video: "copy", audio: "aac" }, 0, 2).join(" ")).toContain("-map 0:v:0 -map 0:a:2?");
  });

  it("draws a picture subtitle onto the encoded picture, scaled after it", () => {
    const args = convertArgs({ video: "x264", audio: "aac" }, 0, 1, 3).join(" ");
    expect(args).toContain(
      "-filter_complex [0:v:0][0:s:3]overlay=eof_action=pass,scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2[v] -map [v] -map 0:a:1?",
    );
    expect(args).toContain("-c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac");
    expect(args).not.toContain("-vf");
  });

  it("maps no sound for a video that has none", () => {
    const args = convertArgs({ video: "copy", audio: "none" }, 0).join(" ");
    expect(args).toContain("-an");
    expect(args).not.toContain("0:a");
  });
});

describe("an MP4 whose index sits behind its pictures", () => {
  it("moves every chunk offset at or past the pictures by the index's size", () => {
    const moov = indexWith(stco(10, 40, 900));

    const fitted = shiftChunkOffsets(moov, 40, 100);

    expect(fitted).toBe(true);
    expect(offsetsIn(moov, "stco")).toEqual([10, 140, 1000]);
  });

  it("moves 64-bit chunk offsets the same way", () => {
    const moov = indexWith(co64(32, 5_000_000_000));

    shiftChunkOffsets(moov, 32, 64);

    expect(offsetsIn(moov, "co64")).toEqual([96, 5_000_000_064]);
  });

  it("gives up on an offset that would no longer fit 32 bits", () => {
    expect(shiftChunkOffsets(indexWith(stco(0xffffff00)), 0, 0x200)).toBe(false);
  });

  it("is fed to ffmpeg with the index first and its offsets moved along", async () => {
    const ftyp = box("ftyp", Buffer.from("isom0000"));
    const mdat = box("mdat", Buffer.from("PICTURES"));
    const pictureAt = ftyp.length + 8;
    const moov = indexWith(stco(pictureAt));
    const file = Buffer.concat([ftyp, mdat, moov]);

    const fed = await collect(pipeOrder(videoFromBytes(file, "video/mp4"), new AbortController().signal));

    const movedIndex = fed.subarray(ftyp.length, ftyp.length + moov.length);
    expect(fed.length).toBe(file.length);
    expect(fed.subarray(0, ftyp.length)).toEqual(ftyp);
    expect(offsetsIn(movedIndex, "stco")).toEqual([pictureAt + moov.length]);
    expect(fed.subarray(ftyp.length + moov.length)).toEqual(mdat);
    expect(fed.subarray(pictureAt + moov.length, pictureAt + moov.length + 8).toString()).toBe("PICTURES");
  });

  it("feeds an MP4 already indexed up front, and anything that is no MP4, as it is", async () => {
    const indexedFirst = Buffer.concat([box("ftyp", Buffer.from("isom0000")), indexWith(stco(48)), box("mdat", Buffer.from("PICTURES"))]);
    const transportStream = Buffer.alloc(376, 0x47);
    const gone = new AbortController().signal;

    expect(await collect(pipeOrder(videoFromBytes(indexedFirst, "video/mp4"), gone))).toEqual(indexedFirst);
    expect(await collect(pipeOrder(videoFromBytes(transportStream, "video/mp2t"), gone))).toEqual(transportStream);
  });
});

describe("reading a video's codecs from memory", () => {
  it("feeds ffprobe the start of the video and reads its answer", async () => {
    const answer = JSON.stringify({ streams: [{ codec_type: "video", codec_name: "wmv2" }, { codec_type: "audio", codec_name: "wmav2" }] });
    const script = `let n=0;process.stdin.on("data",c=>n+=c.length);process.stdin.on("end",()=>process.stdout.write(n===1000?${JSON.stringify(answer)}:"{}"))`;

    const probed = await probeSource("ffprobe", videoFromBytes(Buffer.alloc(1000, 1), "video/x-ms-wmv"), new AbortController().signal, tool(script));

    expect(probed).toEqual({ video: "wmv2", audio: "wmav2", format: null, startS: null, audios: ["wmav2"], durationS: null });
  });

  it("says nothing when ffprobe fails", async () => {
    const probed = await probeSource("ffprobe", videoFromBytes(Buffer.alloc(10), "video/mp4"), new AbortController().signal, tool("process.exit(1)"));

    expect(probed).toBeNull();
  });
});

describe("serving a converted video", () => {
  let server: Server | null = null;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  function serve(run: Spawn, bytes: Buffer | VideoSource, onGone?: (gone: AbortSignal) => void): Promise<string> {
    const source = Buffer.isBuffer(bytes) ? videoFromBytes(bytes, "video/mp2t") : bytes;
    server = createServer((_, res) => {
      const gone = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) gone.abort();
      });
      onGone?.(gone.signal);
      void serveConverted("ffmpeg", source, { video: "copy", audio: "copy-aac" }, 0, res, gone.signal, run);
    });
    return new Promise((resolve) => server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as { port: number }).port}/`)));
  }

  function fetchAll(url: string): Promise<{ status: number; type: string | undefined; body: Buffer; complete: boolean }> {
    return new Promise((resolve, reject) => {
      get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"], body: Buffer.concat(chunks), complete: res.complete }));
        res.on("error", () => resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"], body: Buffer.concat(chunks), complete: false }));
      }).on("error", reject);
    });
  }

  it("streams what ffmpeg writes as an MP4, fed from memory", async () => {
    const video = Buffer.alloc(3 * 1024 * 1024, 7);
    const url = await serve(tool(ECHO), video);

    const res = await fetchAll(url);

    expect(res.status).toBe(200);
    expect(res.type).toBe("video/mp4");
    expect(res.body.equals(video)).toBe(true);
  });

  it("answers 500 when ffmpeg makes nothing of the video", async () => {
    const url = await serve(tool("process.stdin.resume();process.stdin.on('end',()=>process.exit(1))"), Buffer.alloc(100));

    const res = await fetchAll(url);

    expect(res.status).toBe(500);
  });

  it("cuts the answer off when ffmpeg fails partway, so the player does not take it as the end", async () => {
    const url = await serve(tool("process.stdout.write('half',()=>process.exit(1))"), Buffer.alloc(100));

    const res = await fetchAll(url);

    expect(res.status).toBe(200);
    expect(res.complete).toBe(false);
  });

  it("stops ffmpeg and cuts the answer off when the video breaks off partway", async () => {
    let killedBy: Promise<NodeJS.Signals | null> = Promise.resolve(null);
    const run: Spawn = (command, args) => {
      const child = tool(ECHO)(command, args);
      killedBy = new Promise((resolve) => child.on("close", (_code, signal) => resolve(signal)));
      return child;
    };
    const url = await serve(run, breaksOffAfter(1024 * 1024));

    const res = await fetchAll(url);

    expect(res.status).toBe(200);
    expect(res.complete).toBe(false);
    await expect(killedBy).resolves.toBe("SIGKILL");
  });

  it("stops ffmpeg when the player hangs up", async () => {
    let stopped: Promise<void> = Promise.resolve();
    const run: Spawn = (command, args) => {
      const child = tool("process.stdout.write('x'.repeat(65536));setInterval(()=>{},1000)")(command, args);
      stopped = new Promise((resolve) => child.on("close", () => resolve()));
      return child;
    };
    const url = await serve(run, Buffer.alloc(10));

    await new Promise<void>((resolve) => {
      const req = get(url, (res) => {
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", () => {});
    });

    await expect(stopped).resolves.toBeUndefined();
  });
});

/** A video of 3 MiB whose read gives its first `good` bytes and then fails, as one refused partway does. */
function breaksOffAfter(good: number): VideoSource {
  return {
    size: 3 * 1024 * 1024,
    mime: "video/mp2t",
    async *read() {
      yield Buffer.alloc(good, 7);
      throw new Error("a block of the video does not match its signed list");
    },
  };
}

describe("a video that breaks off while it is probed", () => {
  it("is said to have no codecs, rather than the ones read off what came before the break", async () => {
    const answers = `process.stdin.resume();process.stdin.on("end",()=>process.stdout.write(JSON.stringify({streams:[{codec_type:"video",codec_name:"h264"}]})))`;

    const probed = await probeSource("ffprobe", breaksOffAfter(64 * 1024), new AbortController().signal, tool(answers));

    expect(probed).toBeNull();
  });
});

/** A stand-in for the SDK's seekable stream over `bytes`, counting its seeks, giving at most `most` bytes a read. */
function seekable(bytes: Buffer, most = 300_000) {
  let position = 0;
  const seeks: number[] = [];
  let closed = 0;
  return {
    seeks,
    closed: () => closed,
    opened: {
      size: bytes.length,
      stream: {
        seek: async (at: number) => {
          seeks.push(at);
          position = at;
        },
        read: async (count: number) => {
          const value = bytes.subarray(position, position + Math.min(count, most));
          position += value.length;
          return { value, done: position >= bytes.length };
        },
      },
      close: () => {
        closed++;
      },
    },
  };
}

describe("a Drive video read in ranges", () => {
  const VIDEO = Buffer.from(Array.from({ length: 3 * 1024 * 1024 + 500 }, (_, i) => (i * 7) % 251));
  const gone = new AbortController().signal;

  it("gives any range whole, across the pieces it reads", async () => {
    const drive = seekable(VIDEO);
    const source = rangedSource(drive.opened, "video/mp2t", 90);

    expect(source.size).toBe(VIDEO.length);
    expect(source.durationS).toBe(90);
    expect((await collect(source.read(1_000_000, 2_200_000, gone))).equals(VIDEO.subarray(1_000_000, 2_200_001))).toBe(true);
    expect((await collect(source.read(0, VIDEO.length - 1, gone))).equals(VIDEO)).toBe(true);
  });

  it("reads each piece from Drive once while it is kept", async () => {
    const drive = seekable(VIDEO);
    const source = rangedSource(drive.opened, "video/mp4");

    await collect(source.read(0, 100, gone));
    await collect(source.read(VIDEO.length - 50, VIDEO.length - 1, gone));
    await collect(source.read(200, 300, gone));

    expect(drive.seeks).toEqual([0, 3 * 1024 * 1024]);
  });

  it("gives nothing more once a block is refused, not even a piece it kept", async () => {
    const drive = seekable(VIDEO);
    let refused = false;
    const source = rangedSource({ ...drive.opened, refused: () => refused }, "video/mp2t");
    await collect(source.read(0, 100, gone));

    refused = true;

    await expect(collect(source.read(0, 100, gone))).rejects.toThrow();
    expect(source.refused?.()).toBe(true);
    expect(drive.seeks).toEqual([0]);
  });

  it("reads a file that names its blocks over more streams, giving the same bytes", async () => {
    const drive = seekable(VIDEO);
    const more: number[] = [];
    const another = () => {
      const extra = seekable(VIDEO);
      more.push(1);
      return extra.opened.stream;
    };
    const blockSizes = [2 * 1024 * 1024, VIDEO.length - 2 * 1024 * 1024];
    const source = rangedSource({ ...drive.opened, blockSizes, another }, "video/mp4");

    expect((await collect(source.read(1_000_000, VIDEO.length - 1, gone))).equals(VIDEO.subarray(1_000_000))).toBe(true);
    expect(more.length).toBeGreaterThan(0);
  });

  it("holds sixteen pieces at most, however large the video", () => {
    const drive = seekable(VIDEO);

    expect(rangedSource({ ...drive.opened, size: 4_500_000_000 }, "video/x-matroska").heldBytes).toBe(16 * 1024 * 1024);
    expect(rangedSource(drive.opened, "video/mp4").heldBytes).toBe(VIDEO.length);
  });

  it("gives its download slot back on close", () => {
    const drive = seekable(VIDEO);
    rangedSource(drive.opened, "video/mp4").close?.();

    expect(drive.closed()).toBe(1);
  });

  it("fails when Drive gives less than the size it records", async () => {
    const drive = seekable(VIDEO.subarray(0, 1000));
    const source = rangedSource({ ...drive.opened, size: 5000 }, "video/mp4");

    await expect(collect(source.read(0, 4999, gone))).rejects.toThrow();
  });

  it("moves an MP4's index from its end to the front, read over ranges", async () => {
    const pictures = box("mdat", Buffer.alloc(2 * 1024 * 1024, 9));
    const moov = indexWith(stco(8));
    const tail = Array.from({ length: 200 }, () => box("free", Buffer.alloc(16)));
    const file = Buffer.concat([pictures, moov, ...tail]);
    const drive = seekable(file);

    const fed = await collect(pipeOrder(rangedSource(drive.opened, "video/mp4"), gone));

    expect(fed.subarray(0, moov.length).toString("latin1", 4, 8)).toBe("moov");
    expect(fed.length).toBe(file.length);
  });

  it("feeds an MP4 of more top-level boxes than an index is looked for in as it is", async () => {
    const file = Buffer.concat([...Array.from({ length: 70 }, () => box("free", Buffer.alloc(8))), box("mdat", Buffer.alloc(64)), indexWith(stco(8))]);

    const fed = await collect(pipeOrder(rangedSource(seekable(file).opened, "video/mp4"), gone));

    expect(fed.equals(file)).toBe(true);
  });
});

describe("starting the feed near a seek", () => {
  const gone = new AbortController().signal;

  it("rounds an offset down to a TS or M2TS packet", () => {
    const ts = Buffer.alloc(400);
    ts[0] = ts[188] = 0x47;
    const m2ts = Buffer.alloc(400);
    m2ts[4] = m2ts[196] = 0x47;

    expect(packetBytes(ts)).toBe(188);
    expect(packetBytes(m2ts)).toBe(192);
    expect(packetBytes(Buffer.alloc(400))).toBe(1);
  });

  it("puts an offset in proportion to the time, on a packet's start, inside the file", () => {
    expect(offsetFor(1_880_000, 100, 50, 188)).toBe(940_000);
    expect(offsetFor(1_000_000, 100, 33.3, 192)).toBe(332_928);
    expect(offsetFor(1_000_000, 100, 500, 188)).toBe(999_812);
    expect(offsetFor(1_000_000, 100, -5, 188)).toBe(0);
  });

  it("aims a little before the place asked for, more for a long video", () => {
    expect(seekLeadS(60)).toBe(3);
    expect(seekLeadS(3600)).toBe(72);
  });

  /** A TS of `size` bytes, packets marked, as a source Drive says plays `durationS`. */
  function stream(size: number, durationS?: number) {
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size; i += 188) bytes[i] = 0x47;
    const whole = videoFromBytes(bytes, "video/mp2t");
    return { size, mime: "video/mp2t", durationS, read: whole.read.bind(whole) };
  }

  it("feeds a Matroska file from the cluster its Cues name, after its head", async () => {
    const el = (id: number[], body: number[]) => [...id, 0x08, (body.length >>> 24) & 0xff, (body.length >>> 16) & 0xff, (body.length >>> 8) & 0xff, body.length & 0xff, ...body];
    const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
    const cluster = el([0x1f, 0x43, 0xb6, 0x75], new Array(500).fill(0));
    const cue = (ms: number, at: number) => el([0xbb], [...el([0xb3], u32(ms)), ...el([0xb7], el([0xf1], u32(at)))]);
    const cuesLength = 4 + 5 + 2 * cue(0, 0).length;
    const cues = el([0x1c, 0x53, 0xbb, 0x6b], [...cue(0, cuesLength), ...cue(30_000, cuesLength + cluster.length)]);
    const header = el([0x1a, 0x45, 0xdf, 0xa3], []);
    const bytes = Buffer.from([...header, ...el([0x18, 0x53, 0x80, 0x67], [...cues, ...cluster, ...cluster])]);
    const whole = videoFromBytes(bytes, "video/x-matroska");
    const source = { size: bytes.length, mime: "video/x-matroska", durationS: 60, read: whole.read.bind(whole) };
    const segmentAt = header.length + 9;

    const fed = await feedStart("ffprobe", source, { video: "hevc", audio: "eac3", format: "matroska,webm", startS: 0 }, 42, gone);

    expect(fed).toEqual({ from: segmentAt + cuesLength + cluster.length, cutS: 12, head: segmentAt + cuesLength });
  });

  it("feeds a transport stream from the offset whose time falls just before the place asked for", async () => {
    const size = 188 * 10_000;
    const source = stream(size, 100);
    const probed = { video: "h264", audio: "aac", format: "mpegts", startS: 1.4 };
    // ffprobe reports a start time 2 s behind the proportional one at any offset.
    const script = `let n=0;process.stdin.on("data",c=>n+=c.length);process.stdin.on("end",()=>process.stdout.write(JSON.stringify({format:{start_time:String(1.4+(${size}-n)/${size}*100-2)}})))`;

    const fed = await feedStart("ffprobe", source, probed, 60, gone, tool(script));

    expect(fed.from % 188).toBe(0);
    expect(fed.from).toBe(offsetFor(size, 100, 57, 188));
    expect(fed.cutS).toBeCloseTo(60 - (57 - 2), 1);
  });

  it("moves back when the time found is past the place asked for", async () => {
    const size = 188 * 10_000;
    const source = stream(size, 100);
    const probed = { video: "h264", audio: "aac", format: "mpegts", startS: 0 };
    // The first look lands 10 s late; the next one lands where it aims.
    const script = `let n=0;process.stdin.on("data",c=>n+=c.length);process.stdin.on("end",()=>{const at=(${size}-n)/${size}*100;process.stdout.write(JSON.stringify({format:{start_time:String(at>56?at+10:at)}}))})`;

    const fed = await feedStart("ffprobe", source, probed, 60, gone, tool(script));

    expect(fed.from).toBeLessThan(offsetFor(size, 100, 57, 188));
    expect(fed.cutS).toBeGreaterThan(0);
    expect(fed.cutS).toBeLessThan(30);
  });

  it("feeds from the start when the times do not add up, or the container has no times to seek by", async () => {
    const size = 188 * 10_000;
    const source = stream(size, 100);
    const wrapped = `process.stdin.resume();process.stdin.on("end",()=>process.stdout.write(JSON.stringify({format:{start_time:"0.5"}})))`;
    const ts = { video: "h264", audio: "aac", format: "mpegts", startS: 95000 };

    expect(await feedStart("ffprobe", source, ts, 60, gone, tool(wrapped))).toEqual({ from: 0, cutS: 60 });
    expect(await feedStart("ffprobe", source, { ...ts, format: "flv" }, 60, gone, tool(wrapped))).toEqual({ from: 0, cutS: 60 });
    expect(await feedStart("ffprobe", stream(size), { ...ts, startS: 0 }, 60, gone, tool(wrapped))).toEqual({ from: 0, cutS: 60 });
    expect(await feedStart("ffprobe", source, { ...ts, startS: null }, 60, gone, tool(wrapped))).toEqual({ from: 0, cutS: 60 });
    expect(await feedStart("ffprobe", source, ts, 0, gone, tool(wrapped))).toEqual({ from: 0, cutS: 0 });
    expect(await feedStart("ffprobe", source, ts, 60, gone, tool("process.exit(1)"))).toEqual({ from: 0, cutS: 60 });
  });
});

describe("where the last packet ends", () => {
  it("is the latest packet time plus its length, whatever order the packets come in", () => {
    const json = JSON.stringify({ packets: [{ pts_time: "2452.9", duration_time: "0.04" }, { pts_time: "2453.5", duration_time: "0.021" }, { pts_time: "2453.0", duration_time: "0.04" }] });
    expect(lastTimeFrom(json)).toBeCloseTo(2453.521, 6);
  });

  it("is null when no packet has a time", () => {
    expect(lastTimeFrom(JSON.stringify({ packets: [{ pts_time: "N/A" }] }))).toBeNull();
    expect(lastTimeFrom(JSON.stringify({ packets: [] }))).toBeNull();
    expect(lastTimeFrom("not json")).toBeNull();
  });
});

describe("how long a video with no length in Drive plays, read from its container", () => {
  const gone = new AbortController().signal;
  const never = tool("process.exit(1)");

  function mvhd(scale: number, units: number): Buffer {
    const body = Buffer.alloc(100);
    body.writeUInt32BE(scale, 12);
    body.writeUInt32BE(units, 16);
    return box("mvhd", body);
  }

  it("reads an MP4's movie header behind its pictures without ffprobe", async () => {
    const file = Buffer.concat([box("ftyp", Buffer.from("isom")), box("mdat", Buffer.alloc(5000)), box("moov", mvhd(1000, 2_453_984))]);

    expect(await containerLengthS("ffprobe", videoFromBytes(file, "video/mp4"), gone, undefined, never)).toBe(2453.984);
  });

  it("reads a Matroska file's Info duration without ffprobe", async () => {
    const el = (id: number[], body: number[]) => [...id, 0x08, (body.length >>> 24) & 0xff, (body.length >>> 16) & 0xff, (body.length >>> 8) & 0xff, body.length & 0xff, ...body];
    const duration = Buffer.alloc(8);
    duration.writeDoubleBE(2_453_984);
    const info = el([0x15, 0x49, 0xa9, 0x66], [...el([0x2a, 0xd7, 0xb1], [0x00, 0x0f, 0x42, 0x40]), ...el([0x44, 0x89], [...duration])]);
    const file = Buffer.from([...el([0x1a, 0x45, 0xdf, 0xa3], []), ...el([0x18, 0x53, 0x80, 0x67], [...info, ...el([0x1f, 0x43, 0xb6, 0x75], new Array(100).fill(0))])]);

    expect(await containerLengthS("ffprobe", videoFromBytes(file, "video/x-matroska"), gone, undefined, never)).toBe(2453.984);
  });

  it("takes a transport stream's length from the times of the packets at its end", async () => {
    const size = 188 * 20_000;
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size; i += 188) bytes[i] = 0x47;
    // The tail ffprobe is fed is the last 2 MiB; its last packet ends 1801.4 s on the stream's clock.
    const script = `let n=0;process.stdin.on("data",c=>n+=c.length);process.stdin.on("end",()=>process.stdout.write(JSON.stringify(n===${2 * 1024 * 1024}?{packets:[{pts_time:"1801.0",duration_time:"0.4"},{pts_time:"1790.0"}]}:{})))`;
    const probed = { video: "h264", audio: "aac", format: "mpegts", startS: 1.4, durationS: 77 };

    expect(await containerLengthS("ffprobe", videoFromBytes(bytes, "video/mp2t"), gone, probed, tool(script))).toBeCloseTo(1800, 6);
  });

  it("takes the length ffprobe reads from the head of any other container", async () => {
    const answer = JSON.stringify({ streams: [{ codec_type: "video", codec_name: "mpeg4" }], format: { format_name: "avi", duration: "1200.5" } });
    const script = `process.stdin.resume();process.stdin.on("end",()=>process.stdout.write(${JSON.stringify(answer)}))`;

    expect(await containerLengthS("ffprobe", videoFromBytes(Buffer.alloc(4000, 1), "video/x-msvideo"), gone, undefined, tool(script))).toBe(1200.5);
  });

  it("is null when nothing in the file says how long it plays", async () => {
    const tsWithoutStart = { video: "h264", audio: "aac", format: "mpegts", startS: null };

    expect(await containerLengthS("ffprobe", videoFromBytes(Buffer.alloc(4000, 1), "video/x-msvideo"), gone, undefined, never)).toBeNull();
    expect(await containerLengthS("ffprobe", videoFromBytes(Buffer.alloc(4000, 1), "video/mp2t"), gone, tsWithoutStart, never)).toBeNull();
    expect(await containerLengthS("ffprobe", videoFromBytes(Buffer.alloc(0), "video/mp4"), gone, undefined, never)).toBeNull();
  });
});
