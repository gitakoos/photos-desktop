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
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { readHiddenCopy, writeHiddenCopy, hiddenFileDevice, hiddenFileName } from "./driveData.ts";
import { HiddenStore, isGoneOnDrive, linkOf } from "./hidden.ts";
import { clearDataKey, HIDDEN_FILE, initStore, setDataKey, storeDir, StoreLockedError, wipeCache } from "./store.ts";

const KEY = randomBytes(32);

beforeAll(() => {
  initStore(mkdtempSync(join(tmpdir(), "pfp-hidden-")));
  setDataKey(Buffer.from(KEY));
});

describe("hidden photos and albums", () => {
  it("keys every photo and album by its Drive link id, as the phone does", () => {
    expect(linkOf("vol==~link-a")).toBe("link-a");
    expect(linkOf("link-a")).toBe("link-a");
    const store = new HiddenStore(false);
    store.set("photos", ["vol~p1", "vol~p2"], true);
    expect(store.snapshot().photos.sort()).toEqual(["p1", "p2"]);
    const hidden = store.hiddenPhotoTest();
    expect(hidden("vol~p1")).toBe(true);
    expect(hidden("other~p1")).toBe(true);
    expect(hidden("vol~p3")).toBe(false);
  });

  it("hides an album's photos with it, and shows them again with it", () => {
    const store = new HiddenStore(false);
    store.set("albums", ["vol~a1"], true, 1, new Map([["vol~a1", ["vol~x", "vol~y"]]]));
    expect(store.snapshot()).toMatchObject({ albums: ["vol~a1"], albumPhotos: ["vol~x", "vol~y"] });
    expect(store.hiddenPhotoTest()("vol~x")).toBe(true);
    expect(store.isHiddenAlbum("vol~a1")).toBe(true);
    store.setMembers("vol~a1", ["vol~x", "vol~z"]);
    expect(store.hiddenPhotoTest()("vol~y")).toBe(false);
    expect(store.hiddenPhotoTest()("vol~z")).toBe(true);
    store.set("albums", ["vol~a1"], false, 2);
    expect(store.snapshot()).toMatchObject({ albums: [], albumPhotos: [] });
    expect(store.hiddenPhotoTest()("vol~z")).toBe(false);
  });

  it("hides a photo put into a hidden album at once, without a restart", () => {
    const store = new HiddenStore(false);
    store.set("albums", ["vol~a1"], true, 1, new Map([["vol~a1", ["vol~x"]]]));
    const v = store.version;
    store.addMembers("vol~a1", ["vol~new", "vol~x"]);
    expect(store.hiddenPhotoTest()("vol~new")).toBe(true);
    expect(store.snapshot().albumPhotos).toEqual(["vol~x", "vol~new"]);
    expect(store.version).toBe(v + 1);
    store.addMembers("vol~a2", ["vol~other"]);
    expect(store.hiddenPhotoTest()("vol~other")).toBe(false);
  });

  it("does not take in the photos of an album that is not hidden", () => {
    const store = new HiddenStore(false);
    store.setMembers("vol~a9", ["vol~x"]);
    expect(store.hiddenPhotoTest()("vol~x")).toBe(false);
  });

  it("keeps the list sealed across a restart, with when each changed", () => {
    const first = new HiddenStore(true);
    first.set("photos", ["vol~p1", "vol~p2"], true, 100);
    first.set("photos", ["vol~p2"], false, 200);
    first.set("albums", ["vol~a1"], true, 300, new Map([["vol~a1", ["vol~m"]]]));
    const second = new HiddenStore(true);
    expect(second.snapshot()).toMatchObject({ photos: ["p1"], albums: ["vol~a1"], albumPhotos: ["vol~m"] });
    wipeCache();
    expect(new HiddenStore(true).snapshot()).toMatchObject({ photos: [], albums: [] });
  });

  it("moves its version on every change, so the window knows to read it again", () => {
    const store = new HiddenStore(false);
    const v = store.version;
    store.set("photos", ["vol~p1"], true);
    expect(store.version).toBe(v + 1);
  });
});

