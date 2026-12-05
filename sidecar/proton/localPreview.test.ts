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

import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@protontech/drive-sdk/dist/protonDrivePhotosClient.js", () => ({ ProtonDrivePhotosClient: class {} }));

import { setHostWriter } from "./hostCall.ts";
import { FrameTool, type ToolRun } from "./scanFrames.ts";
import { ProtonSession } from "./session.ts";
import { initStore, localPreviewGet, localPreviewHas, localPreviewPut, setDataKey } from "./store.ts";

type Answer = { ok: true; thumbnail: Uint8Array } | { ok: false; error: unknown };

/** One photo as the fake Drive holds it: its current revision, its original, and its previews (large, small). */
type Photo = { revision: string; mediaType: string; original?: Buffer; previews?: [Answer, Answer] };

const noPreview: Answer = { ok: false, error: "This item has no image preview" };
const dropped: Answer = { ok: false, error: "fetch failed" };
const driveOwn = (bytes: Buffer): Answer => ({ ok: true, thumbnail: new Uint8Array(bytes) });

function fakePhotos(library: Record<string, Photo>) {
  return {
    async *iterateNodes(uids: string[]) {
      for (const uid of uids) {
        const photo = library[uid];
        yield { uid, mediaType: photo.mediaType, name: { ok: true, value: "x" }, activeRevision: { uid: photo.revision } };
      }
    },
    async getFileDownloader(uid: string) {
      const original = library[uid].original ?? Buffer.alloc(0);
      return {
        getClaimedSizeInBytes: () => original.length,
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
      for (const uid of uids) yield { nodeUid: uid, ...(library[uid].previews ?? [noPreview, noPreview])[type === 2 ? 0 : 1] };
    },
  };
}

/** A session signed in to `library`, or open on the photos kept offline when there is none. */
function sessionOn(library: Record<string, Photo> | null) {
  const session = new ProtonSession();
  (session as any).photos = library ? fakePhotos(library) : null;
  return session;
}

const gridThumbnail = (session: ProtonSession, uid: string): Promise<Buffer | null> =>
  (session as any).thumbnailFor(uid, new AbortController().signal);
const largePreview = (session: ProtonSession, uid: string): Promise<Buffer | null> => (session as any).previewBytes(uid);

const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#808080" } }).jpeg().toBuffer();

let staging = "";
const stagingBefore = process.env.PFP_VEDIT_DIR;
beforeAll(() => {
  staging = mkdtempSync(join(tmpdir(), "pfp-localpreview-"));
  process.env.PFP_VEDIT_DIR = join(staging, "pfp-vedit");
  mkdirSync(process.env.PFP_VEDIT_DIR);
});
afterAll(() => {
  if (stagingBefore === undefined) delete process.env.PFP_VEDIT_DIR;
  else process.env.PFP_VEDIT_DIR = stagingBefore;
  rmSync(staging, { recursive: true, force: true });
});
beforeEach(() => {
  initStore(mkdtempSync(join(staging, "store-")));
  setDataKey(randomBytes(32));
});
afterEach(() => setHostWriter(null));

describe("the preview kept of a photo Drive has none of", () => {
  it("is made when the scan draws a video's frame, a grid thumbnail and a large preview under the revision", async () => {
    const frame = await picture(1200, 800);
    const ffmpeg: ToolRun = async () => frame;
    const library = { "vol~v": { revision: "rev-1", mediaType: "video/mp4", original: Buffer.from("video") } };
    const session = sessionOn(library);
    (session as any).frameTool = new FrameTool("ffmpeg", ffmpeg);

    for await (const _ of (session as any).scanPictures(fakePhotos(library), ["vol~v"]));

    expect((await sharp(localPreviewGet("vol~v", 1, "rev-1")!).metadata()).width).toBe(512);
    expect((await sharp(localPreviewGet("vol~v", 2, "rev-1")!).metadata()).width).toBe(1200);
  });

  it("tells the window to ask for that photo's pictures again once it is made", async () => {
    const notices: unknown[] = [];
    setHostWriter((line) => notices.push(JSON.parse(line)));
    const ffmpeg: ToolRun = async () => await picture(64, 48);
    const library = { "vol~v": { revision: "rev-1", mediaType: "video/mp4", original: Buffer.from("video") } };
    const session = sessionOn(library);
    (session as any).frameTool = new FrameTool("ffmpeg", ffmpeg);

    for await (const _ of (session as any).scanPictures(fakePhotos(library), ["vol~v"]));

    expect(notices).toEqual([{ notice: "previewsKept", uids: ["vol~v"] }]);
  });

  it("is not made, and nothing is told, when the scan draws no frame", async () => {
    const notices: unknown[] = [];
    setHostWriter((line) => notices.push(JSON.parse(line)));
    const ffmpeg: ToolRun = async (_command, args) => (args.includes("lavfi") ? await picture(8, 8) : null);
    const library = { "vol~v": { revision: "rev-1", mediaType: "video/mp4", original: Buffer.from("video") } };
    const session = sessionOn(library);
    (session as any).frameTool = new FrameTool("ffmpeg", ffmpeg);

    for await (const _ of (session as any).scanPictures(fakePhotos(library), ["vol~v"]));

    expect(localPreviewHas("vol~v", 1)).toBe(false);
    expect(notices).toEqual([]);
  });

  it("is the grid thumbnail when Drive answers it has none", async () => {
    const own = await picture(16, 8);
    localPreviewPut("vol~v", 1, "rev-1", own);
    const session = sessionOn({ "vol~v": { revision: "rev-1", mediaType: "video/mp4" } });

    expect((await gridThumbnail(session, "vol~v"))?.equals(own)).toBe(true);
  });

  it("is the large preview a face cover is cut from when Drive answers it has none", async () => {
    const own = await picture(16, 8);
    localPreviewPut("vol~v", 2, "rev-1", own);
    const session = sessionOn({ "vol~v": { revision: "rev-1", mediaType: "video/mp4" } });

    expect((await largePreview(session, "vol~v"))?.equals(own)).toBe(true);
  });

  it("is what a person's circle is cut from when Drive has no preview of the photo", async () => {
    localPreviewPut("vol~v", 2, "rev-1", await picture(400, 400));
    const session = sessionOn({ "vol~v": { revision: "rev-1", mediaType: "video/mp4" } });

    const cut: Buffer | null = await (session as any).faceCovers.get("vol~v", [0.25, 0.25, 0.75, 0.75], new AbortController().signal);

    expect((await sharp(cut!).metadata()).width).toBe(280);
  });

  it("is the grid thumbnail the window asks for over the request channel", async () => {
    const own = await picture(16, 8);
    localPreviewPut("vol~v", 1, "rev-1", own);
    const session = sessionOn({ "vol~v": { revision: "rev-1", mediaType: "video/mp4" } });

    const rows = await session.getThumbnails(["vol~v"]);

    expect(rows).toEqual([{ uid: "vol~v", dataUrl: `data:image/jpeg;base64,${own.toString("base64")}` }]);
  });

  it("gives way to Drive's own preview once Drive has one", async () => {
    const own = await picture(16, 8);
    const drive = await picture(8, 16);
    localPreviewPut("vol~v", 1, "rev-1", own);
    const session = sessionOn({ "vol~v": { revision: "rev-1", mediaType: "video/mp4", previews: [driveOwn(drive), driveOwn(drive)] } });

    expect((await gridThumbnail(session, "vol~v"))?.equals(drive)).toBe(true);
  });

  it("is not shown when Drive's answer failed on the connection", async () => {
    localPreviewPut("vol~v", 1, "rev-1", await picture(16, 8));
    const session = sessionOn({ "vol~v": { revision: "rev-1", mediaType: "video/mp4", previews: [dropped, dropped] } });

    expect(await gridThumbnail(session, "vol~v")).toBeNull();
  });

  it("is not shown once the photo has a new revision, and is dropped", async () => {
    localPreviewPut("vol~v", 1, "rev-1", await picture(16, 8));
    const session = sessionOn({ "vol~v": { revision: "rev-2", mediaType: "video/mp4" } });

    expect(await gridThumbnail(session, "vol~v")).toBeNull();
    expect(localPreviewHas("vol~v", 1)).toBe(false);
  });

  it("is the one kept while the app is open on the photos kept offline", async () => {
    const own = await picture(16, 8);
    localPreviewPut("vol~v", 1, "rev-1", own);
    const session = sessionOn(null);

    expect((await gridThumbnail(session, "vol~v"))?.equals(own)).toBe(true);
  });
});
