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

import { MyFilesBrowser, PROTECTED } from "./myFilesBrowse.ts";
import { MyFilesMover } from "./myFilesMove.ts";
import { READ_ONLY } from "./myFilesShared.ts";
import { ProtonSession } from "./session.ts";

type Node = { uid: string; parentUid?: string; name: string; type: "file" | "folder" };

/** My files and a computer on volume v1, the photos on volume pv; every write any client makes is recorded. */
function account() {
  const nodes = new Map<string, Node>(
    [
      { uid: "v1~root", name: "root", type: "folder" },
      { uid: "v1~work", parentUid: "v1~root", name: "Work", type: "folder" },
      { uid: "v1~mine", parentUid: "v1~work", name: "mine.txt", type: "file" },
      { uid: "v1~pcroot", name: "pc", type: "folder" },
      { uid: "v1~docs", parentUid: "v1~pcroot", name: "Documents", type: "folder" },
      { uid: "v1~notes", parentUid: "v1~docs", name: "notes.txt", type: "file" },
      { uid: "pv~proot", name: "photos", type: "folder" },
      { uid: "pv~p1", parentUid: "pv~proot", name: "p1.jpg", type: "file" },
    ].map((n) => [n.uid, n as Node]),
  );
  const writes: string[] = [];
  const view = (n: Node) => ({ uid: n.uid, parentUid: n.parentUid, name: { ok: true, value: n.name }, type: n.type });
  const getNode = async (uid: string) => {
    const n = nodes.get(uid);
    if (!n) throw new Error("Node not found");
    return view(n);
  };
  const results = (what: string, uids: string[]) =>
    (async function* () {
      for (const uid of uids) {
        writes.push(`${what} ${uid}`);
        yield { uid, ok: true };
      }
    })();
  const drive: any = {
    getMyFilesRootFolder: async () => view(nodes.get("v1~root")!),
    getNode,
    iterateDevices: async function* () {
      yield { uid: "dev1", type: "Windows", name: { ok: true, value: "homepc" }, rootFolderUid: "v1~pcroot", creationTime: new Date(0) };
    },
    iterateFolderChildren: async function* (parent: string) {
      for (const n of nodes.values()) if (n.parentUid === parent) yield view(n);
    },
    trashNodes: (uids: string[]) => results("trash", uids),
    moveNodes: (uids: string[]) => results("move", uids),
    copyNodes: (items: { uid: string }[]) => results("copy", items.map((i) => i.uid)),
    getAvailableName: async (_parent: string, name: string) => name,
    renameNode: async (uid: string) => void writes.push(`rename ${uid}`),
  };
  const photos: any = {
    getMyPhotosRootFolder: async () => view(nodes.get("pv~proot")!),
    getNode,
    trashNodes: (uids: string[]) => results("trash", uids),
    renameNode: async (uid: string, name: string) => {
      writes.push(`rename ${uid}`);
      return { uid, name: { ok: true, value: name } };
    },
    updatePhotos: (updates: { nodeUid: string }[]) => results("favorite", updates.map((u) => u.nodeUid)),
  };
  const session = new ProtonSession() as any;
  session.photos = photos;
  session.sdkBase = {};
  session.myFiles = drive;
  session.myBrowser = new MyFilesBrowser(drive, { mediaTypeOf: () => "text/plain" });
  return { session, drive, writes };
}

