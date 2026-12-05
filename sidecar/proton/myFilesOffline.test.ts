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

import type { MyFilesEntry } from "./myFilesBrowse.ts";
import { MyFilesOffline, OFFLINE_FOLDER, PIN_GONE, type OfflineDrive, type OfflineEntry } from "./myFilesOffline.ts";

type Node = OfflineEntry & { content?: string };

const folder = (uid: string, name: string, parentUid: string): Node => ({ uid, name, kind: "folder", isMedia: false, parentUid });
const file = (uid: string, name: string, parentUid: string, revisionUid: string, content: string): Node => ({
  uid,
  name,
  kind: "file",
  isMedia: false,
  parentUid,
  revisionUid,
  size: content.length,
  content,
});

/** A small My files: Trip with a photo and a Notes folder holding one text. */
function driveOf(nodes: Node[]) {
  const tree = new Map(nodes.map((n) => [n.uid, n]));
  let reachable = true;
  const entry = ({ content: _c, ...rest }: Node): OfflineEntry => rest;
  const drive: OfflineDrive = {
    async entry(uid) {
      if (!reachable) throw new Error("offline");
      const node = tree.get(uid);
      if (!node) throw new Error("NOT_FOUND");
      return entry(node);
    },
    async children(folderUid) {
      if (!reachable) throw new Error("offline");
      return [...tree.values()].filter((n) => n.parentUid === folderUid).map((n): MyFilesEntry => {
        const { parentUid: _p, ...rest } = entry(n);
        return rest;
      });
    },
    async download(uid, revisionUid, sink) {
      if (!reachable) throw new Error("offline");
      const node = tree.get(uid);
      if (!node || node.revisionUid !== revisionUid) throw new Error("CHANGED");
      await sink.write(Buffer.from(node.content ?? ""));
    },
  };
  return {
    drive,
    tree,
    goOffline: () => void (reachable = false),
  };
}

function blobsHolding() {
  const stored = new Map<string, string>();
  const described = new Map<string, string>();
  return {
    stored,
    described,
    blobs: {
      has: (uid: string) => stored.has(uid),
      remove: (uid: string) => void stored.delete(uid),
      describe: (uid: string, e: { name: string }) => void described.set(uid, e.name),
      open: (uid: string) => {
        const parts: Buffer[] = [];
        return {
          write: (chunk: Uint8Array) => void parts.push(Buffer.from(chunk)),
          finish: async () => {
            stored.set(uid, Buffer.concat(parts).toString("utf8"));
            return parts.length;
          },
          abort: async () => {},
        };
      },
    },
  };
}

const fileHolding = () => {
  let held: Buffer | null = null;
  return { read: () => held, write: (plain: Buffer) => void (held = plain) };
};

function setUp() {
  const world = driveOf([
    folder("trip", "Trip", "root"),
    file("photo", "beach.jpg", "trip", "r1", "beach bytes"),
    folder("notes", "Notes", "trip"),
    file("text", "list.txt", "notes", "r1", "milk"),
    file("other", "other.txt", "root", "r1", "not kept"),
  ]);
  const store = blobsHolding();
  const list = fileHolding();
  let drive: OfflineDrive | null = world.drive;
  const offline = new MyFilesOffline({ file: list, blobs: store.blobs, drive: () => drive });
  return { world, store, list, offline, cutDrive: () => void (drive = null) };
}

