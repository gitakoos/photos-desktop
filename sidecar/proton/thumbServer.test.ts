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

import { describe, it, expect, afterEach, vi } from "vitest";
import { createServer, request } from "node:http";

import { NOT_STREAMABLE_STATUS, listenInDynamicRange, serverLogTick, startThumbServer, stopThumbServer, takeServerStats, videoLength } from "./thumbServer.ts";
import { PENDING } from "./videoTracks.ts";
import { diag } from "./diag.ts";
import { NOT_STREAMABLE, videoFromBytes, type VideoSource } from "./videoStream.ts";

const PHOTO = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const UID = "dm9sdW1l~bGluaw==";
const source = async (uid: string) => (uid === UID ? PHOTO : null);

/** A raw GET, so the method and the Host header can be anything a caller might send. */
function get(url: string, options: { method?: string; host?: string; range?: string } = {}) {
  const target = new URL(url);
  return new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>(
    (resolve, reject) => {
      const req = request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: options.method ?? "GET",
          headers: {
            ...(options.host ? { Host: options.host } : {}),
            ...(options.range ? { Range: options.range } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    },
  );
}

afterEach(async () => {
  await stopThumbServer();
});

describe("the loopback thumbnail server", () => {
  it("serves a thumbnail to a request with the token, and tells the webview not to keep it", async () => {
    const base = await startThumbServer(source);

    const res = await get(base + encodeURIComponent(UID));

    expect(base.startsWith("http://127.0.0.1:")).toBe(true);
    expect(res.status).toBe(200);
    expect(res.body.equals(PHOTO)).toBe(true);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("refuses a wrong token, and one from before the last start", async () => {
    const old = await startThumbServer(source);
    const base = await startThumbServer(source);
    const wrong = base.replace(/\/t\/[^/]+\//, `/t/${Buffer.alloc(32, 7).toString("base64url")}/`);

    expect((await get(wrong + encodeURIComponent(UID))).status).toBe(403);
    expect((await get(old + encodeURIComponent(UID))).status).toBe(403);
    expect((await get(base + encodeURIComponent(UID))).status).toBe(200);
  });

  it("refuses another Host, which is what a rebound web address would send", async () => {
    const base = await startThumbServer(source);

    const res = await get(base + encodeURIComponent(UID), { host: "evil.example:80" });

    expect(res.status).toBe(403);
    expect(res.body.length).toBe(0);
  });

  it("answers nothing but GET, and nothing that is not a uid", async () => {
    const base = await startThumbServer(source);

    expect((await get(base + encodeURIComponent(UID), { method: "POST" })).status).toBe(405);
    expect((await get(base + "..%2F..%2Fsecret")).status).toBe(404);
    expect((await get(base + encodeURIComponent("unknown~uid"))).status).toBe(404);
  });

  it("tells the source when the webview stops waiting, so a tile scrolled away is not fetched", async () => {
    let seen: AbortSignal | null = null;
    const base = await startThumbServer(
      (_uid, gone) =>
        new Promise((resolve) => {
          seen = gone;
          gone.addEventListener("abort", () => resolve(null));
        }),
    );
    const target = new URL(base + encodeURIComponent(UID));
    const req = request({ hostname: target.hostname, port: target.port, path: target.pathname });
    req.on("error", () => {});
    req.end();
    await vi.waitFor(() => expect(seen).not.toBeNull());

    req.destroy();

    await vi.waitFor(() => expect(seen!.aborted).toBe(true));
  });

  it("serves a cover cut to a face, with the same token and no-store", async () => {
    const CUT = Buffer.from([0xff, 0xd8, 9, 9]);
    const asked: unknown[] = [];
    const base = await startThumbServer(source, async (uid, box) => {
      asked.push([uid, box]);
      return CUT;
    });

    const res = await get(base + encodeURIComponent(UID) + "/f/0.1,0.2,0.3,0.4");

    expect(res.status).toBe(200);
    expect(res.body.equals(CUT)).toBe(true);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(asked).toEqual([[UID, [0.1, 0.2, 0.3, 0.4]]]);
  });

  it("cuts a face cover to the size the window asks for, in steps", async () => {
    const sides: number[] = [];
    const base = await startThumbServer(source, async (_uid, _box, _gone, side) => {
      sides.push(side);
      return Buffer.from([1]);
    });
    const at = base + encodeURIComponent(UID) + "/f/0.1,0.2,0.3,0.4";

    for (const w of ["?w=100", "?w=150", "?w=256", "?w=300", "?w=2000", "?w=x", ""]) {
      expect((await get(at + w)).status).toBe(200);
    }

    expect(sides).toEqual([128, 192, 256, 320, 320, 320, 320]);
  });

  it("refuses a face cover with a bad box, a wrong token, or no face source", async () => {
    const faces = async () => Buffer.from([1]);
    const base = await startThumbServer(source, faces);
    const wrong = base.replace(/\/t\/[^/]+\//, `/t/${Buffer.alloc(32, 7).toString("base64url")}/`);

    expect((await get(base + encodeURIComponent(UID) + "/f/0.5,0.2,0.3,0.4")).status).toBe(404);
    expect((await get(base + encodeURIComponent(UID) + "/f/x")).status).toBe(404);
    expect((await get(base + encodeURIComponent(UID) + "/g/0.1,0.2,0.3,0.4")).status).toBe(404);
    expect((await get(wrong + encodeURIComponent(UID) + "/f/0.1,0.2,0.3,0.4")).status).toBe(403);

    const plain = await startThumbServer(source);
    expect((await get(plain + encodeURIComponent(UID) + "/f/0.1,0.2,0.3,0.4")).status).toBe(404);
  });

  describe("a video", () => {
    const CLIP = Buffer.from(Array.from({ length: 600_000 }, (_, i) => i % 253));
    const videos = async (uid: string): Promise<VideoSource | null> =>
      uid === UID ? videoFromBytes(CLIP, "video/mp4") : null;

    it("answers a range with 206 and where it sits in the file", async () => {
      const base = await startThumbServer(source, undefined, videos);
      const res = await get(base + encodeURIComponent(UID) + "/v", { range: "bytes=1000-1999" });
      expect(res.status).toBe(206);
      expect(res.headers["content-range"]).toBe(`bytes 1000-1999/${CLIP.length}`);
      expect(res.headers["content-length"]).toBe("1000");
      expect(res.headers["accept-ranges"]).toBe("bytes");
      expect(res.headers["content-type"]).toBe("video/mp4");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.body.equals(CLIP.subarray(1000, 2000))).toBe(true);
    });

    it("answers the whole video without a range, and says ranges may be asked for", async () => {
      const base = await startThumbServer(source, undefined, videos);
      const res = await get(base + encodeURIComponent(UID) + "/v");
      expect(res.status).toBe(200);
      expect(res.headers["accept-ranges"]).toBe("bytes");
      expect(res.body.equals(CLIP)).toBe(true);
    });

    it("refuses a range past the end with 416 and the size", async () => {
      const base = await startThumbServer(source, undefined, videos);
      const res = await get(base + encodeURIComponent(UID) + "/v", { range: `bytes=${CLIP.length}-` });
      expect(res.status).toBe(416);
      expect(res.headers["content-range"]).toBe(`bytes */${CLIP.length}`);
    });

    it("answers HEAD for a video with its size and nothing else, and refuses HEAD for a thumbnail", async () => {
      const base = await startThumbServer(source, undefined, videos);
      const res = await get(base + encodeURIComponent(UID) + "/v", { method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers["content-length"]).toBe(String(CLIP.length));
      expect(res.body.length).toBe(0);
      expect((await get(base + encodeURIComponent(UID), { method: "HEAD" })).status).toBe(405);
    });

    it("needs the token and this address, and answers 404 for an unknown video or without a video source", async () => {
      const base = await startThumbServer(source, undefined, videos);
      const wrong = base.replace(/\/t\/[^/]+\//, `/t/${Buffer.alloc(32, 7).toString("base64url")}/`);
      expect((await get(wrong + encodeURIComponent(UID) + "/v")).status).toBe(403);
      expect((await get(base + encodeURIComponent(UID) + "/v", { host: "rebound.example:80" })).status).toBe(403);
      expect((await get(base + encodeURIComponent("other~uid") + "/v")).status).toBe(404);
      const plain = await startThumbServer(source);
      expect((await get(plain + encodeURIComponent(UID) + "/v")).status).toBe(404);
    });

    it("starts no conversion for HEAD, a bad start, or without the app's ffmpeg", async () => {
      vi.stubEnv("PFP_FFMPEG", "");
      const base = await startThumbServer(source, undefined, videos);
      const converted = base + encodeURIComponent(UID) + "/c";

      expect((await get(converted, { method: "HEAD" })).status).toBe(405);
      expect((await get(converted + "?ss=-4")).status).toBe(400);
      expect((await get(converted + "?ss=4")).status).toBe(404);
      vi.unstubAllEnvs();
    });

    it("answers a conversion of a video that can never be streamed as the stream does", async () => {
      // Any file that is there stands in for the app's ffmpeg; nothing is run for this answer.
      vi.stubEnv("PFP_FFMPEG", process.execPath);
      const base = await startThumbServer(source, undefined, async (uid) => (uid === UID ? NOT_STREAMABLE : null));

      expect((await get(base + encodeURIComponent(UID) + "/c")).status).toBe(NOT_STREAMABLE_STATUS);
      expect((await get(base + encodeURIComponent("other~uid") + "/c")).status).toBe(404);
      vi.unstubAllEnvs();
    });

    it("closes the video it opened for a conversion however the answer ends", async () => {
      // Node stands in for ffmpeg and ffprobe: both refuse their arguments, so the probe says nothing and ffmpeg makes nothing.
      vi.stubEnv("PFP_FFMPEG", process.execPath);
      const closed: string[] = [];
      const opened = (uid: string, size: number): VideoSource => {
        const bytes = videoFromBytes(CLIP.subarray(0, size), "video/mp2t");
        return { size, mime: "video/mp2t", read: (start, end, gone) => bytes.read(start, end, gone), close: () => closed.push(uid) };
      };
      const asked: AbortSignal[] = [];
      const shared = vi.fn(videos);
      const base = await startThumbServer(source, undefined, shared, async (uid, gone) => {
        asked.push(gone);
        if (uid === "never~mind") return NOT_STREAMABLE;
        if (uid === "broken~uid") throw new Error("offline");
        return opened(uid, uid === "empty~uid" ? 0 : 4000);
      });

      expect((await get(base + "empty~uid/c")).status).toBe(404);
      expect((await get(base + encodeURIComponent(UID) + "/c?ss=30")).status).toBe(500);
      expect((await get(base + "never~mind/c")).status).toBe(NOT_STREAMABLE_STATUS);
      expect((await get(base + "broken~uid/c")).status).toBe(500);
      expect(closed).toEqual(["empty~uid", UID]);
      expect(asked).toHaveLength(4);
      expect(shared).not.toHaveBeenCalled();
      vi.unstubAllEnvs();
    });

    it("reads the length of a video Drive keeps none of from its file, closes it, and keeps it", async () => {
      vi.stubEnv("PFP_FFMPEG", process.execPath);
      const mvhd = Buffer.alloc(108);
      mvhd.writeUInt32BE(108, 0);
      mvhd.write("mvhd", 4, "latin1");
      mvhd.writeUInt32BE(1000, 20);
      mvhd.writeUInt32BE(2_453_984, 24);
      const moov = Buffer.concat([Buffer.from([0, 0, 0, 116]), Buffer.from("moov", "latin1"), mvhd]);
      const mdat = Buffer.concat([Buffer.from([0, 0, 0x10, 0x08]), Buffer.from("mdat", "latin1"), Buffer.alloc(4096)]);
      const file = Buffer.concat([mdat, moov]);
      const closed: string[] = [];
      let reads = 0;
      const bytes = videoFromBytes(file, "video/mp4");
      await startThumbServer(source, undefined, undefined, async (uid) => ({
        size: file.length,
        mime: "video/mp4",
        read: (start, end, gone) => {
          reads++;
          return bytes.read(start, end, gone);
        },
        close: () => closed.push(uid),
      }));
      const answer = async () => {
        for (let i = 0; i < 100; i++) {
          const got = videoLength(UID, false);
          if (got !== PENDING) return got;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error("still reading");
      };

      expect(await answer()).toBe(2453.984);
      const readsOnce = reads;
      expect(await answer()).toBe(2453.984);
      expect(reads).toBe(readsOnce);
      expect(closed).toEqual([UID, UID]);
      vi.unstubAllEnvs();
    });

    it("refuses a conversion whose video was refused while it was probed, and closes it", async () => {
      vi.stubEnv("PFP_FFMPEG", process.execPath);
      const closed: string[] = [];
      const refused: VideoSource = {
        size: 4000,
        mime: "video/mp2t",
        async *read() {
          throw new Error("a block of the video does not match its signed list");
        },
        close: () => closed.push(UID),
        refused: () => true,
      };
      const base = await startThumbServer(source, undefined, undefined, async () => refused);

      expect((await get(base + encodeURIComponent(UID) + "/c")).status).toBe(NOT_STREAMABLE_STATUS);
      expect(closed).toEqual([UID]);
      vi.unstubAllEnvs();
    });

    it("answers a video that can never be streamed apart from one that cannot be had now", async () => {
      const base = await startThumbServer(source, undefined, async (uid) => (uid === UID ? NOT_STREAMABLE : null));
      expect((await get(base + encodeURIComponent(UID) + "/v")).status).toBe(NOT_STREAMABLE_STATUS);
      expect((await get(base + encodeURIComponent("other~uid") + "/v")).status).toBe(404);
    });

    it("cuts the connection when the video turns out shorter than it said", async () => {
      const short: VideoSource = {
        size: 1000,
        mime: "video/mp4",
        async *read() {
          yield Buffer.alloc(600);
          throw new Error("video shorter than stated");
        },
      };
      const base = await startThumbServer(source, undefined, async () => short);
      await expect(get(base + encodeURIComponent(UID) + "/v")).rejects.toThrow();
    });

    it("stops reading when the player hangs up", async () => {
      let read = 0;
      let stopped: AbortSignal | null = null;
      const endless: VideoSource = {
        size: 1 << 30,
        mime: "video/mp4",
        async *read(_start, _end, gone) {
          stopped = gone;
          while (!gone.aborted) {
            read++;
            yield Buffer.alloc(64 * 1024);
            await new Promise((r) => setTimeout(r, 1));
          }
        },
      };
      const base = await startThumbServer(source, undefined, async () => endless);
      const target = new URL(base + encodeURIComponent(UID) + "/v");
      const req = request({ hostname: target.hostname, port: target.port, path: target.pathname });
      req.on("error", () => {});
      req.on("response", (res) => {
        res.once("data", () => req.destroy());
      });
      req.end();
      await vi.waitFor(() => expect(stopped?.aborted).toBe(true));
      const at = read;
      await new Promise((r) => setTimeout(r, 50));
      expect(read - at).toBeLessThanOrEqual(1);
    });
  });

  it("counts the answers open, and how the ended ones went", async () => {
    takeServerStats();
    let release!: () => void;
    const base = await startThumbServer(async (uid) => {
      if (uid === "slow~one") await new Promise<void>((r) => (release = r));
      return uid === UID || uid === "slow~one" ? PHOTO : null;
    });
    await get(base + encodeURIComponent(UID));
    await get(base + encodeURIComponent("unknown~uid"));
    const first = takeServerStats();
    expect([first.open, first.served, first.missing, first.failed, first.dropped]).toEqual([0, 1, 1, 0, 0]);
    const pending = get(base + encodeURIComponent("slow~one"));
    await vi.waitFor(() => expect(takeServerStats().open).toBe(1));
    const s = takeServerStats();
    expect(s.open).toBe(1);
    expect(s.oldestMs).toBeGreaterThanOrEqual(0);
    release();
    await pending;
    await vi.waitFor(() => expect(takeServerStats().open).toBe(0));
  });

  it("writes its line only with Detailed logging on", async () => {
    takeServerStats();
    const base = await startThumbServer(async () => PHOTO);
    const lines: string[] = [];
    await get(base + encodeURIComponent(UID));
    diag.setDetailed(false);
    serverLogTick((line) => lines.push(line));
    expect(lines).toEqual([]);
    await get(base + encodeURIComponent(UID));
    diag.setDetailed(true);
    try {
      serverLogTick((line) => lines.push(line));
    } finally {
      diag.setDetailed(false);
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] \[sidecar\] \[thumbs\] open=0 oldest=0 served=1 missing=0 failed=0 dropped=0\n$/);
  });

  it("counts an answer the window stopped waiting for as dropped", async () => {
    takeServerStats();
    const base = await startThumbServer((_uid, gone) => new Promise((resolve) => gone.addEventListener("abort", () => resolve(null))));
    const target = new URL(base + encodeURIComponent(UID));
    const req = request({ hostname: target.hostname, port: target.port, path: target.pathname });
    req.on("error", () => {});
    req.end();
    await vi.waitFor(() => expect(takeServerStats().open).toBe(1));
    req.destroy();
    let dropped = 0;
    await vi.waitFor(() => {
      dropped += takeServerStats().dropped;
      expect(dropped).toBe(1);
    });
  });

  it("stops answering at lock", async () => {
    const base = await startThumbServer(source);
    await stopThumbServer();

    await expect(get(base + encodeURIComponent(UID))).rejects.toThrow();
  });
});

describe("listenInDynamicRange", () => {
  it("serves on a port in the dynamic range, above every port the browser blocks", async () => {
    const base = await startThumbServer(source);
    const port = Number(new URL(base).port);
    await stopThumbServer();

    expect(port).toBeGreaterThanOrEqual(49152);
    expect(port).toBeLessThanOrEqual(65535);
  });

  it("tries another port when the one picked is taken", async () => {
    const taken = createServer();
    await new Promise<void>((r) => taken.listen(0, "127.0.0.1", () => r()));
    const busy = (taken.address() as { port: number }).port;
    const free = createServer();
    const picks = [busy, 0];

    const port = await listenInDynamicRange(free, () => picks.shift()!);

    expect(port).not.toBe(busy);
    expect(port).toBeGreaterThan(0);
    await new Promise<void>((r) => free.close(() => r()));
    await new Promise<void>((r) => taken.close(() => r()));
  });

  it("gives up on an error other than a taken port", async () => {
    const server = createServer();

    await expect(listenInDynamicRange(server, () => 70000)).rejects.toThrow();
  });
});
