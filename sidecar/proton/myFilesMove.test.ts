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

import { BUSY, NAME_TAKEN, NOT_FOUND, PROTECTED } from "./myFilesBrowse.ts";
import { CANCELLED, INTO_ITSELF, MyFilesMover } from "./myFilesMove.ts";
import { READ_ONLY, type SharedRole } from "./myFilesShared.ts";

type FakeNode = { uid: string; name: string; type: "file" | "folder"; children?: FakeNode[]; trashed?: boolean };

class SameName extends Error {
  override name = "NodeWithSameNameExistsValidationError";
}

/** A stand-in for the My files client over a small tree, with moves and copies as the SDK yields them. */
function fakeDrive(tree: FakeNode[], opts: { gate?: () => Promise<void>; outside?: FakeNode[] } = {}) {
  const root: FakeNode = { uid: "root", name: "", type: "folder", children: tree };
  const all = new Map<string, FakeNode>();
  const parent = new Map<string, string>();
  const index = (n: FakeNode) => {
    all.set(n.uid, n);
    for (const c of n.children ?? []) {
      parent.set(c.uid, n.uid);
      index(c);
    }
  };
  index(root);
  for (const top of opts.outside ?? []) index(top);
  const entity = (n: FakeNode) => ({
    uid: n.uid,
    parentUid: parent.get(n.uid),
    name: { ok: true, value: n.name },
    type: n.type,
    ...(n.trashed ? { trashTime: new Date(2025, 0, 1) } : {}),
  });
  const childrenOf = (uid: string) => all.get(uid)!.children!;
  const calls = { moved: [] as string[], copied: [] as { uid: string; name: string }[], listings: 0 };
  let made = 0;
  const client = {
    calls,
    childrenOf,
    getMyFilesRootFolder: async () => entity(root),
    getNode: async (uid: string) => {
      const n = all.get(uid);
      if (!n) throw new Error("no such node");
      return entity(n);
    },
    iterateFolderChildren: async function* (uid: string, filter?: { type?: string }) {
      calls.listings++;
      for (const child of [...childrenOf(uid)]) if (!filter?.type || child.type === filter.type) yield entity(child);
    },
    iterateFolderChildrenNodeUids: async function* (uid: string, filter?: { type?: string }) {
      for (const child of [...childrenOf(uid)]) if (!filter?.type || child.type === filter.type) yield child.uid;
    },
    getAvailableName: async (parentUid: string, name: string, type: string) => {
      const names = new Set(childrenOf(parentUid).map((c) => c.name));
      const dot = type === "file" ? name.lastIndexOf(".") : -1;
      const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
      let candidate = name;
      for (let n = 2; names.has(candidate); n++) candidate = `${stem} (${n})${ext}`;
      return candidate;
    },
    moveNodes: async function* (uids: string[], target: string) {
      for (const uid of uids) {
        await opts.gate?.();
        const node = all.get(uid)!;
        if (childrenOf(target).some((c) => c.name === node.name)) {
          yield { uid, ok: false, error: new SameName("A file or folder with that name already exists") };
          continue;
        }
        const from = childrenOf(parent.get(uid)!);
        from.splice(from.indexOf(node), 1);
        childrenOf(target).push(node);
        parent.set(uid, target);
        calls.moved.push(uid);
        yield { uid, ok: true };
      }
    },
    copyNodes: async function* (items: { uid: string; name: string }[], target: string) {
      for (const item of items) {
        await opts.gate?.();
        if (childrenOf(target).some((c) => c.name === item.name)) {
          yield { uid: item.uid, ok: false, error: new SameName("A file or folder with that name already exists") };
          continue;
        }
        const source = all.get(item.uid)!;
        const copy: FakeNode = { uid: `copy${++made}`, name: item.name, type: source.type, ...(source.children ? { children: [] } : {}) };
        childrenOf(target).push(copy);
        all.set(copy.uid, copy);
        parent.set(copy.uid, target);
        calls.copied.push(item);
        yield { uid: item.uid, newUid: copy.uid, ok: true };
      }
    },
  };
  return client;
}

const sample = (): FakeNode[] => [
  {
    uid: "trips",
    name: "Trips",
    type: "folder",
    children: [
      { uid: "rome", name: "Rome", type: "folder", children: [{ uid: "colosseum", name: "colosseum.jpg", type: "file" }] },
      { uid: "notes", name: "notes.txt", type: "file" },
    ],
  },
  { uid: "work", name: "Work", type: "folder", children: [{ uid: "worknotes", name: "notes.txt", type: "file" }] },
  { uid: "empty", name: "Empty", type: "folder", children: [] },
  { uid: "report", name: "report.pdf", type: "file" },
  { uid: "gone", name: "old.txt", type: "file", trashed: true },
  { uid: "app", name: "Photos for Proton", type: "folder", children: [{ uid: "backup", name: "backup.bin", type: "file" }] },
];