describe("writes on a computer's synced folders", () => {
  it("trashes the photos asked for and refuses the item on a computer", async () => {
    const { session, writes } = account();

    const out = await session.trashPhotos(["pv~p1", "v1~notes"]);

    expect(out).toEqual([
      { uid: "v1~notes", ok: false, error: READ_ONLY },
      { uid: "pv~p1", ok: true },
    ]);
    expect(writes).toEqual(["trash pv~p1"]);
  });

  it("trashes an item of My files through the same call", async () => {
    const { session, writes } = account();

    expect(await session.trashPhotos(["v1~mine"])).toEqual([{ uid: "v1~mine", ok: true }]);
    expect(writes).toEqual(["trash v1~mine"]);
  });

  it("refuses to rename, favourite or put in an album an item on a computer", async () => {
    const { session, writes } = account();

    await expect(session.renamePhoto("v1~notes", "x.txt")).rejects.toThrow(READ_ONLY);
    await expect(session.setFavorite(["v1~notes"], true)).rejects.toThrow(READ_ONLY);
    await expect(session.addPhotosToAlbum("pv~album", ["v1~notes"])).rejects.toThrow(READ_ONLY);
    expect(writes).toEqual([]);
  });

  it("still renames a photo", async () => {
    const { session, writes } = account();

    await session.renamePhoto("pv~p1", "p2.jpg");

    expect(writes).toEqual(["rename pv~p1"]);
  });

  it("refuses every sharing change on a computer's item", async () => {
    const { session } = account();

    await expect(session.setPublicLink("v1~notes")).rejects.toThrow(READ_ONLY);
    await expect(session.removePublicLink("v1~notes")).rejects.toThrow(READ_ONLY);
    await expect(session.invitePeople("v1~docs", ["a@example.com"], "viewer")).rejects.toThrow(READ_ONLY);
    await expect(session.shareAlbum("v1~docs", ["a@example.com"], "viewer")).rejects.toThrow(READ_ONLY);
    await expect(session.setPersonRole("v1~docs", "a@example.com", "editor")).rejects.toThrow(READ_ONLY);
    await expect(session.resendInvitation("v1~docs", "inv")).rejects.toThrow(READ_ONLY);
    await expect(session.setEditorsCanShare("v1~docs", true)).rejects.toThrow(READ_ONLY);
    await expect(session.removePerson("v1~docs", "a@example.com")).rejects.toThrow(READ_ONLY);
    await expect(session.stopSharing("v1~pcroot")).rejects.toThrow(READ_ONLY);
  });

  it("refuses a new date, a lighter copy and a move into Photos of an item on a computer", async () => {
    const { session, writes } = account();

    await expect(session.startDateEdit([{ uid: "v1~notes", captureMs: 0 }])).rejects.toThrow(READ_ONLY);
    await expect(session.startCloudCompress(["v1~notes"])).rejects.toThrow(READ_ONLY);
    await expect(session.startMyFilesImport([{ uid: "v1~docs", name: "Documents" }], [], true)).rejects.toThrow(READ_ONLY);
    expect(writes).toEqual([]);
  });

  it("refuses to rename, edit or make a folder there through My files", async () => {
    const { session, writes } = account();
    const browser = session.myFilesBrowser();

    await expect(browser.rename("v1~notes", "x.txt")).rejects.toThrow(READ_ONLY);
    await expect(browser.createFolder("v1~docs", "New")).rejects.toThrow(READ_ONLY);
    await expect(session.myFilesSaveText("v1~notes", Buffer.from("x"), "r1")).rejects.toThrow(READ_ONLY);
    expect(writes).toEqual([]);
  });

  it("moves an item on a computer to the trash through My files", async () => {
    const { session, writes } = account();

    await session.myFilesTrash(["v1~notes"]);

    expect(writes).toEqual(["trash v1~notes"]);
  });

  it("moves and copies nothing out of a computer, and nothing into one", async () => {
    const { drive, writes } = account();
    const m = new MyFilesMover(drive, {});

    await m.moveItems({ uids: ["v1~notes"], targetUid: "v1~work" });
    await m.settled();
    expect(m.moveStatus().results).toEqual([{ uid: "v1~notes", ok: false, error: PROTECTED }]);
    await m.copyItems({ uids: ["v1~notes"], targetUid: "v1~work" });
    await m.settled();
    expect(m.moveStatus().results).toEqual([{ uid: "v1~notes", ok: false, error: PROTECTED }]);
    await expect(m.moveItems({ uids: ["v1~mine"], targetUid: "v1~docs" })).rejects.toThrow(PROTECTED);
    await expect(m.copyItems({ uids: ["v1~mine"], targetUid: "v1~docs" })).rejects.toThrow(PROTECTED);
    expect(writes).toEqual([]);
  });
});