describe("the hidden list on Drive", () => {
  const PHONE = "11111111-2222-3333-4444-555555555555";
  const PC = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

  it("is one file per device, JSON v1 with a link id, hidden or not, and a time per entry", () => {
    expect(hiddenFileName(PC)).toBe(`hidden-${PC}.pfphd`);
    expect(hiddenFileDevice(`hidden-${PC}.pfphd`)).toBe(PC);
    expect(hiddenFileDevice(`labels-${PC}.pfplb`)).toBeNull();
    const store = new HiddenStore(false);
    store.set("photos", ["vol~p1"], true, 10);
    store.set("photos", ["vol~p2"], true, 11);
    store.set("photos", ["vol~p2"], false, 12);
    store.set("albums", ["vol~a1"], true, 13);
    const json = JSON.parse(writeHiddenCopy(store.forDrive(PC, "PC", 99)).toString("utf8"));
    expect(json).toEqual({
      v: 1,
      d: PC,
      n: "PC",
      c: 99,
      p: [
        { k: "p1", h: true, t: 10 },
        { k: "p2", h: false, t: 12 },
      ],
      a: [{ k: "a1", h: true, t: 13 }],
    });
  });

  it("reads a copy defensively: no device keys, no entries without a state, a missing time as 0", () => {
    const plain = Buffer.from(
      JSON.stringify({ v: 1, d: PHONE, n: "Phone", c: 5, p: [{ k: "p1", h: true }, { k: "content://x", h: true, t: 1 }, { k: "p2" }], a: [] }),
    );
    expect(readHiddenCopy(plain).photos).toEqual([{ key: "p1", hidden: true, changedAt: 0 }]);
    expect(() => readHiddenCopy(Buffer.from(JSON.stringify({ v: 2, p: [], a: [] })))).toThrow();
  });

  it("takes in the later change to each photo and album, and leaves a later local one", () => {
    const pc = new HiddenStore(false);
    pc.set("photos", ["vol~mine"], true, 100);
    pc.set("photos", ["vol~both"], true, 100);
    const newAlbums = pc.takeIn({
      deviceId: PHONE,
      deviceLabel: "Phone",
      createdAt: 1,
      photos: [
        { key: "theirs", hidden: true, changedAt: 50 },
        { key: "both", hidden: false, changedAt: 200 },
        { key: "mine", hidden: false, changedAt: 50 },
      ],
      albums: [{ key: "album", hidden: true, changedAt: 60 }],
    });
    expect(newAlbums).toEqual(["album"]);
    const hidden = pc.hiddenPhotoTest();
    expect(hidden("vol~theirs")).toBe(true);
    expect(hidden("vol~both")).toBe(false);
    expect(hidden("vol~mine")).toBe(true);
    expect(pc.isHiddenAlbum("vol~album")).toBe(true);
    // The same copy again changes nothing.
    expect(pc.takeIn({ deviceId: PHONE, deviceLabel: "Phone", createdAt: 1, photos: [{ key: "theirs", hidden: true, changedAt: 50 }], albums: [] })).toBeNull();
  });

  it("brings two devices to the same list once each has taken in the other's copy through Drive", () => {
    const phone = new HiddenStore(false);
    const pc = new HiddenStore(false);
    phone.set("photos", ["v~a", "v~b"], true, 10);
    pc.set("photos", ["v~b"], false, 20);
    pc.set("photos", ["v~c"], true, 30);
    pc.set("albums", ["v~x"], true, 31);
    phone.set("albums", ["v~x"], false, 40);
    const through = (store: HiddenStore, id: string) => readHiddenCopy(writeHiddenCopy(store.forDrive(id, id, 1)));
    pc.takeIn(through(phone, PHONE));
    phone.takeIn(through(pc, PC));
    const sorted = (st: HiddenStore) => ({ ...st.snapshot(), photos: [...st.snapshot().photos].sort(), version: 0 });
    expect(sorted(phone)).toEqual(sorted(pc));
    expect(sorted(pc).photos).toEqual(["a", "c"]);
    expect(pc.isHiddenAlbum("v~x")).toBe(false);
  });
});

