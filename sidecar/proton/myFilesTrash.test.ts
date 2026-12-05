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

import { byVolume, countMyFilesTrashed, deleteMyFilesForever, listMyFilesTrash, restoreMyFiles } from "./myFilesTrash.ts";

type Node = { uid: string; name: string; type: string; parentUid?: string; trashed?: Date; mediaType?: string; size?: number };

/** The Drive volume: My files, the app's folder in it, and a computer backed up beside it. */
function driveTrash(nodes: Node[], devices?: { root: string; name: string }[]) {
  const all = new Map(nodes.map((n) => [n.uid, n]));
  const calls = { restored: [] as string[], deleted: [] as string[], read: [] as string[] };
  const entity = (n: Node) => ({
    uid: n.uid,
    parentUid: n.parentUid,
    name: { ok: true, value: n.name },
    type: n.type,
    ...(n.trashed ? { trashTime: n.trashed } : {}),
    ...(n.mediaType ? { mediaType: n.mediaType } : {}),
    ...(n.size !== undefined ? { activeRevision: { ok: true, value: { claimedSize: n.size } } } : {}),
  });
  return {
    calls,
    getMyFilesRootFolder: async () => entity(all.get("v~root")!),
    getNode: async (uid: string) => entity(all.get(uid)!),
    ...(devices
      ? {
          iterateDevices: async function* () {
            for (const d of devices) yield { uid: `dev-${d.root}`, type: "Windows", name: { ok: true, value: d.name }, rootFolderUid: d.root };
          },
        }
      : {}),
    iterateTrashedNodeUids: async function* () {
      for (const n of nodes) if (n.trashed) yield n.uid;
    },
    iterateNodes: async function* (uids: string[]) {
      calls.read.push(...uids);
      for (const uid of uids) yield all.has(uid) ? entity(all.get(uid)!) : { missingUid: uid };
    },
    restoreNodes: async function* (uids: string[]) {
      for (const uid of uids) {
        calls.restored.push(uid);
        yield { uid, ok: true };
      }
    },
    deleteNodes: async function* (uids: string[]) {
      for (const uid of uids) {
        calls.deleted.push(uid);
        yield { uid, ok: true };
      }
    },
  };
}

const nodes: Node[] = [
  { uid: "v~root", name: "", type: "folder" },
  { uid: "v~docs", name: "Docs", type: "folder", parentUid: "v~root" },
  { uid: "v~old", name: "old.txt", type: "file", parentUid: "v~docs", trashed: new Date(2026, 0, 1), mediaType: "text/plain" },
  { uid: "v~new", name: "new.jpg", type: "file", parentUid: "v~root", trashed: new Date(2026, 0, 5), mediaType: "image/jpeg", size: 2048 },
  { uid: "v~app", name: "Photos for Proton", type: "folder", parentUid: "v~root" },
  { uid: "v~backup", name: "backup.bin", type: "file", parentUid: "v~app", trashed: new Date(2026, 0, 3) },
  { uid: "v~pc", name: "My PC", type: "folder" },
  { uid: "v~pcfile", name: "report.doc", type: "file", parentUid: "v~pc", trashed: new Date(2026, 0, 4) },
];