describe("My files kept offline", () => {
  it("keeps a pinned folder with everything under it", async () => {
    const { offline, store } = setUp();

    offline.pin(["trip"]);
    await offline.sync();

    expect([...store.stored.keys()].sort()).toEqual(["photo", "text"]);
    expect(store.stored.get("text")).toBe("milk");
    expect(offline.listing(OFFLINE_FOLDER).items.map((i) => i.uid)).toEqual(["trip"]);
  });

  it("tells the final count of a finished run once nothing runs", async () => {
    const { offline } = setUp();

    offline.pin(["trip"]);
    await offline.sync();

    expect(offline.status()).toMatchObject({ running: false, done: 2, total: 2, failed: 0 });
  });

  it("tells a failed file in the final count", async () => {
    const { offline, world } = setUp();
    const download = world.drive.download;
    world.drive.download = async (uid, revisionUid, sink, signal) => {
      if (uid === "photo") throw new Error("broken");
      return download(uid, revisionUid, sink, signal);
    };

    offline.pin(["trip"]);
    await offline.sync();

    expect(offline.status()).toMatchObject({ running: false, done: 2, total: 2, failed: 1 });
    expect(offline.listing("offline:trip").items.map((i) => i.uid)).toEqual(["notes", "photo"]);
    expect(offline.listing(OFFLINE_FOLDER).items.map((i) => i.offline)).toEqual([true]);
    expect(offline.listing("offline:trip").items.map((i) => i.offline)).toEqual([true, true]);
    expect(offline.listing("offline:notes").path.map((p) => p.uid)).toEqual(["", OFFLINE_FOLDER, "offline:trip", "offline:notes"]);
    expect(offline.has("other")).toBe(false);
  });

  it("takes in a file added to a pinned folder later, and lets a removed one go", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["trip"]);
    await offline.sync();
    world.tree.set("new", file("new", "new.txt", "notes", "r1", "fresh"));
    world.tree.delete("photo");

    await offline.sync();

    expect(store.stored.get("new")).toBe("fresh");
    expect(store.stored.has("photo")).toBe(false);
    expect(offline.has("photo")).toBe(false);
  });

  it("replaces a kept copy with a newer revision's", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["text"]);
    await offline.sync();
    world.tree.set("text", file("text", "list.txt", "notes", "r2", "milk, eggs"));

    await offline.sync();

    expect(store.stored.get("text")).toBe("milk, eggs");
    expect(offline.kept("text")?.kept).toBe("r2");
  });

  it("gives every copy back once unpinned", async () => {
    const { offline, store } = setUp();
    offline.pin(["trip"]);
    await offline.sync();

    offline.unpin(["trip"]);

    expect(store.stored.size).toBe(0);
    expect(offline.listing(OFFLINE_FOLDER).items).toEqual([]);
    expect(offline.has("text")).toBe(false);
  });

  it("keeps a copy a second pin still holds", async () => {
    const { offline, store } = setUp();
    offline.pin(["trip", "text"]);
    await offline.sync();

    offline.unpin(["trip"]);

    expect([...store.stored.keys()]).toEqual(["text"]);
  });

  it("lists and opens what is kept with no network, and changes nothing on a sync", async () => {
    const { offline, store, list, cutDrive } = setUp();
    offline.pin(["trip"]);
    await offline.sync();
    cutDrive();
    const reopened = new MyFilesOffline({ file: list, blobs: store.blobs, drive: () => null });

    await reopened.sync();

    expect(reopened.listing("offline:notes").items.map((i) => i.name)).toEqual(["list.txt"]);
    expect(reopened.kept("text")?.kept).toBe("r1");
    expect(store.stored.get("text")).toBe("milk");
  });

  it("keeps what it had when Drive stops answering mid-way", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["trip"]);
    await offline.sync();
    world.goOffline();

    await offline.sync();

    expect([...store.stored.keys()].sort()).toEqual(["photo", "text"]);
    expect(offline.listing("offline:trip").items).toHaveLength(2);
  });

  it("drops a pin Drive no longer has", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["text"]);
    await offline.sync();
    world.tree.delete("text");

    await offline.sync();

    expect(offline.status().pinned).toEqual([]);
    expect(store.stored.size).toBe(0);
  });

  it("keeps a pin Drive answers NOT_FOUND for while its folder cannot be read", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["text"]);
    await offline.sync();
    world.drive.entry = async () => {
      throw new Error("NOT_FOUND");
    };
    world.drive.children = async () => {
      throw new Error("offline");
    };

    await offline.sync();

    expect(offline.status().pinned).toEqual(["text"]);
    expect(store.stored.get("text")).toBe("milk");
  });

  it("keeps a pin Drive answers NOT_FOUND for while its folder still holds it", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["text"]);
    await offline.sync();
    world.drive.entry = async () => {
      throw new Error("NOT_FOUND");
    };

    await offline.sync();

    expect(offline.status().pinned).toEqual(["text"]);
    expect(store.stored.get("text")).toBe("milk");
  });

  it("drops a pin Drive says is in the trash, even with its folder out of reach", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["text"]);
    await offline.sync();
    world.drive.entry = async () => {
      throw new Error(PIN_GONE);
    };
    world.drive.children = async () => {
      throw new Error("offline");
    };

    await offline.sync();

    expect(offline.status().pinned).toEqual([]);
    expect(store.stored.size).toBe(0);
  });

  it("serves a current kept copy while online", async () => {
    const { offline } = setUp();
    offline.pin(["text"]);
    await offline.sync();

    expect(offline.servable("text", true, "r1")?.kept).toBe("r1");
  });

  it("does not serve a kept copy of an older revision while online", async () => {
    const { offline } = setUp();
    offline.pin(["text"]);
    await offline.sync();

    expect(offline.servable("text", true, "r2")).toBeNull();
  });

  it("does not serve a kept copy a sync found a newer revision for", async () => {
    const { offline, world } = setUp();
    offline.pin(["text"]);
    await offline.sync();
    world.tree.set("text", file("text", "list.txt", "notes", "r2", "milk, eggs"));
    world.drive.download = async () => {
      throw new Error("offline");
    };
    await offline.sync();

    expect(offline.servable("text", true, "r1")).toBeNull();
  });

  it("serves an older kept copy with no Drive to ask", async () => {
    const { offline } = setUp();
    offline.pin(["text"]);
    await offline.sync();

    expect(offline.servable("text", false, "r2")?.kept).toBe("r1");
  });

  it("keeps the picture of each file it reads in", async () => {
    const { offline, world } = setUp();
    const pictured: string[] = [];
    world.drive.picture = async (uid) => void pictured.push(uid);

    offline.pin(["trip"]);
    await offline.sync();

    expect(pictured.sort()).toEqual(["photo", "text"]);
  });

  it("keeps a copy whose picture could not be had", async () => {
    const { offline, world } = setUp();
    world.drive.picture = async () => {
      throw new Error("offline");
    };

    offline.pin(["text"]);
    await offline.sync();

    expect(offline.kept("text")?.kept).toBe("r1");
  });

  it("leaves the Proton Docs and Sheets of a pinned folder out", async () => {
    const { offline, store, world } = setUp();
    world.tree.set("doc", { ...file("doc", "Plan", "trip", "r1", ""), mediaType: "application/vnd.proton.doc" });
    world.tree.set("sheet", { ...file("sheet", "Sums", "trip", "r1", ""), mediaType: "application/vnd.proton.sheet" });

    offline.pin(["trip"]);
    await offline.sync();

    expect(offline.listing("offline:trip").items.map((i) => i.uid)).toEqual(["notes", "photo"]);
    expect(offline.mark([{ uid: "doc" }, { uid: "sheet" }])).toEqual([{ uid: "doc" }, { uid: "sheet" }]);
    expect(store.stored.has("doc")).toBe(false);
    expect(offline.status().failed).toBe(0);
  });

  it("drops a pin on a Proton Docs file once it is read", async () => {
    const { offline, world } = setUp();
    world.tree.set("doc", { ...file("doc", "Plan", "root", "r1", ""), mediaType: "application/vnd.proton.doc" });

    offline.pin(["doc", "photo"]);
    await offline.sync();

    expect(offline.status().pinned).toEqual(["photo"]);
    expect(offline.has("doc")).toBe(false);
    expect(offline.listing(OFFLINE_FOLDER).items.map((i) => i.uid)).toEqual(["photo"]);
  });

  it("drops a Proton Docs file an older list kept, with no network", () => {
    const { list, store } = setUp();
    const doc = { uid: "doc", name: "Plan", kind: "file", isMedia: false, parentUid: "root", revisionUid: "r1", mediaType: "application/vnd.proton.doc" };
    const photo = { uid: "photo", name: "beach.jpg", kind: "file", isMedia: false, parentUid: "trip", revisionUid: "r1", kept: "r1" };
    list.write(Buffer.from(JSON.stringify({ v: 1, pins: ["doc", "photo"], nodes: { doc, photo } })));
    store.stored.set("photo", "beach bytes");
    const reopened = new MyFilesOffline({ file: list, blobs: store.blobs, drive: () => null });

    expect(reopened.status().pinned).toEqual(["photo"]);
    expect(reopened.has("doc")).toBe(false);
    expect(reopened.listing(OFFLINE_FOLDER).items.map((i) => i.uid)).toEqual(["photo"]);
  });

  it("unpins what a cancelled run was making available offline", () => {
    const { offline } = setUp();
    offline.pin(["trip"]);

    offline.cancel();

    expect(offline.status().pinned).toEqual([]);
  });

  it("marks the entries of a listing that are kept offline", async () => {
    const { offline } = setUp();
    offline.pin(["trip"]);
    await offline.sync();

    expect(offline.mark([{ uid: "trip" }, { uid: "other" }])).toEqual([{ uid: "trip", offline: true }, { uid: "other" }]);
  });

  it("names the copies it keeps, as the viewer opens them by", async () => {
    const { offline, store } = setUp();

    offline.pin(["photo"]);
    await offline.sync();

    expect(store.described.get("photo")).toBe("beach.jpg");
  });
});