/** A gate that holds the first SDK step until released, and says when that step has started. */
function holdFirst() {
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((done) => (entered = done));
  const held = new Promise<void>((done) => (release = done));
  let first = true;
  return {
    entered: started,
    release: () => release(),
    gate: () => {
      if (!first) return Promise.resolve();
      first = false;
      entered();
      return held;
    },
  };
}

function mover(client: ReturnType<typeof fakeDrive>, parallel?: number) {
  const invalidated: string[][] = [];
  const removed: string[][] = [];
  const m = new MyFilesMover(client, { invalidate: (uids) => invalidated.push(uids), kept: { remove: (uids) => removed.push(uids) }, parallel });
  return { m, invalidated, removed };
}

describe("MyFilesMover.moveItems", () => {
  it("moves files and folders into the target and reports each", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["report", "rome"], targetUid: "work" });
    await m.settled();

    const status = m.moveStatus();
    expect(status.results).toEqual([
      { uid: "report", ok: true },
      { uid: "rome", ok: true },
    ]);
    expect(status).toMatchObject({ running: false, op: "move", total: 2, done: 2, failed: 0, cancelled: false });
    expect(client.childrenOf("work").map((c) => c.uid)).toEqual(["worknotes", "report", "rome"]);
  });

  it("moves into the root when no target is given", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["notes"] });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "notes", ok: true }]);
    expect(client.childrenOf("root").map((c) => c.uid)).toContain("notes");
  });

  it("reports a name the target already has as NAME_TAKEN and moves the rest", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["notes", "rome"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([
      { uid: "notes", ok: false, error: NAME_TAKEN },
      { uid: "rome", ok: true },
    ]);
    expect(m.moveStatus()).toMatchObject({ done: 1, failed: 1 });
    expect(client.childrenOf("trips").map((c) => c.uid)).toEqual(["notes"]);
  });

  it("answers an item already in the target as unchanged without moving it", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["notes"], targetUid: "trips" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "notes", ok: true, unchanged: true }]);
    expect(client.calls.moved).toEqual([]);
  });

  it("refuses a folder moved into itself or into a folder inside it", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["trips", "report"], targetUid: "rome" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([
      { uid: "trips", ok: false, error: INTO_ITSELF },
      { uid: "report", ok: true },
    ]);
    expect(client.calls.moved).toEqual(["report"]);
  });

  it("refuses a folder chosen as its own target", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["work"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "work", ok: false, error: INTO_ITSELF }]);
  });

  it("refuses the app's own folder as the target", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await expect(m.moveItems({ uids: ["report"], targetUid: "app" })).rejects.toThrow(PROTECTED);
    expect(m.moveStatus().running).toBe(false);
    expect(client.calls.moved).toEqual([]);
  });

  it("refuses a target inside the app's own folder", async () => {
    const tree = sample();
    tree[5]!.children!.push({ uid: "inner", name: "Inner", type: "folder", children: [] });
    const client = fakeDrive(tree);
    const { m } = mover(client);

    await expect(m.moveItems({ uids: ["report"], targetUid: "inner" })).rejects.toThrow(PROTECTED);
    expect(client.calls.moved).toEqual([]);
  });

  it("refuses the app's own folder, anything in it and the root as sources", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["app", "backup", "root"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([
      { uid: "app", ok: false, error: PROTECTED },
      { uid: "backup", ok: false, error: PROTECTED },
      { uid: "root", ok: false, error: PROTECTED },
    ]);
    expect(client.calls.moved).toEqual([]);
  });

  it("refuses a folder named as the app's folder moved into the root", async () => {
    const tree = sample().filter((n) => n.uid !== "app");
    tree[1]!.children!.push({ uid: "fake", name: "Photos for Proton", type: "folder", children: [] });
    const client = fakeDrive(tree);
    const { m } = mover(client);

    await m.moveItems({ uids: ["fake"] });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "fake", ok: false, error: PROTECTED }]);
  });

  it("refuses a file as the target", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await expect(m.moveItems({ uids: ["notes"], targetUid: "report" })).rejects.toThrow(NOT_FOUND);
  });

  it("reports an item in the trash as NOT_FOUND", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["gone"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "gone", ok: false, error: NOT_FOUND }]);
  });

  it("lets an item inside another chosen folder go along with it", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["colosseum", "trips"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([
      { uid: "colosseum", ok: true, withFolder: true },
      { uid: "trips", ok: true },
    ]);
    expect(client.calls.moved).toEqual(["trips"]);
  });

  it("stops the items not yet started when cancelled", async () => {
    const hold = holdFirst();
    const client = fakeDrive(sample(), { gate: hold.gate });
    const { m } = mover(client, 1);

    await m.moveItems({ uids: ["report", "rome", "empty"], targetUid: "work" });
    await hold.entered;
    m.cancelMove();
    hold.release();
    await m.settled();

    const status = m.moveStatus();
    expect(status.cancelled).toBe(true);
    expect(status.results).toEqual([
      { uid: "report", ok: true },
      { uid: "rome", ok: false, error: CANCELLED },
      { uid: "empty", ok: false, error: CANCELLED },
    ]);
    expect(client.calls.moved).toEqual(["report"]);
  });

  it("moves the next items while one is still under way", async () => {
    const hold = holdFirst();
    const client = fakeDrive(sample(), { gate: hold.gate });
    const { m } = mover(client);

    await m.moveItems({ uids: ["report", "rome", "notes"], targetUid: "empty" });
    await hold.entered;
    await new Promise((done) => setTimeout(done, 0));
    const movedWhileHeld = [...client.calls.moved];
    hold.release();
    await m.settled();

    expect(movedWhileHeld.sort()).toEqual(["notes", "rome"]);
    expect(m.moveStatus().results.map((r) => r.uid)).toEqual(["report", "rome", "notes"]);
  });

  it("refuses a second job while one runs", async () => {
    const hold = holdFirst();
    const client = fakeDrive(sample(), { gate: hold.gate });
    const { m } = mover(client);

    await m.moveItems({ uids: ["report"], targetUid: "work" });
    await hold.entered;

    await expect(m.copyItems({ uids: ["notes"], targetUid: "work" })).rejects.toThrow(BUSY);
    hold.release();
    await m.settled();
  });

  it("keeps the other items' results when the root is among the chosen", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.moveItems({ uids: ["root", "notes"], targetUid: "empty" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([
      { uid: "root", ok: false, error: PROTECTED },
      { uid: "notes", ok: true },
    ]);
  });

  it("ends with every result when keeping the listings fails", async () => {
    const client = fakeDrive(sample());
    const m = new MyFilesMover(client, {
      invalidate: () => {
        throw new Error("disk full");
      },
      kept: {
        remove: () => {
          throw new Error("disk full");
        },
      },
    });

    await m.moveItems({ uids: ["report"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus()).toMatchObject({ running: false, done: 1, failed: 0, results: [{ uid: "report", ok: true }] });
  });

  it("drops the listings of the sources' folders and the target once done", async () => {
    const client = fakeDrive(sample());
    const { m, invalidated, removed } = mover(client);

    await m.moveItems({ uids: ["notes", "report", "rome"], targetUid: "empty" });
    await m.settled();

    expect(invalidated).toHaveLength(1);
    expect([...invalidated[0]!].sort()).toEqual(["empty", "root", "trips"]);
    expect(m.moveStatus().touched.sort()).toEqual(["empty", "root", "trips"]);
    expect(removed.map((uids) => [...uids].sort())).toEqual([["notes", "report", "rome"]]);
  });
});

describe("MyFilesMover.copyItems", () => {
  it("copies under a free name when the target has the name, and keeps the original", async () => {
    const client = fakeDrive(sample());
    const { m, removed } = mover(client, 1);

    await m.copyItems({ uids: ["notes", "report"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([
      { uid: "notes", ok: true, newUid: "copy1", name: "notes (2).txt" },
      { uid: "report", ok: true, newUid: "copy2" },
    ]);
    expect(client.childrenOf("work").map((c) => c.name)).toEqual(["notes.txt", "notes (2).txt", "report.pdf"]);
    expect(client.childrenOf("trips").map((c) => c.uid)).toEqual(["rome", "notes"]);
    expect(removed).toEqual([]);
  });

  it("gives two chosen items of one name different names in the target", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.copyItems({ uids: ["notes", "worknotes"], targetUid: "empty" });
    await m.settled();

    expect(client.childrenOf("empty").map((c) => c.name)).toEqual(["notes.txt", "notes (2).txt"]);
  });

  it("copies a file beside itself under a free name", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.copyItems({ uids: ["report"] });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "report", ok: true, newUid: "copy1", name: "report (2).pdf" }]);
  });

  it("refuses a folder copied into itself", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.copyItems({ uids: ["trips"], targetUid: "rome" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "trips", ok: false, error: INTO_ITSELF }]);
    expect(client.calls.copied).toEqual([]);
  });

  it("refuses copying out of the app's own folder", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await m.copyItems({ uids: ["backup"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "backup", ok: false, error: PROTECTED }]);
  });

  it("asks for a free name again when another device took it in between", async () => {
    const client = fakeDrive(sample());
    const ask = client.getAvailableName;
    let asked = 0;
    client.getAvailableName = async (parentUid: string, name: string, type: string) => (++asked === 1 ? name : ask(parentUid, name, type));
    const { m } = mover(client);

    await m.copyItems({ uids: ["notes"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "notes", ok: true, newUid: "copy1", name: "notes (2).txt" }]);
  });
});

