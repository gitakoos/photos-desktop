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

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { editGoesToQueue, LOCKED, MyFilesPendingEdits, type PendingBlobs, type PendingClient, type PendingEditInput } from "./myFilesPendingEdits.ts";

type Node = { uid: string; name: string; type: "file" | "folder"; parentUid?: string; trashTime?: Date; revision?: string; sha1?: string; content?: string };

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

async function* chunks(...parts: string[]): AsyncIterable<Uint8Array> {
  for (const part of parts) yield Buffer.from(part);
}

async function text(stream: AsyncIterable<Uint8Array>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts).toString("utf8");
}

function blobsHolding() {
  const stored = new Map<string, string>();
  const blobs: PendingBlobs = {
    open: (key) => {
      const parts: Buffer[] = [];
      return {
        write: (chunk) => void parts.push(Buffer.from(chunk)),
        finish: async () => {
          stored.set(key, Buffer.concat(parts).toString("utf8"));
          return parts.length;
        },
        abort: async () => {},
      };
    },
    has: (key) => stored.has(key),
    read: (key) => chunks(stored.get(key) ?? ""),
    copyTo: async () => 0,
    remove: (key) => void stored.delete(key),
  };
  return { stored, blobs };
}

/** My files: Notes folder holding list.txt at revision r1. */
function driveOf() {
  const nodes = new Map<string, Node>([
    ["root", { uid: "root", name: "", type: "folder" }],
    ["notes", { uid: "notes", name: "Notes", type: "folder", parentUid: "root" }],
    ["list", { uid: "list", name: "list.txt", type: "file", parentUid: "notes", revision: "r1", sha1: sha1("milk"), content: "milk" }],
  ]);
  let reachable = true;
  let failUploads = 0;
  let lostReplies = 0;
  let digests = true;
  let made = 0;
  const uploads: { to: string; name?: string; content: string; expectedSha1: string }[] = [];
  const uploader = (signal: AbortSignal | undefined, land: (content: string) => { nodeUid: string; nodeRevisionUid: string }) => ({
    uploadFromStream: async (stream: AsyncIterable<Uint8Array>) => {
      const content = await text(stream);
      return {
        completion: async () => {
          if (signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
          if (!reachable || failUploads > 0) {
            failUploads--;
            throw new Error("fetch failed");
          }
          const done = land(content);
          if (lostReplies > 0) {
            lostReplies--;
            throw new Error("connection reset");
          }
          return done;
        },
      };
    },
  });
  const shaped = (node: Node) => ({
    ...node,
    name: { ok: true, value: node.name },
    activeRevision: node.revision
      ? { uid: node.revision, claimedSize: node.content?.length, ...(node.sha1 ? { claimedDigests: { sha1: node.sha1, sha1Verified: true } } : {}) }
      : undefined,
  });
  const client: PendingClient = {
    async getNode(uid) {
      if (!reachable) throw new Error("fetch failed");
      const node = nodes.get(uid);
      if (!node) throw Object.assign(new Error("Item not found"), { name: "ValidationError" });
      return shaped(node);
    },
    async *iterateFolderChildren(parentUid) {
      if (!reachable) throw new Error("fetch failed");
      for (const node of [...nodes.values()]) if (node.parentUid === parentUid) yield shaped(node);
    },
    async getMyFilesRootFolder() {
      if (!reachable) throw new Error("fetch failed");
      return { uid: "root" };
    },
    async getAvailableName(parentUid, name) {
      const taken = (n: string) => [...nodes.values()].some((x) => x.parentUid === parentUid && x.name === n && !x.trashTime);
      return taken(name) ? name.replace(/(\.[^.]+)?$/, " (2)$1") : name;
    },
    async getFileRevisionUploader(uid, metadata, signal) {
      return uploader(signal, (content) => {
        const node = nodes.get(uid)!;
        node.revision = `r${++made + 1}`;
        node.content = content;
        node.sha1 = digests ? sha1(content) : undefined;
        uploads.push({ to: uid, content, expectedSha1: metadata.expectedSha1 });
        return { nodeUid: uid, nodeRevisionUid: node.revision };
      });
    },
    async getFileUploader(parentUid, name, metadata, signal) {
      return uploader(signal, (content) => {
        const uid = `new${++made}`;
        nodes.set(uid, { uid, name, type: "file", parentUid, revision: "n1", content, ...(digests ? { sha1: sha1(content) } : {}) });
        uploads.push({ to: parentUid, name, content, expectedSha1: metadata.expectedSha1 });
        return { nodeUid: uid, nodeRevisionUid: "n1" };
      });
    },
  };
  return {
    client,
    nodes,
    uploads,
    goOffline: () => void (reachable = false),
    goOnline: () => void (reachable = true),
    failNextUploads: (n: number) => void (failUploads = n),
    loseNextReplies: (n: number) => void (lostReplies = n),
    claimNoDigests: () => void (digests = false),
  };
}

const fileHolding = () => {
  let held: Buffer | null = null;
  return { read: () => held, write: (plain: Buffer) => void (held = plain) };
};

const edit = (content: string, overrides: Partial<PendingEditInput> = {}): PendingEditInput => ({
  uid: "list",
  name: "list.txt",
  parentUid: "notes",
  baseRevisionUid: "r1",
  content: chunks(content),
  mediaType: "text/plain",
  modificationTime: 5000,
  ...overrides,
});

function setUp() {
  const world = driveOf();
  const store = blobsHolding();
  const file = fileHolding();
  let clock = 1000;
  const wakes: number[] = [];
  let online = true;
  const make = () =>
    new MyFilesPendingEdits({
      file,
      blobs: store.blobs,
      client: () => (online ? world.client : null),
      now: () => clock,
      wake: (ms) => void wakes.push(ms),
    });
  return {
    world,
    store,
    file,
    wakes,
    edits: make(),
    make,
    tick: (ms: number) => void (clock += ms),
    noClient: () => void (online = false),
  };
}

describe("edits made offline to files kept offline", () => {
  it("keeps a queued edit sealed across a restart, readable in place of the kept copy", async () => {
    const { edits, make, noClient } = setUp();
    noClient();

    await edits.enqueue(edit("milk, eggs"));
    const reopened = make();

    expect(reopened.list()).toEqual([{ uid: "list", name: "list.txt", state: "queued", queuedAt: 1000, attempts: 0, nextAt: 0, size: 10 }]);
    expect(reopened.pending("list")?.baseRevisionUid).toBe("r1");
    expect(await text(reopened.read("list")!)).toBe("milk, eggs");
  });

  it("uploads the edit as the file's next revision and then lets it go", async () => {
    const { edits, world, store } = setUp();
    await edits.enqueue(edit("milk, eggs"));

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: 5000 }]);
    expect(world.uploads).toEqual([{ to: "list", content: "milk, eggs", expectedSha1: sha1("milk, eggs") }]);
    expect(edits.list()).toEqual([]);
    expect(store.stored.size).toBe(0);
  });

  it("uploads a copy beside the file when the file moved on to another revision", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.nodes.get("list")!.revision = "r9";
    world.nodes.get("list")!.sha1 = sha1("bread");

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list (edited offline).txt" }]);
    expect(world.uploads).toEqual([{ to: "notes", name: "list (edited offline).txt", content: "milk, eggs", expectedSha1: sha1("milk, eggs") }]);
    expect(world.nodes.get("list")!.content).toBe("milk");
    expect(edits.list()).toEqual([]);
  });

  it("takes a free name when the copy's name is taken already", async () => {
    const { edits, world } = setUp();
    world.nodes.set("old", { uid: "old", name: "list (edited offline).txt", type: "file", parentUid: "notes", revision: "x1" });
    await edits.enqueue(edit("milk, eggs", { baseRevisionUid: "r0" }));

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list (edited offline) (2).txt" }]);
  });

  it("puts the edit back in the file's folder when the file was trashed", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.nodes.get("list")!.trashTime = new Date(1);

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list.txt" }]);
    expect(world.uploads[0].to).toBe("notes");
  });

  it("puts the edit at the top of My files when the file and its folder are gone", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.nodes.delete("list");
    world.nodes.delete("notes");

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list.txt" }]);
    expect(world.uploads[0].to).toBe("root");
  });

  it("keeps the edit and waits longer after each failed try", async () => {
    const { edits, world, wakes, tick } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.failNextUploads(2);

    const first = await edits.drain();
    tick(29_999);
    const tooSoon = await edits.drain();
    tick(1);
    await edits.drain();

    expect(first).toEqual([{ uid: "list", kind: "failed", error: "fetch failed" }]);
    expect(tooSoon).toEqual([]);
    expect(edits.list()[0]).toEqual({
      uid: "list",
      name: "list.txt",
      state: "failed",
      error: "fetch failed",
      queuedAt: 1000,
      attempts: 2,
      nextAt: 91_000,
      size: 10,
    });
    expect(wakes).toEqual([30_000, 1, 60_000]);
  });

  it("uploads on a later try once Drive answers again", async () => {
    const { edits, world, tick } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.failNextUploads(1);
    await edits.drain();
    tick(30_000);

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: 5000 }]);
    expect(edits.list()).toEqual([]);
  });

  it("tries a failed edit again at once when asked, before its wait is over", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.failNextUploads(1);
    await edits.drain();

    const asked = edits.retry("list");
    const results = await edits.drain();

    expect(asked).toBe(true);
    expect(results).toEqual([{ uid: "list", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: 5000 }]);
  });

  it("makes every waiting edit due when asked with no file named", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.failNextUploads(1);
    await edits.drain();

    edits.retry();

    expect(edits.list()[0]).toMatchObject({ state: "failed", nextAt: 0 });
  });

  it("answers false for a retry of a file with no waiting edit", () => {
    const { edits } = setUp();

    expect(edits.retry("list")).toBe(false);
  });

  it("never makes a copy when Drive cannot be reached to look at the file", async () => {
    const { edits, world, store } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.goOffline();

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "failed", error: "fetch failed" }]);
    expect(world.uploads).toEqual([]);
    expect([...store.stored.values()]).toEqual(["milk, eggs"]);
  });

  it("tries nothing with no Drive client, and asks for no wake-up", async () => {
    const { edits, noClient, wakes } = setUp();
    noClient();
    await edits.enqueue(edit("milk, eggs"));

    const results = await edits.drain();

    expect(results).toEqual([]);
    expect(edits.list()[0].state).toBe("queued");
    expect(wakes).toEqual([]);
  });

  it("puts the edit at the top of My files when a folder above its folder was trashed", async () => {
    const { edits, world } = setUp();
    world.nodes.set("trip", { uid: "trip", name: "Trip", type: "folder", parentUid: "root", trashTime: new Date(1) });
    world.nodes.get("notes")!.parentUid = "trip";
    await edits.enqueue(edit("milk, eggs"));

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list.txt" }]);
    expect(world.uploads[0].to).toBe("root");
  });

  it("uploads once when drain is called again during a run", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));

    const [first, second] = await Promise.all([edits.drain(), edits.drain()]);

    expect(world.uploads.length).toBe(1);
    expect(second).toBe(first);
  });

  it("keeps a newer edit queued during an upload, made from the revision just uploaded, and uploads it in the same run", async () => {
    const { edits, world, store } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    const plain = world.client.getFileRevisionUploader;
    let once = true;
    world.client.getFileRevisionUploader = async (uid, metadata, signal) => {
      if (once) {
        once = false;
        await edits.enqueue(edit("milk, eggs, bread"));
      }
      return plain(uid, metadata, signal);
    };

    const results = await edits.drain();

    expect(results).toEqual([
      { uid: "list", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: 5000 },
      { uid: "list", kind: "uploaded", revisionUid: "r3", size: 17, modifiedMs: 5000 },
    ]);
    expect(world.nodes.get("list")!.content).toBe("milk, eggs, bread");
    expect(edits.list()).toEqual([]);
    expect(store.stored.size).toBe(0);
  });

  it("stops the upload of an edit discarded meanwhile and keeps nothing of it", async () => {
    const { edits, world, store } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    const plain = world.client.getFileRevisionUploader;
    world.client.getFileRevisionUploader = async (uid, metadata, signal) => {
      edits.discard("list");
      return plain(uid, metadata, signal);
    };

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "failed", error: "CANCELLED" }]);
    expect(world.nodes.get("list")!.content).toBe("milk");
    expect(edits.list()).toEqual([]);
    expect(store.stored.size).toBe(0);
  });

  it("finds an upload that landed before its entry was dropped, and makes no copy", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    Object.assign(world.nodes.get("list")!, { revision: "r2", content: "milk, eggs", sha1: sha1("milk, eggs") });

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: 5000 }]);
    expect(world.uploads).toEqual([]);
  });

  it("finds a revision that landed though its reply was lost, and sends it only once", async () => {
    const { edits, world, tick } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    world.loseNextReplies(1);
    const first = await edits.drain();
    tick(30_000);

    const second = await edits.drain();

    expect(first).toEqual([{ uid: "list", kind: "failed", error: "connection reset" }]);
    expect(second).toEqual([{ uid: "list", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: 5000 }]);
    expect(world.uploads.length).toBe(1);
    expect(edits.list()).toEqual([]);
  });

  it("finds a copy that landed though its reply was lost, by its digest, and sends it only once", async () => {
    const { edits, world, tick } = setUp();
    await edits.enqueue(edit("milk, eggs", { baseRevisionUid: "r0" }));
    world.loseNextReplies(1);
    await edits.drain();
    tick(30_000);

    const second = await edits.drain();

    expect(second).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list (edited offline).txt" }]);
    expect(world.uploads.length).toBe(1);
    expect(edits.list()).toEqual([]);
  });

  it("finds a copy that landed though its reply was lost, by its size when Drive claims no digest", async () => {
    const { edits, world, tick } = setUp();
    world.claimNoDigests();
    await edits.enqueue(edit("milk, eggs", { baseRevisionUid: "r0" }));
    world.loseNextReplies(1);
    await edits.drain();
    tick(30_000);

    const second = await edits.drain();

    expect(second).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list (edited offline).txt" }]);
    expect(world.uploads.length).toBe(1);
  });

  it("sends the copy again when the one under the written-down name holds other content", async () => {
    const { edits, world, tick } = setUp();
    await edits.enqueue(edit("milk, eggs", { baseRevisionUid: "r0" }));
    world.failNextUploads(1);
    await edits.drain();
    world.nodes.set("theirs", { uid: "theirs", name: "list (edited offline).txt", type: "file", parentUid: "notes", revision: "t1", content: "eggs, milk", sha1: sha1("eggs, milk") });
    tick(30_000);

    const second = await edits.drain();

    expect(second).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list (edited offline) (2).txt" }]);
    expect(world.nodes.get("theirs")!.content).toBe("eggs, milk");
  });

  it("never takes another revision of the same size with no digest for the edit", async () => {
    const { edits, world } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    Object.assign(world.nodes.get("list")!, { revision: "r9", content: "eggs, milk", sha1: undefined });

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list (edited offline).txt" }]);
  });

  it("drops the edit and its bytes on discard", async () => {
    const { edits, store } = setUp();
    await edits.enqueue(edit("milk, eggs"));

    const discarded = edits.discard("list");

    expect(discarded).toBe(true);
    expect(edits.list()).toEqual([]);
    expect(edits.pending("list")).toBeNull();
    expect(store.stored.size).toBe(0);
  });

  it("replaces an earlier edit and keeps the revision the first one was made from", async () => {
    const { edits, store } = setUp();
    await edits.enqueue(edit("milk, eggs"));

    await edits.enqueue(edit("milk, eggs, bread", { baseRevisionUid: "r1" }));

    expect(edits.pending("list")?.baseRevisionUid).toBe("r1");
    expect([...store.stored.values()]).toEqual(["milk, eggs, bread"]);
  });

  it("makes a later edit of the old kept copy follow the revision uploaded from here", async () => {
    const { edits } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    await edits.drain();

    await edits.enqueue(edit("milk, eggs, bread", { baseRevisionUid: "r1" }));

    expect(edits.pending("list")?.baseRevisionUid).toBe("r2");
  });

  it("refuses an edit while the account is locked", async () => {
    const world = driveOf();
    const store = blobsHolding();
    const edits = new MyFilesPendingEdits({ file: fileHolding(), blobs: store.blobs, client: () => world.client, ready: () => false });

    await expect(edits.enqueue(edit("milk, eggs"))).rejects.toThrow(LOCKED);
    expect(store.stored.size).toBe(0);
  });

  it("keeps the edit with no try counted when the run is cancelled", async () => {
    const { edits, world, wakes } = setUp();
    await edits.enqueue(edit("milk, eggs"));
    const slow = world.client.getFileRevisionUploader;
    world.client.getFileRevisionUploader = async (uid, metadata, signal) => {
      edits.cancel();
      return slow(uid, metadata, signal);
    };

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "failed", error: "CANCELLED" }]);
    expect(edits.list()[0]).toMatchObject({ state: "queued", attempts: 0, nextAt: 0 });
    expect(wakes).toEqual([]);
  });
});

