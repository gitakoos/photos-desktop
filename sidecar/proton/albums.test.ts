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

import { addPhotosToAlbum, listAlbumsForMount, photoAlbumUids } from "./albums.ts";

/** A stand-in for the photos client with `count` albums of two photos each. */
function photosWith(count: number) {
  const uids = Array.from({ length: count }, (_, i) => `v~album${i}`);
  let reads = 0;
  let listings = 0;
  return {
    reads: () => reads,
    listings: () => listings,
    client: {
      experimental: {
        iterateAlbumUids: async function* () {
          listings++;
          yield* uids;
        },
      },
      iterateNodes: async function* (asked: string[]) {
        for (const uid of asked) yield { uid, name: { ok: true, value: `Album ${uid.slice(7)}` } };
      },
      iterateAlbum: async function* (uid: string) {
        reads++;
        yield { nodeUid: `${uid}-a` };
        yield { nodeUid: `${uid}-b` };
      },
    },
  };
}

describe("the albums for the Explorer folder", () => {
  it("come a page at a time, with how many there are in all", async () => {
    const { client, reads } = photosWith(30);
    const first = await listAlbumsForMount(client, 0, 12);
    expect(first.total).toBe(30);
    expect(first.items.map((a) => a.uid)).toEqual(Array.from({ length: 12 }, (_, i) => `v~album${i}`));
    expect(first.items[3]).toEqual({ uid: "v~album3", name: "Album 3", uids: ["v~album3-a", "v~album3-b"] });
    expect(reads()).toBe(12);
    const last = await listAlbumsForMount(client, 24, 12);
    expect(last.items.map((a) => a.uid)).toEqual(Array.from({ length: 6 }, (_, i) => `v~album${24 + i}`));
    expect((await listAlbumsForMount(client, 36, 12)).items).toEqual([]);
  });

  it("lists the album uids once per fill, at its first page", async () => {
    const { client, listings } = photosWith(30);
    await listAlbumsForMount(client, 0, 12);
    await listAlbumsForMount(client, 12, 12);
    await listAlbumsForMount(client, 24, 12);
    expect(listings()).toBe(1);
    await listAlbumsForMount(client, 0, 12);
    expect(listings()).toBe(2);
  });
});

describe("the albums a photo is in", () => {
  it("lists each album uid once, in the order the node gives them", () => {
    const node = { photo: { albums: [{ nodeUid: "v~b" }, { nodeUid: "v~a" }, { nodeUid: "v~b" }] } };
    expect(photoAlbumUids(node)).toEqual(["v~b", "v~a"]);
  });

  it("is empty for a photo in no album or a node that is not a photo", () => {
    expect(photoAlbumUids({ photo: { albums: [] } })).toEqual([]);
    expect(photoAlbumUids({ type: "album" })).toEqual([]);
  });

  it("skips an entry without a uid", () => {
    expect(photoAlbumUids({ photo: { albums: [{ nodeUid: "" }, {}, { nodeUid: "v~c" }] } })).toEqual(["v~c"]);
  });
});

describe("adding photos to an album", () => {
  /** A photos client that answers each uid with the given result. */
  const answering = (answers: Record<string, { ok: boolean; error?: unknown }>) => ({
    addPhotosToAlbum: async function* (_album: string, uids: string[]) {
      for (const uid of uids) yield { uid, ...answers[uid] };
    },
  });

  it("answers a photo the album already holds as already there, not failed", async () => {
    const photos = answering({
      "v~a": { ok: true },
      "v~b": { ok: false, error: Object.assign(new Error("Photo already exists in the album."), { code: 2500 }) },
      "v~c": { ok: false, error: Object.assign(new Error("in it"), { name: "PhotoAlreadyInTargetError" }) },
      "v~d": { ok: false, error: Object.assign(new Error("Album is full"), { code: 2001 }) },
    });
    expect(await addPhotosToAlbum(photos, "v~album", ["v~a", "v~b", "v~c", "v~d"])).toEqual([
      { uid: "v~a", ok: true },
      { uid: "v~b", ok: false, already: true },
      { uid: "v~c", ok: false, already: true },
      { uid: "v~d", ok: false, error: "Album is full" },
    ]);
  });
});
