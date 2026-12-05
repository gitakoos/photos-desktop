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

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@protontech/drive-sdk/dist/protonDrivePhotosClient.js", () => ({ ProtonDrivePhotosClient: class {} }));

import { randomBytes } from "node:crypto";

import { faceScanner } from "./faceScan.ts";
import { FrameTool, type ToolRun } from "./scanFrames.ts";
import { ProtonSession } from "./session.ts";
import { StallError } from "./stallGuard.ts";
import { initStore, metaPut, setDataKey } from "./store.ts";

type Answer = { ok: true; thumbnail: Uint8Array } | { ok: false; error: unknown } | "none";

/** How the fake Drive answers for one photo: its type, its original, and its previews by size. */
type Photo = {
  mediaType: string;
  original?: Buffer | Error;
  /** The size the download says the original has, when not its own. */
  claimed?: number;
  previews?: Answer[];
};

const httpError = (status: number) => Object.assign(new Error("refused"), { status });
const netError = (code: string) => Object.assign(new Error("network"), { code });
const preview = (bytes = Buffer.from([1, 2, 3])): Answer => ({ ok: true, thumbnail: bytes });
const failed = (error: unknown): Answer => ({ ok: false, error });

/**
 * An SDK client serving `library`; `thumbnailsThrow` makes every preview read of that size (2 large,
 * 1 small) throw its error after answering the photos before `after`. A preview
 * size not given is answered as the SDK answers a photo without one.
 */
function fakePhotos(library: Record<string, Photo>, thumbnailsThrow?: { type: number; error: unknown; after?: number }) {
  return {
    async *iterateNodes(uids: string[]) {
      for (const uid of uids) yield { uid, mediaType: library[uid].mediaType, name: { ok: true, value: "x" } };
    },
    async getFileDownloader(uid: string) {
      const original = library[uid].original;
      if (!original) throw httpError(404);
      if (original instanceof Error) throw original;
      return {
        getClaimedSizeInBytes: () => library[uid].claimed ?? original.length,
        downloadToStream: (sink: WritableStream<Uint8Array>) => ({
          completion: async () => {
            const writer = sink.getWriter();
            await writer.write(new Uint8Array(original));
            await writer.close();
          },
        }),
      };
    },
    async *iterateThumbnails(uids: string[], type: number) {
      for (const [i, uid] of uids.entries()) {
        if (thumbnailsThrow?.type === type && i >= (thumbnailsThrow.after ?? 0)) throw thumbnailsThrow.error;
        const answer = library[uid].previews?.[type === 2 ? 0 : 1] ?? failed("This item has no image preview");
        if (answer !== "none") yield { nodeUid: uid, ...answer };
      }
    },
  };
}

async function scan(
  library: Record<string, Photo>,
  thumbnailsThrow?: { type: number; error: unknown; after?: number },
  ffmpeg?: ToolRun,
) {
  const session = new ProtonSession();
  (session as any).frameTool = new FrameTool(ffmpeg ? "ffmpeg" : null, ffmpeg);
  const out: { uid: string; bytes: number | null; miss?: unknown }[] = [];
  for await (const got of (session as any).scanPictures(fakePhotos(library, thumbnailsThrow), Object.keys(library))) {
    out.push({ uid: got.uid, bytes: got.bytes ? got.bytes.length : null, ...(got.miss ? { miss: got.miss } : {}) });
  }
  return out;
}

const jpeg = () => sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } }).jpeg().toBuffer();

// The originals downloaded for a frame go into a staging folder of the test's own.
let staging = "";
const stagingBefore = process.env.PFP_VEDIT_DIR;
beforeAll(() => {
  staging = mkdtempSync(join(tmpdir(), "pfp-scanpictures-"));
  process.env.PFP_VEDIT_DIR = join(staging, "pfp-vedit");
  mkdirSync(process.env.PFP_VEDIT_DIR);
});
afterAll(() => {
  if (stagingBefore === undefined) delete process.env.PFP_VEDIT_DIR;
  else process.env.PFP_VEDIT_DIR = stagingBefore;
  rmSync(staging, { recursive: true, force: true });
});