describe("MyFilesMover.folderTree", () => {
  it("lists the root's folders by name without the app's own folder", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    const level = await m.folderTree();

    expect(level).toEqual({
      parentUid: "root",
      folders: [
        { uid: "empty", name: "Empty", hasChildren: false },
        { uid: "trips", name: "Trips", hasChildren: true },
        { uid: "work", name: "Work", hasChildren: false },
      ],
    });
  });

  it("lists one folder's folders", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    expect(await m.folderTree({ parentUid: "trips" })).toEqual({ parentUid: "trips", folders: [{ uid: "rome", name: "Rome", hasChildren: false }] });
  });

  it("refuses to open the app's own folder", async () => {
    const client = fakeDrive(sample());
    const { m } = mover(client);

    await expect(m.folderTree({ parentUid: "app" })).rejects.toThrow(PROTECTED);
  });
});

/** My files beside three items others share: Trip and Other the account edits, Menu it only views. */
function sharedSample(): FakeNode[] {
  return [
    ...sample(),
    {
      uid: "s1",
      name: "Trip",
      type: "folder",
      children: [
        { uid: "day1", name: "Day 1", type: "folder", children: [{ uid: "note", name: "note.txt", type: "file" }] },
        { uid: "plan", name: "plan.txt", type: "file" },
      ],
    },
    { uid: "s2", name: "Menu", type: "folder", children: [{ uid: "menu", name: "menu.pdf", type: "file" }] },
    { uid: "s3", name: "Other", type: "folder", children: [] },
  ];
}

