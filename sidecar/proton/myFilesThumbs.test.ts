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

import { describe, expect, it } from "vitest";
import { ThumbnailType } from "@protontech/drive-sdk";

import { myFileThumbs, pictureUrl, thumbKey, type MyThumbDeps } from "./myFilesThumbs.ts";

type Fake = { uid: string; revision: string; mediaType?: string; thumb?: string };

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

/** A client over `files`, recording which uids and thumbnail sizes it is asked for. */
function fakeClient(files: Fake[]) {
  const asked: { uids: string[]; type: number }[] = [];
  return {
    asked,
    async *iterateNodes(uids: string[]) {
      for (const uid of uids) {
        const f = files.find((x) => x.uid === uid);
        if (!f) {
          yield { missingUid: uid };
          continue;
        }
        yield {
          uid,
          type: "file",
          mediaType: f.mediaType ?? "image/jpeg",
          activeRevision: { uid: f.revision, thumbnails: f.thumb ? [{ uid: `t-${uid}`, type: ThumbnailType.Type1 }] : [] },
        };
      }
    },
    async *iterateThumbnails(uids: string[], type: number) {
      asked.push({ uids, type });
      for (const uid of uids) {
        const f = files.find((x) => x.uid === uid);
        if (f?.thumb) yield { nodeUid: uid, ok: true, thumbnail: new Uint8Array(Buffer.from(f.thumb, "hex")) };
        else yield { nodeUid: uid, ok: false, error: "This item has no image preview" };
      }
    },
  };
}

function deps(
  client: ReturnType<typeof fakeClient>,
  disk = new Map<string, Buffer>(),
  local = new Map<string, Buffer>(),
  known = new Map<string, string>(),
) {
  const drawn: string[] = [];
  const lines: string[] = [];
  const d: MyThumbDeps = {
    client: () => client,
    cached: (uid, revision) => disk.get(thumbKey(uid, revision)) ?? null,
    keep: (uid, revision, bytes) => disk.set(thumbKey(uid, revision), bytes),
    local: (uid, revision) => local.get(`${uid}:${revision}`) ?? null,
    draw: (uid, revision, video) => drawn.push(`${uid}:${revision}:${video ? "video" : "photo"}`),
    known: (uid) => known.get(uid),
    log: (line) => lines.push(line),
    stallMs: 1000,
  };
  return { d, disk, drawn, lines };
}