describe("what the scan gets for each photo", () => {
  it("is the original when it downloads", async () => {
    const original = await jpeg();
    expect(await scan({ "vol~a": { mediaType: "image/jpeg", original } })).toEqual([{ uid: "vol~a", bytes: original.length }]);
  });

  it("is a miss that may pass when the original's download drops", async () => {
    const got = await scan({ "vol~a": { mediaType: "image/jpeg", original: netError("ETIMEDOUT"), previews: [preview()] } });
    expect(got).toEqual([{ uid: "vol~a", bytes: null, miss: { kind: "transient", cause: "timeout" } }]);
  });

  it("is the preview when the original is refused", async () => {
    const got = await scan({ "vol~a": { mediaType: "image/jpeg", original: httpError(422), previews: [preview()] } });
    expect(got).toEqual([{ uid: "vol~a", bytes: 3 }]);
  });

  it("is the original's miss when it is refused and there is no preview", async () => {
    const got = await scan({ "vol~a": { mediaType: "image/jpeg", original: httpError(422) } });
    expect(got).toEqual([{ uid: "vol~a", bytes: null, miss: { kind: "transient", cause: "other:http422" } }]);
  });

  it("is a miss that will not pass when the original is gone and there is no preview", async () => {
    const got = await scan({ "vol~a": { mediaType: "image/jpeg", original: httpError(410) } });
    expect(got).toEqual([{ uid: "vol~a", bytes: null, miss: { kind: "permanent", cause: "notFound" } }]);
  });

  it("is a miss that will not pass when an original does not decode and there is no preview", async () => {
    const got = await scan({ "vol~a": { mediaType: "image/jpeg", original: Buffer.from("not a picture") } });
    expect(got).toEqual([{ uid: "vol~a", bytes: null, miss: { kind: "permanent", cause: "undecodable" } }]);
  });

  it("is a video's small preview when it has no large one", async () => {
    const got = await scan({ "vol~v": { mediaType: "video/mp4", previews: [failed(httpError(404)), preview(Buffer.from([9]))] } });
    expect(got).toEqual([{ uid: "vol~v", bytes: 1 }]);
  });

  it("is a miss that may pass when a video's preview read fails for now", async () => {
    const got = await scan({ "vol~v": { mediaType: "video/mp4", previews: [failed(httpError(503))] } });
    expect(got).toEqual([{ uid: "vol~v", bytes: null, miss: { kind: "transient", cause: "server" } }]);
  });

  it("is a miss that may pass for every photo of a preview read that stalls", async () => {
    const got = await scan(
      { "vol~v": { mediaType: "video/mp4" }, "vol~w": { mediaType: "video/mp4" } },
      { type: 2, error: new StallError("iterateThumbnails", 1000) },
    );
    expect(got).toEqual([
      { uid: "vol~v", bytes: null, miss: { kind: "transient", cause: "timeout" } },
      { uid: "vol~w", bytes: null, miss: { kind: "transient", cause: "timeout" } },
    ]);
  });

  it("is a miss that may pass for a photo still due its small preview when that read stalls", async () => {
    const none = failed("This item has no image preview");
    const got = await scan(
      { "vol~v": { mediaType: "video/mp4", previews: [none] }, "vol~w": { mediaType: "video/mp4", previews: [none] } },
      { type: 1, error: new StallError("iterateThumbnails", 1000), after: 1 },
    );
    expect(got).toEqual([
      { uid: "vol~v", bytes: null, miss: { kind: "transient", cause: "metadata" } },
      { uid: "vol~w", bytes: null, miss: { kind: "transient", cause: "timeout" } },
    ]);
  });

  it("is a miss that may pass for a photo the preview read never answered", async () => {
    const got = await scan({ "vol~v": { mediaType: "video/mp4", previews: ["none"] } });
    expect(got).toEqual([{ uid: "vol~v", bytes: null, miss: { kind: "transient", cause: "metadata:unanswered" } }]);
  });

  it("is a frame the app's ffmpeg draws from a video's original when neither preview size exists", async () => {
    const none = failed("This item has no image preview");
    const frame = await jpeg();
    const ffmpeg: ToolRun = async () => frame;
    const got = await scan({ "vol~v": { mediaType: "video/mp4", original: Buffer.from("video"), previews: [none, none] } }, undefined, ffmpeg);
    expect(got).toEqual([{ uid: "vol~v", bytes: frame.length }]);
  });

  it("is a miss that will not pass for a video with no preview when no ffmpeg here can draw it", async () => {
    const none = failed("This item has no image preview");
    const got = await scan({ "vol~v": { mediaType: "video/mp4", original: Buffer.from("video"), previews: [none, none] } });
    expect(got).toEqual([{ uid: "vol~v", bytes: null, miss: { kind: "permanent", cause: "noPreview:noTool" } }]);
  });

  it("is a miss that will not pass for a video with no preview too large to download for a frame", async () => {
    const none = failed("This item has no image preview");
    const frame = await jpeg();
    const video = { mediaType: "video/mp4", original: Buffer.from("video"), claimed: 600 * 1024 * 1024, previews: [none, none] };
    const got = await scan({ "vol~v": video }, undefined, async () => frame);
    expect(got).toEqual([{ uid: "vol~v", bytes: null, miss: { kind: "permanent", cause: "noPreview:tooLarge" } }]);
  });

  it("is a miss that may pass for a video with no preview whose original's download drops", async () => {
    const none = failed("This item has no image preview");
    const frame = await jpeg();
    const video = { mediaType: "video/mp4", original: netError("ECONNRESET"), previews: [none, none] };
    const got = await scan({ "vol~v": video }, undefined, async () => frame);
    expect(got).toEqual([{ uid: "vol~v", bytes: null, miss: { kind: "transient", cause: "network" } }]);
  });

  it("is a miss that will not pass for a video with no preview ffmpeg draws no frame of", async () => {
    const none = failed("This item has no image preview");
    const frame = await jpeg();
    const ffmpeg: ToolRun = async (_command, args) => (args.includes("lavfi") ? frame : null);
    const got = await scan({ "vol~v": { mediaType: "video/mp4", original: Buffer.from("video"), previews: [none, none] } }, undefined, ffmpeg);
    expect(got).toEqual([{ uid: "vol~v", bytes: null, miss: { kind: "permanent", cause: "noPreview:noFrame" } }]);
  });

  it("is a miss that will not pass when the original is empty and there is no preview", async () => {
    const got = await scan({ "vol~a": { mediaType: "image/jpeg", original: Buffer.alloc(0) } });
    expect(got).toEqual([{ uid: "vol~a", bytes: null, miss: { kind: "permanent", cause: "empty" } }]);
  });

  it("is a miss that may pass when a preview's download drops, which the SDK gives as text", async () => {
    const got = await scan({ "vol~v": { mediaType: "video/mp4", previews: [failed("fetch failed")] } });
    expect(got).toEqual([{ uid: "vol~v", bytes: null, miss: { kind: "transient", cause: "network" } }]);
  });
});