describe("the trash of My files", () => {
  it("splits the Trash view's uids into the photos volume and My files", () => {
    expect(byVolume(["p~1", "v~2", "p~3", "plain"], "p~root")).toEqual({ photos: ["p~1", "p~3", "plain"], files: ["v~2"] });
  });

  it("sends everything to the photos trash when the photos root names no volume", () => {
    expect(byVolume(["v~2"], "")).toEqual({ photos: ["v~2"], files: [] });
  });

  it("lists only what was trashed out of My files, the most recently trashed first", async () => {
    const items = await listMyFilesTrash(driveTrash(nodes));

    expect(items).toEqual([
      { uid: "v~new", name: "new.jpg", type: "file", mediaType: "image/jpeg", captureTime: new Date(2026, 0, 5).getTime(), tags: [], size: 2048 },
      { uid: "v~old", name: "old.txt", type: "file", mediaType: "text/plain", captureTime: new Date(2026, 0, 1).getTime(), tags: [], size: 0 },
    ]);
  });

  it("decrypts only the items new to the trash on a later read", async () => {
    const known = new Map();
    await listMyFilesTrash(driveTrash(nodes, []), undefined, known);
    const later = nodes.map((n) => (n.uid === "v~docs" ? { ...n, trashed: new Date(2026, 0, 7) } : n));
    const client = driveTrash(later, []);

    const items = await listMyFilesTrash(client, undefined, known);

    expect(client.calls.read).toEqual(["v~docs"]);
    expect(items.map((i) => i.uid)).toEqual(["v~docs", "v~new", "v~old"]);
  });

  it("drops an item from a later read once it has left the trash", async () => {
    const known = new Map();
    await listMyFilesTrash(driveTrash(nodes), undefined, known);
    const restored = nodes.map((n) => (n.uid === "v~old" ? { ...n, trashed: undefined } : n));

    const items = await listMyFilesTrash(driveTrash(restored), undefined, known);

    expect(items.map((i) => i.uid)).toEqual(["v~new"]);
  });

  it("never decrypts a trashed item on another volume", async () => {
    const client = driveTrash([...nodes, { uid: "w~theirs", name: "theirs.txt", type: "file", parentUid: "w~x", trashed: new Date(2026, 0, 2) }]);

    await listMyFilesTrash(client);

    expect(client.calls.read).not.toContain("w~theirs");
  });

  it("reads an item again when a folder above it could not be read", async () => {
    const known = new Map();
    const flaky = driveTrash(nodes);
    const getNode = flaky.getNode;
    flaky.getNode = async (uid: string) => (uid === "v~docs" ? Promise.reject(new Error("offline")) : getNode(uid));
    await listMyFilesTrash(flaky, undefined, known);

    const items = await listMyFilesTrash(driveTrash(nodes), undefined, known);

    expect(items.map((i) => i.uid)).toEqual(["v~new", "v~old"]);
  });

  it("leaves the app's own folder out when it is trashed whole", async () => {
    const appTrashed = nodes.map((n) => (n.uid === "v~app" ? { ...n, trashed: new Date(2026, 0, 6) } : n));

    const items = await listMyFilesTrash(driveTrash(appTrashed));

    expect(items.map((i) => i.uid)).toEqual(["v~new", "v~old"]);
  });

  it("restores only items of My files still in the trash", async () => {
    const client = driveTrash(nodes);

    await restoreMyFiles(client, ["v~old", "v~pcfile", "v~docs"]);

    expect(client.calls.restored).toEqual(["v~old"]);
  });

  it("deletes forever only items of My files still in the trash", async () => {
    const client = driveTrash(nodes);

    const results = await deleteMyFilesForever(client, ["v~new", "v~backup", "v~docs"]);

    expect(client.calls.deleted).toEqual(["v~new"]);
    expect(results).toEqual([{ uid: "v~new", ok: true }]);
  });

  it("deletes nothing when none of the uids is in the trash", async () => {
    const client = driveTrash(nodes);

    expect(await deleteMyFilesForever(client, ["v~docs"])).toEqual([]);
    expect(client.calls.deleted).toEqual([]);
  });

  it("counts the uids the trash still holds", async () => {
    expect(await countMyFilesTrashed(driveTrash(nodes), ["v~old", "v~docs", "v~new"])).toBe(2);
  });
});

describe("the trash of the account's computers", () => {
  const pc = [{ root: "v~pc", name: "homepc" }];
  const deeper: Node[] = [
    ...nodes,
    { uid: "v~pcdocs", name: "Docs", type: "folder", parentUid: "v~pc" },
    { uid: "v~pcnote", name: "note.txt", type: "file", parentUid: "v~pcdocs", trashed: new Date(2026, 0, 6) },
  ];

  it("lists what was trashed on a computer with the computer and folders it was in", async () => {
    const items = await listMyFilesTrash(driveTrash(deeper, pc));

    expect(items.map((i) => [i.uid, i.origin])).toEqual([
      ["v~pcnote", ["homepc", "Docs"]],
      ["v~new", undefined],
      ["v~pcfile", ["homepc"]],
      ["v~old", undefined],
    ]);
  });

  it("leaves out a folder outside My files that is on no computer", async () => {
    const items = await listMyFilesTrash(driveTrash(deeper, [{ root: "v~elsewhere", name: "other" }]));

    expect(items.map((i) => i.uid)).toEqual(["v~new", "v~old"]);
  });

  it("lists a computer's items on a later read when the computers could not be read before", async () => {
    const known = new Map();
    await listMyFilesTrash(driveTrash(deeper), undefined, known);

    const items = await listMyFilesTrash(driveTrash(deeper, pc), undefined, known);

    expect(items.map((i) => i.uid)).toEqual(["v~pcnote", "v~new", "v~pcfile", "v~old"]);
  });

  it("restores and deletes forever an item trashed on a computer", async () => {
    const client = driveTrash(deeper, pc);

    await restoreMyFiles(client, ["v~pcnote"]);
    await deleteMyFilesForever(client, ["v~pcfile"]);

    expect(client.calls).toMatchObject({ restored: ["v~pcnote"], deleted: ["v~pcfile"] });
  });
});