describe("an uploaded edit handed on as the file's kept copy", () => {
  function adopting(fail = false) {
    const world = driveOf();
    const store = blobsHolding();
    const adopted: { uid: string; revisionUid: string; content: string; durationMs?: number }[] = [];
    const edits = new MyFilesPendingEdits({
      file: fileHolding(),
      blobs: store.blobs,
      client: () => world.client,
      adopt: async (content, revisionUid) => {
        if (fail) throw new Error("file busy");
        adopted.push({ uid: content.uid, revisionUid, content: await text(store.blobs.read(content.key)), durationMs: content.durationMs });
      },
    });
    return { world, store, edits, adopted };
  }

  it("hands on the uploaded bytes with the revision they became, before they are let go", async () => {
    const { edits, adopted, store } = adopting();
    await edits.enqueue(edit("milk, eggs", { durationMs: 1500 }));

    await edits.drain();

    expect(adopted).toEqual([{ uid: "list", revisionUid: "r2", content: "milk, eggs", durationMs: 1500 }]);
    expect(store.stored.size).toBe(0);
  });

  it("hands nothing on for an edit that became a copy beside a changed file", async () => {
    const { edits, adopted, world } = adopting();
    await edits.enqueue(edit("milk, eggs"));
    world.nodes.get("list")!.revision = "r9";

    const [done] = await edits.drain();

    expect(done.kind).toBe("conflictCopy");
    expect(adopted).toEqual([]);
  });

  it("still counts the upload done when the kept copy could not be written", async () => {
    const { edits } = adopting(true);
    await edits.enqueue(edit("milk, eggs"));

    const [done] = await edits.drain();

    expect(done.kind).toBe("uploaded");
    expect(edits.list()).toEqual([]);
  });
});

