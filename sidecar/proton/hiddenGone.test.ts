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
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { hiddenStore } from "./hidden.ts";
import { ProtonSession } from "./session.ts";
import { initStore, setDataKey, wipeCache } from "./store.ts";

beforeAll(() => {
  initStore(mkdtempSync(join(tmpdir(), "pfp-hidden-gone-")));
  setDataKey(randomBytes(32));
});

beforeEach(() => {
  wipeCache();
  hiddenStore.unload();
});

const notFound = () => Object.assign(new Error("Item does not exist"), { name: "NotFoundAPIError", code: 2501 });
const stall = () => Object.assign(new Error("no answer"), { name: "StallError", stalled: true });
const refused = () => Object.assign(new Error("No permission"), { name: "ValidationError", code: 2011 });
const stranded = (uids: string[]) =>
  Object.assign(new Error("Album contains photos not in timeline"), { name: "ValidationError", photosOnlyInAlbumNodeUids: uids });

/** Albums on volume `vol` by uid, each with its photos; `failRead` makes reading one album fail instead. */
function drive(albums: Record<string, string[]>, options: { failRead?: Record<string, () => Error>; sharedWithMe?: string[] } = {}) {
  const deletes: { uid: string; options: object }[] = [];
  const photos: any = {
    iterateAlbum: async function* (uid: string) {
      const fail = options.failRead?.[uid];
      if (fail) throw fail();
      if (!(uid in albums)) throw notFound();
      for (const nodeUid of albums[uid]) yield { nodeUid };
    },
    iterateSharedWithMeNodeUids: async function* () {
      yield* options.sharedWithMe ?? [];
    },
    deleteAlbum: async (uid: string, opts: object) => {
      deletes.push({ uid, options: opts });
      delete albums[uid];
    },
  };
  const session = new ProtonSession() as any;
  session.photos = photos;
  return { session, photos, albums, deletes };
}

const hideAlbum = (uid: string, members: string[]) => hiddenStore.set("albums", [uid], true, 1, new Map([[uid, members]]));

describe("a hidden album deleted on another device", () => {
  it("leaves the hidden albums and keeps its photos hidden one by one", async () => {
    hideAlbum("vol~a1", ["vol~x", "vol~y"]);
    const { session } = drive({});

    const state = await session.hiddenRefresh();

    expect(state).toMatchObject({ photos: ["x", "y"], albums: [], albumPhotos: [] });
  });

  it("stays hidden when reading it stalls, is refused or fails to decrypt", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    hideAlbum("vol~a2", ["vol~y"]);
    hideAlbum("vol~a3", ["vol~z"]);
    const { session } = drive(
      {},
      { failRead: { "vol~a1": stall, "vol~a2": refused, "vol~a3": () => new Error("Failed to decrypt") } },
    );

    const state = await session.hiddenRefresh();

    expect(state).toMatchObject({ photos: [], albums: ["vol~a1", "vol~a2", "vol~a3"] });
    expect(state.albumPhotos.sort()).toEqual(["vol~x", "vol~y", "vol~z"]);
  });

  it("stays hidden when it is an album shared with me, looked for in my own volume", async () => {
    hideAlbum("vol~a1", ["them~x"]);
    const { session } = drive({}, { sharedWithMe: ["them~a1"] });

    const state = await session.hiddenRefresh();

    expect(state).toMatchObject({ photos: [], albums: ["them~a1"] });
  });

  it("stays hidden when the shared list cannot be read to make sure", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    const { session, photos } = drive({});
    photos.iterateSharedWithMeNodeUids = async function* () {
      throw stall();
    };

    const state = await session.hiddenRefresh();

    expect(state).toMatchObject({ photos: [], albums: ["vol~a1"] });
  });
});

describe("deleting a hidden album here", () => {
  it("keeps the album's photos hidden one by one, photos added since included", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    const { session } = drive({ "vol~a1": ["vol~x", "vol~new"] });

    const outcome = await session.deleteAlbum("vol~a1", {});

    expect(outcome).toEqual({ status: "deleted" });
    expect(hiddenStore.snapshot()).toMatchObject({ photos: ["x", "new"], albums: [] });
  });

  it("keeps them hidden when the photos were saved to the timeline first", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    const { session, deletes } = drive({ "vol~a1": ["vol~x"] });

    await session.deleteAlbum("vol~a1", { saveToTimeline: true });

    expect(deletes).toEqual([{ uid: "vol~a1", options: { saveToTimeline: true } }]);
    expect(hiddenStore.snapshot()).toMatchObject({ photos: ["x"], albums: [] });
  });

  it("does not hide the photos deleted with it, and keeps the ones also on the timeline hidden", async () => {
    hideAlbum("vol~a1", ["vol~onlyHere", "vol~onTimeline"]);
    const { session, photos, deletes } = drive({ "vol~a1": ["vol~onlyHere", "vol~onTimeline"] });
    photos.deleteAlbum = async (uid: string, opts: { force?: boolean }) => {
      deletes.push({ uid, options: opts });
      if (!opts.force) throw stranded(["vol~onlyHere"]);
    };

    const outcome = await session.deleteAlbum("vol~a1", { force: true });

    expect(outcome).toEqual({ status: "deleted" });
    expect(deletes).toEqual([
      { uid: "vol~a1", options: {} },
      { uid: "vol~a1", options: { force: true } },
    ]);
    expect(hiddenStore.snapshot()).toMatchObject({ photos: ["onTimeline"], albums: [] });
  });

  it("takes an album already gone as deleted", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    const { session } = drive({});

    const outcome = await session.deleteAlbum("vol~a1", {});

    expect(outcome).toEqual({ status: "deleted" });
    expect(hiddenStore.snapshot()).toMatchObject({ photos: ["x"], albums: [] });
  });

  it("keeps the album hidden when the delete fails", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    const { session, photos } = drive({ "vol~a1": ["vol~x"] });
    photos.deleteAlbum = async () => {
      throw stall();
    };

    await expect(session.deleteAlbum("vol~a1", {})).rejects.toThrow("no answer");

    expect(hiddenStore.snapshot()).toMatchObject({ photos: [], albums: ["vol~a1"] });
  });

  it("keeps the album hidden when a photo it saves to the timeline is the one not found", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    const { session, photos } = drive({ "vol~a1": ["vol~x"] });
    photos.deleteAlbum = async () => {
      throw notFound();
    };

    await expect(session.deleteAlbum("vol~a1", { saveToTimeline: true })).rejects.toThrow("Item does not exist");

    expect(hiddenStore.snapshot()).toMatchObject({ photos: [], albums: ["vol~a1"] });
  });

  it("leaves the hidden list alone when the album asks first about photos found nowhere else", async () => {
    hideAlbum("vol~a1", ["vol~x"]);
    const { session, photos } = drive({ "vol~a1": ["vol~x"] });
    photos.deleteAlbum = async () => {
      throw stranded(["vol~x"]);
    };

    const outcome = await session.deleteAlbum("vol~a1", {});

    expect(outcome).toEqual({ status: "photosNotInTimeline", count: 1 });
    expect(hiddenStore.snapshot()).toMatchObject({ photos: [], albums: ["vol~a1"] });
  });
});