const SHARES: Record<string, SharedRole> = { s1: "editor", s2: "viewer", s3: "editor" };

function sharedMover(client: ReturnType<typeof fakeDrive>) {
  return new MyFilesMover(client, {
    sharedChain: async (uid) => {
      const nodes: any[] = [];
      for (let at: string | undefined = uid; at && at !== "root"; ) {
        const node = await client.getNode(at);
        nodes.unshift(node);
        if (SHARES[node.uid]) return { nodes, role: SHARES[node.uid] };
        at = node.parentUid;
      }
      return null;
    },
  });
}

const computer = (): FakeNode[] => [
  {
    uid: "pcroot",
    name: "DESKTOP",
    type: "folder",
    children: [
      { uid: "pcdocs", name: "Documents", type: "folder", children: [{ uid: "pcnote", name: "note.txt", type: "file" }] },
      { uid: "pcfile", name: "todo.txt", type: "file" },
    ],
  },
];

function deviceMover(client: ReturnType<typeof fakeDrive>, roots = ["pcroot"]) {
  return new MyFilesMover(client, { isDeviceRoot: async (uid) => roots.includes(uid) });
}

describe("MyFilesMover with a computer's items", () => {
  it("copies a computer's folders and files into My files", async () => {
    const client = fakeDrive(sample(), { outside: computer() });
    const m = deviceMover(client);

    await m.copyItems({ uids: ["pcdocs", "pcfile"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([
      { uid: "pcdocs", ok: true, newUid: "copy1" },
      { uid: "pcfile", ok: true, newUid: "copy2" },
    ]);
    expect(client.childrenOf("work").map((c) => c.name)).toEqual(["notes.txt", "Documents", "todo.txt"]);
    expect(client.childrenOf("pcroot").map((c) => c.uid)).toEqual(["pcdocs", "pcfile"]);
  });

  it("never moves an item out of a computer", async () => {
    const client = fakeDrive(sample(), { outside: computer() });
    const m = deviceMover(client);

    await m.moveItems({ uids: ["pcfile"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "pcfile", ok: false, error: PROTECTED }]);
    expect(client.childrenOf("pcroot").map((c) => c.uid)).toEqual(["pcdocs", "pcfile"]);
  });

  it("refuses a computer's top folder itself as a source", async () => {
    const client = fakeDrive(sample(), { outside: computer() });
    const m = deviceMover(client);

    await m.copyItems({ uids: ["pcroot"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "pcroot", ok: false, error: PROTECTED }]);
  });

  it("refuses an item outside My files that is not on a computer", async () => {
    const client = fakeDrive(sample(), { outside: computer() });
    const m = deviceMover(client, []);

    await m.copyItems({ uids: ["pcfile"], targetUid: "work" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "pcfile", ok: false, error: PROTECTED }]);
  });

  it("never copies into a computer", async () => {
    const client = fakeDrive(sample(), { outside: computer() });
    const m = deviceMover(client);

    await expect(m.copyItems({ uids: ["report"], targetUid: "pcdocs" })).rejects.toThrow(PROTECTED);
  });
});

describe("MyFilesMover with items someone else shares", () => {
  it("moves inside a share the account edits", async () => {
    const client = fakeDrive(sharedSample());
    const m = sharedMover(client);

    await m.moveItems({ uids: ["plan"], targetUid: "day1" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "plan", ok: true }]);
    expect(client.calls.moved).toEqual(["plan"]);
  });

  it("never moves out of a share, into one, or from one share to another", async () => {
    const client = fakeDrive(sharedSample());
    const m = sharedMover(client);

    await m.moveItems({ uids: ["plan"], targetUid: "work" });
    await m.settled();
    const out = m.moveStatus().results;
    await m.moveItems({ uids: ["report"], targetUid: "day1" });
    await m.settled();
    const into = m.moveStatus().results;
    await m.moveItems({ uids: ["plan"], targetUid: "s3" });
    await m.settled();
    const across = m.moveStatus().results;

    expect(out).toEqual([{ uid: "plan", ok: false, error: READ_ONLY }]);
    expect(into).toEqual([{ uid: "report", ok: false, error: READ_ONLY }]);
    expect(across).toEqual([{ uid: "plan", ok: false, error: READ_ONLY }]);
    expect(client.calls.moved).toEqual([]);
  });

  it("never moves the item shared with the account itself", async () => {
    const client = fakeDrive(sharedSample());
    const m = sharedMover(client);

    await m.moveItems({ uids: ["s1"], targetUid: "s1" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "s1", ok: false, error: READ_ONLY }]);
    expect(client.calls.moved).toEqual([]);
  });

  it("moves nothing inside a share the account only views", async () => {
    const client = fakeDrive(sharedSample());
    const m = sharedMover(client);

    await expect(m.moveItems({ uids: ["menu"], targetUid: "s2" })).rejects.toThrow(READ_ONLY);
    expect(client.calls.moved).toEqual([]);
  });

  it("copies what a viewer reads, the shared item itself too, out into My files", async () => {
    const client = fakeDrive(sharedSample());
    const m = sharedMover(client);

    await m.copyItems({ uids: ["menu"], targetUid: "work" });
    await m.settled();
    const file = m.moveStatus().results;
    await m.copyItems({ uids: ["s2"], targetUid: "work" });
    await m.settled();
    const top = m.moveStatus().results;

    expect(file).toEqual([{ uid: "menu", ok: true, newUid: "copy1" }]);
    expect(top).toEqual([{ uid: "s2", ok: true, newUid: "copy2" }]);
    expect(client.childrenOf("work").map((c) => c.name)).toEqual(["notes.txt", "menu.pdf", "Menu"]);
  });

  it("copies into a share the account edits but never into one it only views", async () => {
    const client = fakeDrive(sharedSample());
    const m = sharedMover(client);

    await m.copyItems({ uids: ["report"], targetUid: "day1" });
    await m.settled();

    expect(m.moveStatus().results).toEqual([{ uid: "report", ok: true, newUid: "copy1" }]);
    await expect(m.copyItems({ uids: ["report"], targetUid: "s2" })).rejects.toThrow(READ_ONLY);
  });

  it("lists the folders of a share for the picker", async () => {
    const client = fakeDrive(sharedSample());
    const m = sharedMover(client);

    expect(await m.folderTree({ parentUid: "s1" })).toEqual({ parentUid: "s1", folders: [{ uid: "day1", name: "Day 1", hasChildren: false }] });
  });
});