describe("My files kept offline, after a move or copy on Drive", () => {
  it("lets go of a file a pinned folder held once it is moved out of it, its copy removed at the next sync", async () => {
    const { world, store, offline } = setUp();
    offline.pin(["trip"]);
    await offline.sync();
    expect(store.stored.has("text")).toBe(true);

    world.tree.get("text")!.parentUid = "root";
    await offline.sync();

    expect(offline.has("text")).toBe(false);
    expect(store.stored.has("text")).toBe(false);
    expect(store.stored.has("photo")).toBe(true);
  });

  it("keeps a file pinned by itself wherever it is moved", async () => {
    const { world, store, offline } = setUp();
    offline.pin(["photo"]);
    await offline.sync();

    world.tree.get("photo")!.parentUid = "root";
    await offline.sync();

    expect(offline.has("photo")).toBe(true);
    expect(store.stored.get("photo")).toBe("beach bytes");
  });

  it("keeps a copy made into a pinned folder, and nothing of one made elsewhere", async () => {
    const { world, store, offline } = setUp();
    offline.pin(["trip"]);
    await offline.sync();

    world.tree.set("copyIn", { ...world.tree.get("other")!, uid: "copyIn", parentUid: "trip" });
    world.tree.set("copyOut", { ...world.tree.get("photo")!, uid: "copyOut", parentUid: "root" });
    await offline.sync();

    expect(store.stored.get("copyIn")).toBe("not kept");
    expect(offline.has("copyOut")).toBe(false);
    expect(store.stored.has("copyOut")).toBe(false);
  });
});

