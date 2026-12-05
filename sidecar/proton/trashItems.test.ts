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
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { initStore, setDataKey, wipeCache } from "./store.ts";
import { forgetTrashItems, listTrashed, restorePhotos, trashThumbOf } from "./trash.ts";

beforeEach(() => {
  initStore(mkdtempSync(join(tmpdir(), "pfp-trash-")));
  setDataKey(randomBytes(32));
});

/** A trash of `uids`, counting the nodes it is asked to decrypt. */
function drive(uids: () => string[]) {
  const asked: string[] = [];
  return {
    asked,
    photos: {
      async *iterateTrashedNodeUids() {
        yield* uids();
      },
      async *iterateNodes(list: string[]) {
        for (const uid of list) {
          asked.push(uid);
          yield { uid, name: { ok: true, value: `${uid}.jpg` }, type: "photo", mediaType: "image/jpeg", photo: { captureTime: new Date(1_700_000_000_000 + Number(uid.slice(1)) * 1000), tags: [] } };
        }
      },
    },
  };
}

describe("reading the trash", () => {
  it("decrypts only the items new to it since the last read", async () => {
    let trash = ["a1", "a2", "a3"];
    const d = drive(() => trash);
    expect((await listTrashed(d.photos)).map((t) => t.uid)).toEqual(["a3", "a2", "a1"]);
    expect(d.asked).toHaveLength(3);
    trash = ["a1", "a2", "a3", "a4"];
    expect((await listTrashed(d.photos)).map((t) => t.uid)).toEqual(["a4", "a3", "a2", "a1"]);
    expect(d.asked).toHaveLength(4);
  });

  it("reads an item again once it has left the trash and come back", async () => {
    let trash = ["a1", "a2"];
    const d = drive(() => trash);
    await listTrashed(d.photos);
    trash = ["a2"];
    await listTrashed(d.photos);
    trash = ["a1", "a2"];
    await listTrashed(d.photos);
    expect(d.asked.filter((u) => u === "a1")).toHaveLength(2);
    expect(d.asked.filter((u) => u === "a2")).toHaveLength(1);
  });

  it("reads an item afresh once it was restored here, even trashed again before the next read", async () => {
    const d = drive(() => ["a1", "a2"]);
    const photos = {
      ...d.photos,
      async *restoreNodes(list: string[]) {
        for (const uid of list) yield { uid, ok: true };
      },
    };
    await listTrashed(photos);
    await restorePhotos(photos, ["a1"]);
    await listTrashed(photos);
    expect(d.asked.filter((u) => u === "a1")).toHaveLength(2);
    expect(d.asked.filter((u) => u === "a2")).toHaveLength(1);
  });

  it("does not keep again an item forgotten while a read was underway", async () => {
    const asked: string[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const photos = {
      async *iterateTrashedNodeUids() {
        yield* ["a1", "a2"];
      },
      async *iterateNodes(list: string[]) {
        for (const uid of list) {
          asked.push(uid);
          if (uid === "a2") await held;
          yield { uid, name: { ok: true, value: `${uid}.jpg` }, type: "photo", mediaType: "image/jpeg", photo: { captureTime: new Date(1_700_000_000_000), tags: [] } };
        }
      },
    };
    const reading = listTrashed(photos);
    await new Promise((r) => setTimeout(r, 0));
    forgetTrashItems(["a1"]);
    release();
    expect((await reading).map((t) => t.uid).sort()).toEqual(["a1", "a2"]);
    await listTrashed(photos);
    expect(asked).toEqual(["a1", "a2", "a1"]);
  });

  it("does not keep an item whose name would not decrypt", async () => {
    const asked: string[] = [];
    const photos = {
      async *iterateTrashedNodeUids() {
        yield "a1";
      },
      async *iterateNodes(list: string[]) {
        for (const uid of list) {
          asked.push(uid);
          yield { uid, name: { ok: false, error: "no key" }, type: "photo", mediaType: "image/jpeg", photo: { captureTime: new Date(), tags: [] } };
        }
      },
    };
    expect(await listTrashed(photos)).toHaveLength(1);
    await listTrashed(photos);
    expect(asked).toHaveLength(2);
  });

  it("keeps nothing past a wipe", async () => {
    const d = drive(() => ["a1"]);
    await listTrashed(d.photos);
    wipeCache();
    await listTrashed(d.photos);
    expect(d.asked).toHaveLength(2);
  });
});

describe("whether a trashed item has a thumbnail", () => {
  it("has one when its revision lists the grid's thumbnail", () => {
    expect(trashThumbOf({ type: "photo", activeRevision: { uid: "r", thumbnails: [{ uid: "t", type: 1 }] } })).toBe(true);
  });

  it("has none when its revision lists no thumbnail", () => {
    expect(trashThumbOf({ type: "photo", activeRevision: { uid: "r", thumbnails: [] } })).toBe(false);
  });

  it("has none when its revision lists only the large picture", () => {
    expect(trashThumbOf({ type: "photo", activeRevision: { uid: "r", thumbnails: [{ uid: "t", type: 2 }] } })).toBe(false);
  });

  it("is not known when its revision could not be read", () => {
    expect(trashThumbOf({ type: "photo", activeRevision: { ok: false, error: "no key" } })).toBeNull();
  });

  it("has none for an album", () => {
    expect(trashThumbOf({ type: "album" })).toBe(false);
  });

  it("is listed with the item", async () => {
    const photos = {
      async *iterateTrashedNodeUids() {
        yield "a1";
      },
      async *iterateNodes() {
        yield { uid: "a1", name: { ok: true, value: "a1.pdf" }, type: "photo", mediaType: "application/pdf", activeRevision: { uid: "r", thumbnails: [] }, photo: { captureTime: new Date(), tags: [] } };
      },
    };
    expect((await listTrashed(photos))[0].thumb).toBe(false);
  });
});

describe("a trashed photo the node records list no thumbnail for", () => {
  it("is listed as having none, though the node handed out leaves the list out", async () => {
    const photos = {
      async *iterateTrashedNodeUids() {
        yield* ["a1", "a2"];
      },
      async *iterateNodes(list: string[]) {
        for (const uid of list) yield { uid, name: { ok: true, value: `${uid}.jpg` }, type: "photo", mediaType: "image/jpeg", activeRevision: { uid: "r" }, photo: { captureTime: new Date(), tags: [] } };
      },
      nodes: {
        access: {
          async *iterateNodes(list: string[]) {
            for (const uid of list) yield { uid, type: "photo", activeRevision: { uid: "r", thumbnails: uid === "a1" ? [{ uid: "t", type: 1 }] : [] } };
          },
        },
      },
    };

    const listed = await listTrashed(photos);

    expect(Object.fromEntries(listed.map((i) => [i.uid, i.thumb]))).toEqual({ a1: true, a2: false });
  });
});

describe("a trashed photo whose thumbnail list the SDK's records no longer give", () => {
  const photosWith = (access: unknown) => ({
    async *iterateTrashedNodeUids() {
      yield* ["a1"];
    },
    async *iterateNodes(list: string[]) {
      for (const uid of list) yield { uid, name: { ok: true, value: `${uid}.jpg` }, type: "photo", mediaType: "image/jpeg", activeRevision: { uid: "r" }, photo: { captureTime: new Date(), tags: [] } };
    },
    nodes: { access },
  });

  it("is listed as not known when the records come in another shape", async () => {
    const photos = photosWith({
      async *iterateNodes(list: string[]) {
        for (const uid of list) yield { uid, type: "photo", revision: { thumbs: [1] } };
      },
    });

    const listed = await listTrashed(photos);

    expect(listed.map((i) => [i.uid, i.thumb])).toEqual([["a1", null]]);
  });

  it("is listed as not known when asking the records fails", async () => {
    const photos = photosWith({
      // eslint-disable-next-line require-yield
      async *iterateNodes() {
        throw new TypeError("changed");
      },
    });

    const listed = await listTrashed(photos);

    expect(listed.map((i) => [i.uid, i.thumb])).toEqual([["a1", null]]);
  });

  it("is listed as not known when the records cannot be reached", async () => {
    const listed = await listTrashed(photosWith({ nodes: "changed" }));

    expect(listed.map((i) => [i.uid, i.thumb])).toEqual([["a1", null]]);
  });

  it("is not asked about again at the next read once the records could not tell", async () => {
    let asks = 0;
    const photos = photosWith({
      async *iterateNodes(list: string[]) {
        asks++;
        for (const uid of list) yield { uid, type: "photo" };
      },
    });
    await listTrashed(photos);

    await listTrashed(photos);

    expect(asks).toBe(1);
  });
});

describe("a trashed photo kept before its thumbnail list was read", () => {
  it("gets the list on the next read, without being read whole again", async () => {
    const d = drive(() => ["a1"]);
    await listTrashed(d.photos);
    const withList = {
      ...d.photos,
      nodes: {
        access: {
          async *iterateNodes(list: string[]) {
            for (const uid of list) yield { uid, type: "photo", activeRevision: { uid: "r", thumbnails: [] } };
          },
        },
      },
    };

    const listed = await listTrashed(withList);

    expect(listed[0].thumb).toBe(false);
    expect(d.asked).toEqual(["a1"]);
  });
});