describe("the list of the files the scan could not read", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A session whose scan could not read these files, and whose timeline last read had these photos. */
  function sessionWith(misses: { uid: string; state: "waiting" | "skipped"; cause: string }[], taken: Record<string, number>) {
    initStore(mkdtempSync(join(staging, "store-")));
    setDataKey(randomBytes(32));
    vi.spyOn(faceScanner, "missEntries").mockReturnValue(misses.map((m) => ({ ...m })));
    const session = new ProtonSession();
    (session as any).timelineRun = { items: Object.entries(taken).map(([uid, captureTime]) => ({ uid, captureTime, tags: [] })) };
    return session;
  }

  it("gives each file its name, when it was taken and whether it is a video, newest first", () => {
    const session = sessionWith(
      [
        { uid: "vol~old", state: "waiting", cause: "timeout" },
        { uid: "vol~new", state: "skipped", cause: "noPreview:noFrame" },
      ],
      { "vol~old": 1_000, "vol~new": 2_000 },
    );
    metaPut("vol~old", { name: "IMG_1.jpg", mediaType: "image/jpeg" });
    metaPut("vol~new", { name: "VID_2.mp4", mediaType: "video/mp4" });
    expect(session.scanMissList(0, 100)).toEqual({
      total: 2,
      entries: [
        { uid: "vol~new", state: "skipped", cause: "noPreview:noFrame", name: "VID_2.mp4", captureTime: 2_000, video: true },
        { uid: "vol~old", state: "waiting", cause: "timeout", name: "IMG_1.jpg", captureTime: 1_000, video: false },
      ],
    });
  });

  it("reads a page at a time, with the whole count", () => {
    const misses = ["vol~a", "vol~b", "vol~c"].map((uid) => ({ uid, state: "waiting" as const, cause: "timeout" }));
    const session = sessionWith(misses, { "vol~a": 3, "vol~b": 2, "vol~c": 1 });
    const page = session.scanMissList(1, 1);
    expect(page.total).toBe(3);
    expect(page.entries.map((e) => e.uid)).toEqual(["vol~b"]);
  });

  it("puts a file with no known date last, with no name when none is kept", () => {
    const session = sessionWith(
      [
        { uid: "vol~undated", state: "waiting", cause: "timeout" },
        { uid: "vol~dated", state: "waiting", cause: "timeout" },
      ],
      { "vol~dated": 5 },
    );
    const { entries } = session.scanMissList(0, 10);
    expect(entries.map((e) => [e.uid, e.captureTime, e.name])).toEqual([
      ["vol~dated", 5, null],
      ["vol~undated", null, null],
    ]);
  });
});