describe("My files kept offline, after an edit made here was uploaded", () => {
  async function* bytes(text: string) {
    yield new Uint8Array(Buffer.from(text));
  }

  it("makes the uploaded content the kept copy of its new revision, read again from nowhere", async () => {
    const { offline, store, world } = setUp();
    offline.pin(["trip"]);
    await offline.sync();
    world.tree.set("text", file("text", "list.txt", "notes", "r2", "milk, eggs"));
    let downloads = 0;
    const download = world.drive.download;
    world.drive.download = (...args) => {
      downloads++;
      return download(...args);
    };

    const adopted = await offline.adopt("text", "r2", bytes("milk, eggs"), { size: 10, modifiedMs: 5 });
    await offline.sync();

    expect(adopted).toBe(true);
    expect(store.stored.get("text")).toBe("milk, eggs");
    expect(offline.servable("text", true, "r2")?.kept).toBe("r2");
    expect(offline.entry("text")?.size).toBe(10);
    expect(downloads).toBe(0);
  });

  it("keeps nothing for a file it does not keep", async () => {
    const { offline, store } = setUp();
    offline.pin(["trip"]);
    await offline.sync();

    expect(await offline.adopt("other", "r2", bytes("x"), { size: 1, modifiedMs: 5 })).toBe(false);
    expect(store.stored.has("other")).toBe(false);
  });

  it("leaves the copy to the next sync while a run is reading copies in", async () => {
    const { offline, store, world } = setUp();
    let release = () => {};
    const download = world.drive.download;
    world.drive.download = async (...args) => {
      await new Promise<void>((done) => (release = done));
      return download(...args);
    };
    offline.pin(["trip"]);
    const running = offline.sync();
    await new Promise((r) => setTimeout(r, 0));

    const adopted = await offline.adopt("text", "r2", bytes("milk, eggs"), { size: 10, modifiedMs: 5 });
    world.drive.download = download;
    release();
    await running;

    expect(adopted).toBe(false);
    expect(store.stored.get("text")).toBe("milk");
  });

  it("lists what a kept folder holds", async () => {
    const { offline } = setUp();
    offline.pin(["trip"]);
    await offline.sync();

    expect(offline.children("trip").map((c) => c.uid).sort()).toEqual(["notes", "photo"]);
    expect(offline.children("notes").map((c) => c.uid)).toEqual(["text"]);
  });
});