describe("a save of a file not kept offline when the network drops", () => {
  const down = Object.assign(new Error("fetch failed"), { name: "ConnectionError" });
  const save = { pending: false, kept: false, saving: true, placeKnown: true, tried: true };

  it("goes into the queue when Drive could not be reached", () => {
    expect(editGoesToQueue({ ...save, error: down })).toBe(true);
  });

  it("fails as before when Drive refused it for another reason", () => {
    expect(editGoesToQueue({ ...save, error: new Error("CHANGED") })).toBe(false);
  });

  it("fails when where the file is was never seen here", () => {
    expect(editGoesToQueue({ ...save, placeKnown: false, error: down })).toBe(false);
  });

  it("never turns a failed open of the editor into a queued change", () => {
    expect(editGoesToQueue({ ...save, saving: false, error: down })).toBe(false);
  });

  it("is not queued with no Drive tried at all, unless the file is kept offline", () => {
    expect(editGoesToQueue({ ...save, tried: false })).toBe(false);
    expect(editGoesToQueue({ ...save, kept: true, tried: false })).toBe(true);
  });

  it("always follows an edit of the same file already waiting", () => {
    expect(editGoesToQueue({ ...save, pending: true, saving: false, placeKnown: false, tried: false })).toBe(true);
  });

  /** A queue whose uploads have no kept copy to hand on to. */
  function notKept() {
    const world = driveOf();
    const store = blobsHolding();
    const edits = new MyFilesPendingEdits({
      file: fileHolding(),
      blobs: store.blobs,
      client: () => world.client,
      adopt: async () => {},
    });
    return { world, store, edits };
  }

  it("uploads the content in hand as the next revision of the revision the editor opened", async () => {
    const { edits, world, store } = notKept();
    world.goOffline();
    await edits.enqueue(edit("milk, eggs"));
    expect(await edits.drain()).toEqual([{ uid: "list", kind: "failed", error: "fetch failed" }]);
    expect(await text(edits.read("list")!)).toBe("milk, eggs");

    world.goOnline();
    edits.retry();
    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: 5000 }]);
    expect(world.nodes.get("list")!.content).toBe("milk, eggs");
    expect(edits.list()).toEqual([]);
    expect(store.stored.size).toBe(0);
  });

  it("saves it beside the file as its own new file when Drive changed meanwhile, leaving the file as it was", async () => {
    const { edits, world } = notKept();
    await edits.enqueue(edit("milk, eggs"));
    world.nodes.get("list")!.revision = "r9";
    world.nodes.get("list")!.content = "bread";

    const results = await edits.drain();

    expect(results).toEqual([{ uid: "list", kind: "conflictCopy", newUid: "new1", name: "list (edited offline).txt" }]);
    expect(world.nodes.get("new1")).toMatchObject({ name: "list (edited offline).txt", parentUid: "notes", revision: "n1", content: "milk, eggs" });
    expect(world.nodes.get("list")).toMatchObject({ revision: "r9", content: "bread" });
  });
});