describe("the small pictures of My files", () => {
  it("asks Drive for a picture its own node records list, though the node handed out leaves the list out", async () => {
    const client = fakeClient([{ uid: "vol~a", revision: "rev-1", thumb: "ffd8ffe0010203" }]);
    const listed = client.iterateNodes;
    const handedOut = Object.assign(client, {
      iterateNodes: async function* (uids: string[]) {
        for await (const n of listed(uids)) yield n.activeRevision ? { ...n, activeRevision: { uid: n.activeRevision.uid } } : n;
      },
      nodes: { access: { iterateNodes: listed } },
    });
    const { d, drawn } = deps(handedOut);

    const got = await myFileThumbs(d, ["vol~a"]);

    expect(got["vol~a"]).toBe(`data:image/jpeg;base64,${JPEG.toString("base64")}`);
    expect(client.asked).toEqual([{ uids: ["vol~a"], type: ThumbnailType.Type1 }]);
    expect(drawn).toEqual([]);
  });

  it("answers Drive's small picture by node uid as a JPEG data URL and keeps it under the file's revision", async () => {
    const client = fakeClient([{ uid: "vol~a", revision: "rev-1", thumb: "ffd8ffe0010203" }]);
    const { d, disk } = deps(client);

    const got = await myFileThumbs(d, ["vol~a"]);

    expect(got).toEqual({ "vol~a": `data:image/jpeg;base64,${JPEG.toString("base64")}` });
    expect(client.asked).toEqual([{ uids: ["vol~a"], type: ThumbnailType.Type1 }]);
    expect([...disk.keys()]).toEqual(["myfiles:vol~a:rev-1"]);
  });

  it("serves a picture kept on disk without asking Drive", async () => {
    const client = fakeClient([{ uid: "vol~a", revision: "rev-1", thumb: "ffd8ffe0010203" }]);
    const { d } = deps(client, new Map([["myfiles:vol~a:rev-1", JPEG]]));

    const got = await myFileThumbs(d, ["vol~a"]);

    expect(got["vol~a"]).toBe(`data:image/jpeg;base64,${JPEG.toString("base64")}`);
    expect(client.asked).toEqual([]);
  });

  it("serves a picture kept for the revision the listing knows without reading the file on Drive", async () => {
    const client = fakeClient([]);
    client.iterateNodes = async function* () {
      throw new Error("not asked");
    };
    const { d } = deps(client, new Map(), new Map([["vol~p:rev-p", JPEG]]), new Map([["vol~p", "rev-p"]]));

    const got = await myFileThumbs(d, ["vol~p"]);

    expect(got["vol~p"]).toBe(`data:image/jpeg;base64,${JPEG.toString("base64")}`);
  });

  it("asks Drive again once the file has a new revision", async () => {
    const client = fakeClient([{ uid: "vol~a", revision: "rev-2", thumb: "ffd8ffe0010203" }]);
    const { d, disk } = deps(client, new Map([["myfiles:vol~a:rev-1", Buffer.from("old")]]));

    await myFileThumbs(d, ["vol~a"]);

    expect(client.asked).toHaveLength(1);
    expect(disk.has("myfiles:vol~a:rev-2")).toBe(true);
  });

  it("draws a file Drive keeps no picture of here, a video as a video, and answers nothing for it yet", async () => {
    const client = fakeClient([
      { uid: "vol~p", revision: "rev-p" },
      { uid: "vol~v", revision: "rev-v", mediaType: "video/mp4" },
    ]);
    const { d, drawn, lines } = deps(client);

    const got = await myFileThumbs(d, ["vol~p", "vol~v"]);

    expect(got).toEqual({});
    expect(drawn).toEqual(["vol~p:rev-p:photo", "vol~v:rev-v:video"]);
    expect(client.asked).toEqual([]);
    expect(lines).toEqual(["[myfiles] thumbnails asked=2 got=0 none: 2x none on Drive, drawn here\n"]);
  });

  it("draws nothing here of a file that is not a photo or a video, such as a PDF", async () => {
    const client = fakeClient([{ uid: "vol~d", revision: "rev-d", mediaType: "application/pdf" }]);
    const { d, drawn } = deps(client);
    d.drawable = (node) => /^(image|video)\//.test(node.mediaType);

    const got = await myFileThumbs(d, ["vol~d"]);

    expect(got).toEqual({});
    expect(drawn).toEqual([]);
  });

  it("serves a picture the window drew of a PDF, kept under its revision", async () => {
    const client = fakeClient([{ uid: "vol~d", revision: "rev-d", mediaType: "application/pdf" }]);
    const { d } = deps(client, new Map(), new Map([["vol~d:rev-d", JPEG]]));
    d.drawable = () => false;

    const got = await myFileThumbs(d, ["vol~d"]);

    expect(got["vol~d"]).toBe(`data:image/jpeg;base64,${JPEG.toString("base64")}`);
  });

  it("serves the picture made here of the current revision without drawing it again", async () => {
    const client = fakeClient([{ uid: "vol~p", revision: "rev-p" }]);
    const { d, drawn } = deps(client, new Map(), new Map([["vol~p:rev-p", JPEG]]));

    const got = await myFileThumbs(d, ["vol~p"]);

    expect(got["vol~p"]).toBe(`data:image/jpeg;base64,${JPEG.toString("base64")}`);
    expect(drawn).toEqual([]);
  });

  it("counts a file Drive no longer has without drawing it", async () => {
    const { d, drawn, lines } = deps(fakeClient([]));

    const got = await myFileThumbs(d, ["vol~gone"]);

    expect(got).toEqual({});
    expect(drawn).toEqual([]);
    expect(lines).toEqual(["[myfiles] thumbnails asked=1 got=0 none: 1x not found\n"]);
  });

  it("answers nothing when the files cannot be read", async () => {
    const client = fakeClient([]);
    client.iterateNodes = async function* () {
      throw new TypeError("offline");
    };
    const { d, lines } = deps(client);

    expect(await myFileThumbs(d, ["vol~a"])).toEqual({});
    expect(lines).toEqual(["[myfiles] thumbnails failed: TypeError\n"]);
  });
});

describe("a picture as the window shows it", () => {
  it("names a WebP and a PNG by what they are", () => {
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);

    expect(pictureUrl(webp).startsWith("data:image/webp;base64,")).toBe(true);
    expect(pictureUrl(png).startsWith("data:image/png;base64,")).toBe(true);
  });
});