describe("a hidden album that is gone from Drive", () => {
  const hiddenAlbum = (members: string[]) => {
    const store = new HiddenStore(false);
    store.set("albums", ["vol~a1"], true, 10, new Map([["vol~a1", members]]));
    return store;
  };

  it("keeps its photos hidden one by one and leaves the hidden albums", () => {
    const store = hiddenAlbum(["vol~x", "vol~y"]);
    expect(store.albumGone("vol~a1", 20)).toBe(true);
    expect(store.snapshot()).toMatchObject({ photos: ["x", "y"], albums: [], albumPhotos: [] });
    expect(store.hiddenPhotoTest()("vol~x")).toBe(true);
    expect(store.isHiddenAlbum("vol~a1")).toBe(false);
  });

  it("goes to Drive as the album shown again and its photos hidden, at the time it was found gone", () => {
    const store = hiddenAlbum(["vol~x"]);
    store.albumGone("vol~a1", 20);
    const copy = store.forDrive("pc", "PC", 1);
    expect(copy.photos).toEqual([{ key: "x", hidden: true, changedAt: 20 }]);
    expect(copy.albums).toEqual([{ key: "a1", hidden: false, changedAt: 20 }]);
  });

  it("keeps the earlier time of a photo that was already hidden on its own", () => {
    const store = hiddenAlbum(["vol~x", "vol~y"]);
    store.set("photos", ["vol~x"], true, 5);
    store.albumGone("vol~a1", 20);
    expect(store.forDrive("pc", "PC", 1).photos).toEqual([
      { key: "x", hidden: true, changedAt: 5 },
      { key: "y", hidden: true, changedAt: 20 },
    ]);
  });

  it("does not hide again the photos deleted with the album", () => {
    const store = hiddenAlbum(["vol~kept", "vol~deleted"]);
    store.albumGone("vol~a1", 20, (uid) => uid === "vol~deleted");
    expect(store.snapshot()).toMatchObject({ photos: ["kept"], albums: [] });
  });

  it("drops an album with no photos known, and stops reading it", () => {
    const store = new HiddenStore(false);
    store.takeIn({ deviceId: "phone", deviceLabel: "Phone", createdAt: 1, photos: [], albums: [{ key: "a1", hidden: true, changedAt: 10 }] });
    expect(store.albumGone("vol~a1", 20)).toBe(true);
    expect(store.snapshot()).toMatchObject({ photos: [], albums: [] });
    expect(store.hiddenAlbumUids()).toEqual([]);
  });

  it("changes nothing for an album that is not hidden", () => {
    const store = new HiddenStore(false);
    const v = store.version;
    expect(store.albumGone("vol~a1", 20)).toBe(false);
    expect(store.version).toBe(v);
  });

  it("lets a later show from another device win over the photo hidden for the gone album", () => {
    const store = hiddenAlbum(["vol~x"]);
    store.albumGone("vol~a1", 20);
    store.takeIn({ deviceId: "phone", deviceLabel: "Phone", createdAt: 1, photos: [{ key: "x", hidden: false, changedAt: 30 }], albums: [] });
    expect(store.hiddenPhotoTest()("vol~x")).toBe(false);
  });

  it("is not hidden again by an older copy that still lists the album as hidden", () => {
    const store = hiddenAlbum(["vol~x"]);
    store.albumGone("vol~a1", 20);
    const newAlbums = store.takeIn({ deviceId: "phone", deviceLabel: "Phone", createdAt: 1, photos: [], albums: [{ key: "a1", hidden: true, changedAt: 10 }] });
    expect(newAlbums).toBeNull();
    expect(store.isHiddenAlbum("vol~a1")).toBe(false);
  });

  it("counts only Drive's own not-found as gone", () => {
    expect(isGoneOnDrive(Object.assign(new Error("gone"), { name: "NotFoundAPIError", code: 2501 }))).toBe(true);
    expect(isGoneOnDrive(Object.assign(new Error("gone"), { name: "ValidationError", code: 2501 }))).toBe(true);
    expect(isGoneOnDrive(Object.assign(new Error("refused"), { name: "ValidationError", code: 2011 }))).toBe(false);
    expect(isGoneOnDrive(Object.assign(new Error("slow"), { name: "StallError", stalled: true }))).toBe(false);
    expect(isGoneOnDrive(Object.assign(new Error("fetch failed"), { name: "ConnectionError" }))).toBe(false);
    expect(isGoneOnDrive(Object.assign(new Error("busy"), { name: "ServerError", status: 503 }))).toBe(false);
    expect(isGoneOnDrive(new Error("Failed to decrypt"))).toBe(false);
    expect(isGoneOnDrive(undefined)).toBe(false);
  });
});

// The app locked with the window in the tray while the window still asked for the list every ten
// seconds: the locked read took the file for a torn one, deleted it, and kept an empty list.
describe("the hidden list across a lock", () => {
  const path = () => join(storeDir(), HIDDEN_FILE);

  it("answers locked while the store is, keeps the file, and reads it whole after the unlock", () => {
    const store = new HiddenStore();
    store.set("photos", ["vol~p1", "vol~p2"], true, 5);
    store.set("albums", ["vol~a1"], true, 6, new Map([["vol~a1", ["vol~x"]]]));
    const sealed = readFileSync(path());

    store.unload();
    clearDataKey();
    expect(() => store.snapshot()).toThrow(StoreLockedError);
    expect(() => store.hiddenPhotoTest()).toThrow(StoreLockedError);
    expect(existsSync(path())).toBe(true);
    expect(readFileSync(path()).equals(sealed)).toBe(true);

    setDataKey(Buffer.from(KEY));
    expect(store.snapshot()).toMatchObject({ photos: ["p1", "p2"], albums: ["vol~a1"], albumPhotos: ["vol~x"] });
  });

  it("refuses a change while locked rather than writing a shorter list", () => {
    const store = new HiddenStore();
    store.set("photos", ["vol~q1"], true, 5);
    const sealed = readFileSync(path());

    store.unload();
    clearDataKey();
    expect(() => store.set("photos", ["vol~q2"], true, 6)).toThrow(StoreLockedError);
    expect(() => store.takeIn({ deviceId: "d", deviceLabel: "phone", createdAt: 1, photos: [{ key: "q3", hidden: true, changedAt: 7 }], albums: [] })).toThrow(StoreLockedError);
    expect(() => store.forDrive("id", "pc", 1)).toThrow(StoreLockedError);
    expect(readFileSync(path()).equals(sealed)).toBe(true);

    setDataKey(Buffer.from(KEY));
    expect(store.snapshot().photos).toContain("q1");
  });

  it("starts over only from a file the right key does not open, which it keeps aside", async () => {
    const { readdirSync, writeFileSync } = await import("node:fs");
    const store = new HiddenStore();
    store.set("photos", ["vol~r1"], true, 5);
    writeFileSync(path(), randomBytes(80));
    store.unload();
    expect(store.snapshot().photos).toEqual([]);
    expect(readdirSync(storeDir()).some((n) => n.startsWith(`${HIDDEN_FILE}.unreadable-`))).toBe(true);
  });
});
