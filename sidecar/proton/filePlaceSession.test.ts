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

/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@protontech/drive-sdk/dist/protonDrivePhotosClient.js", () => ({ ProtonDrivePhotosClient: class {} }));
const host = vi.hoisted(() => ({ power: { saving: false, metered: false } }));
vi.mock("./hostCall.ts", () => ({
  hostCall: async (method: string) => {
    if (method !== "powerState") throw new Error("no host");
    return host.power;
  },
}));

import { embedGps } from "./embedGps.ts";
import { ProtonSession } from "./session.ts";
import { initStore, metaPut, placeGet, placePut, setDataKey } from "./store.ts";

const SCAN = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 0x11, 0x22, 0x33, 0x44, 0xff, 0xd9]);
const LISBON = embedGps(Buffer.concat([Buffer.from([0xff, 0xd8]), SCAN]), { lat: 38.7223, lon: -9.1393 })!;

/** What a checked ranged read finds on the SDK's downloader, for a file of one block of `size` bytes whose signed list checks out. */
function signedInRanges(size: number) {
  return {
    revision: { uid: "rev-one-block", claimedBlockSizes: [size] },
    nodeKey: { key: "node key" },
    apiService: {
      async *iterateRevisionBlocks() {
        yield { type: "manifestSignature", armoredManifestSignature: "signature" };
        yield { type: "block", index: 1, base64sha256Hash: "AA==" };
      },
      getRevisionBlockToken: async () => ({}),
    },
    cryptoService: { verifyManifest: async () => {} },
    downloadBlockData: async () => new Uint8Array(),
  };
}

/** A photos client whose files read in ranges, every one of them the Lisbon JPEG; `nodes` are what Drive lists. */
function client(nodes: any[] = []) {
  const opened: string[] = [];
  return {
    opened,
    async *iterateNodes() {
      yield* nodes;
    },
    async getFileDownloader(uid: string) {
      opened.push(uid);
      let at = 0;
      return {
        ...signedInRanges(LISBON.length),
        getClaimedSizeInBytes: () => LISBON.length,
        getSeekableStream: () => ({
          seek: async (position: number) => void (at = position),
          read: async (count: number) => {
            const value = new Uint8Array(LISBON.subarray(at, at + count));
            at += value.byteLength;
            return { value, done: at >= LISBON.length };
          },
        }),
      };
    },
  };
}

function session(photos: ReturnType<typeof client>): ProtonSession {
  const s = new ProtonSession();
  (s as any).photos = photos;
  return s;
}

beforeEach(() => {
  host.power = { saving: false, metered: false };
  setDataKey(randomBytes(32));
  initStore(mkdtempSync(join(tmpdir(), "pfp-file-place-")));
});

describe("the map's places", () => {
  it("come from Drive's record first, without reading the file", async () => {
    metaPut("uid-A", { name: "a.jpg", mediaType: "image/jpeg", geo: [47.5, 19.04] });
    const photos = client();
    const answer = await session(photos).getLocations(["uid-A"]);
    expect(answer.points).toEqual([{ uid: "uid-A", lat: 47.5, lon: 19.04 }]);
    expect(answer.pending).toEqual([]);
    expect(photos.opened).toEqual([]);
  });

  it("name a photo whose record has no place as pending, then answer with what its file says", async () => {
    metaPut("uid-B", { name: "b.jpg", mediaType: "image/jpeg", geo: null });
    const photos = client();
    const s = session(photos);
    const first = await s.getLocations(["uid-B"]);
    expect(first).toEqual({ points: [], read: 0, pending: ["uid-B"] });
    await vi.waitFor(() => expect(placeGet("uid-B")).not.toBeNull());
    const again = await s.getLocations(["uid-B"]);
    expect(again.pending).toEqual([]);
    expect(again.points[0]!.lat).toBeCloseTo(38.7223, 4);
    expect(again.points[0]!.lon).toBeCloseTo(-9.1393, 4);
    expect(photos.opened).toEqual(["uid-B"]);
  });

  it("read the file of a photo first listed from Drive with no place in its record", async () => {
    const photos = client([{ uid: "uid-E", name: { ok: true, value: "e.jpg" }, mediaType: "image/jpeg", activeRevision: { claimedAdditionalMetadata: {} } }]);
    const s = session(photos);
    expect(await s.getLocations(["uid-E"])).toEqual({ points: [], read: 1, pending: ["uid-E"] });
    await vi.waitFor(() => expect(placeGet("uid-E")).not.toBeNull());
    expect(placeGet("uid-E")!.geo![0]).toBeCloseTo(38.7223, 4);
  });

  it("do not read a file again once it was found to say nowhere", async () => {
    metaPut("uid-C", { name: "c.png", mediaType: "image/png", geo: null });
    const photos = client();
    const s = session(photos);
    placePut("uid-C", null);
    expect(await s.getLocations(["uid-C"])).toEqual({ points: [], read: 0, pending: [] });
    expect(photos.opened).toEqual([]);
  });
});

describe("the viewer's place from the file", () => {
  it("is working until the file is read, then the place it records", async () => {
    metaPut("uid-D", { name: "d.jpg", mediaType: "image/jpeg", geo: null });
    const s = session(client());
    expect(s.filePlace("uid-D")).toEqual({ state: "working" });
    await vi.waitFor(() => expect(s.filePlace("uid-D").state).toBe("done"));
    const done = s.filePlace("uid-D") as { state: "done"; place: { lat: number; lon: number } };
    expect(done.place.lat).toBeCloseTo(38.7223, 4);
  });

  it("is held, downloading nothing, on a metered connection", async () => {
    host.power = { saving: false, metered: true };
    metaPut("uid-F", { name: "f.jpg", mediaType: "image/jpeg", geo: null });
    const photos = client();
    const s = session(photos);
    expect(s.filePlace("uid-F")).toEqual({ state: "working" });
    await vi.waitFor(() => expect(s.filePlace("uid-F")).toEqual({ state: "held" }));
    expect(photos.opened).toEqual([]);
    expect(placeGet("uid-F")).toBeNull();
  });

  it("is held, downloading nothing, while the computer saves power", async () => {
    host.power = { saving: true, metered: false };
    metaPut("uid-G", { name: "g.jpg", mediaType: "image/jpeg", geo: null });
    const photos = client();
    const s = session(photos);
    s.filePlace("uid-G");
    await vi.waitFor(() => expect(s.filePlace("uid-G")).toEqual({ state: "held" }));
    expect(photos.opened).toEqual([]);
  });
});
