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

import { MyFilesBrowser, NOT_FOUND, PROTECTED } from "./myFilesBrowse.ts";
import { ProtonSession } from "./session.ts";
import { maySharedWrite, READ_ONLY, sharedBy, sharedPlace, sharedRole, sharedUid } from "./myFilesShared.ts";

type Node = { uid: string; name: string; type: "file" | "folder"; parentUid?: string; membership?: any };

/** My files on volume `me`, a folder another account shares on volume `them`, and what each walk names. */
function sharedDrive(nodes: Node[], out: string[], withMe: string[], kept?: any) {
  const all = new Map(nodes.map((n) => [n.uid, n]));
  const entity = (n: Node) => ({
    uid: n.uid,
    parentUid: n.parentUid,
    name: { ok: true, value: n.name },
    type: n.type,
    ...(n.membership ? { membership: n.membership } : {}),
  });
  const renamed: string[] = [];
  const trashed: string[] = [];
  const made: string[] = [];
  const client = {
    renamed,
    trashed,
    made,
    getMyFilesRootFolder: async () => entity(all.get("me~root")!),
    getNode: async (uid: string) => {
      const n = all.get(uid);
      if (!n) throw new Error("no access");
      return entity(n);
    },
    iterateFolderChildren: async function* (uid: string) {
      for (const n of nodes) if (n.parentUid === uid) yield entity(n);
    },
    iterateNodes: async function* (uids: string[]) {
      for (const uid of uids) yield all.has(uid) ? entity(all.get(uid)!) : { missingUid: uid };
    },
    iterateSharedNodeUids: async function* () {
      yield* out;
    },
    iterateSharedWithMeNodeUids: async function* () {
      yield* withMe;
    },
    renameNode: async (uid: string, name: string) => {
      renamed.push(uid);
      return { ...entity(all.get(uid)!), name: { ok: true, value: name } };
    },
    trashNodes: async function* (uids: string[]) {
      for (const uid of uids) {
        trashed.push(uid);
        yield { uid, ok: true };
      }
    },
    createFolder: async (parentUid: string, name: string) => {
      made.push(`${parentUid}/${name}`);
      return entity({ uid: `${parentUid.split("~")[0]}~new`, name, type: "folder", parentUid });
    },
  };
  return new MyFilesBrowser(client, { mediaTypeOf: () => null, kept });
}

const membership = (role: string, by: string) => ({ role, sharedBy: { ok: true, value: by }, inviteTime: new Date(2026, 0, 2) });

const tree: Node[] = [
  { uid: "me~root", name: "", type: "folder" },
  { uid: "me~docs", name: "Docs", type: "folder", parentUid: "me~root" },
  { uid: "me~plan", name: "plan.txt", type: "file", parentUid: "me~docs" },
  { uid: "me~app", name: "Photos for Proton", type: "folder", parentUid: "me~root" },
  { uid: "me~backup", name: "backup.bin", type: "file", parentUid: "me~app" },
  { uid: "them~top", name: "Their top", type: "folder" },
  { uid: "them~trip", name: "Trip", type: "folder", parentUid: "them~top", membership: membership("editor", "anna@example.com") },
  { uid: "them~day1", name: "Day 1", type: "folder", parentUid: "them~trip" },
  { uid: "them~note", name: "note.txt", type: "file", parentUid: "them~day1" },
  { uid: "them~menu", name: "menu.pdf", type: "file", membership: membership("viewer", "ben@example.com") },
  { uid: "them~shelf", name: "Shelf", type: "folder", membership: membership("viewer", "ben@example.com") },
  { uid: "them~book", name: "book.txt", type: "file", parentUid: "them~shelf" },
];

describe("the Shared place of My files", () => {
  it("reads a list or a folder opened from one out of its uid", () => {
    expect(sharedPlace("shared-by-me")).toEqual({ side: "by" });
    expect(sharedPlace("shared-with-me:them~trip")).toEqual({ side: "with", uid: "them~trip" });
    expect(sharedPlace("shared-with-me:")).toBeNull();
    expect(sharedPlace("offline")).toBeNull();
    expect(sharedPlace(undefined)).toBeNull();
    expect(sharedUid("by", "me~docs")).toBe("shared-by-me:me~docs");
  });

  it("takes the role a share gives and counts one it cannot read as viewing only", () => {
    expect(sharedRole({ membership: { role: "admin" } })).toBe("admin");
    expect(sharedRole({ directRole: "editor" })).toBe("editor");
    expect(sharedRole({ directRole: "inherited" })).toBe("viewer");
    expect(sharedRole({})).toBe("viewer");
  });

  it("names who shared, verified or as claimed", () => {
    expect(sharedBy({ membership: { sharedBy: { ok: true, value: "a@example.com" } } })).toBe("a@example.com");
    expect(sharedBy({ membership: { sharedBy: { ok: false, error: { claimedAuthor: "b@example.com" } } } })).toBe("b@example.com");
    expect(sharedBy({})).toBe("");
  });

  it("lists what is shared out of My files without the app's own folder", async () => {
    const browser = sharedDrive(tree, ["me~docs", "me~backup", "me~gone"], []);

    const listing = await browser.browse("shared-by-me");

    expect(listing.folderUid).toBe("shared-by-me");
    expect(listing.items.map((i) => i.uid)).toEqual(["me~docs"]);
  });

  it("lists what others share with the role and who shared it", async () => {
    const browser = sharedDrive(tree, [], ["them~trip", "them~menu"]);

    const listing = await browser.browse("shared-with-me");

    expect(listing.items.map((i) => [i.name, i.role, i.sharedBy])).toEqual([
      ["Trip", "editor", "anna@example.com"],
      ["menu.pdf", "viewer", "ben@example.com"],
    ]);
  });

  it("opens a folder shared with the account with its path starting at the share", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);

    const listing = await browser.browse("shared-with-me:them~day1");

    expect(listing.folderUid).toBe("shared-with-me:them~day1");
    expect(listing.path).toEqual([
      { uid: "shared-with-me", name: "" },
      { uid: "shared-with-me:them~trip", name: "Trip" },
      { uid: "shared-with-me:them~day1", name: "Day 1" },
    ]);
    expect(listing.items).toEqual([expect.objectContaining({ uid: "them~note", role: "editor" })]);
  });

  it("opens a folder shared out of My files with its path starting at the shared folder", async () => {
    const browser = sharedDrive(tree, ["me~docs"], []);

    const listing = await browser.browse("shared-by-me:me~docs");

    expect(listing.path.map((p) => p.uid)).toEqual(["shared-by-me", "shared-by-me:me~docs"]);
    expect(listing.items.map((i) => i.uid)).toEqual(["me~plan"]);
  });

  it("keeps a folder of My files on disk but never one someone else shares", async () => {
    const put: string[] = [];
    const browser = sharedDrive(tree, [], ["them~trip"], { put: (listing: { folderUid: string }) => put.push(listing.folderUid) });

    await browser.browse("me~docs");
    await browser.browse("them~day1");

    expect(put).toEqual(["me~docs"]);
  });

  it("refuses a folder of My files no longer shared out", async () => {
    const browser = sharedDrive(tree, [], []);

    await expect(browser.browse("shared-by-me:me~docs")).rejects.toThrow(NOT_FOUND);
  });

  it("refuses a node of another volume no share reaches", async () => {
    const browser = sharedDrive(tree, [], ["them~menu"]);

    await expect(browser.browse("shared-with-me:them~top")).rejects.toThrow(PROTECTED);
  });

  it("lets an editor change only what an editor may: never the shared item's own place", () => {
    expect(maySharedWrite("editor", "place", false)).toBe(true);
    expect(maySharedWrite("admin", "place", false)).toBe(true);
    expect(maySharedWrite("editor", "place", true)).toBe(false);
    expect(maySharedWrite("editor", "into", true)).toBe(true);
    expect(maySharedWrite("editor", "content", true)).toBe(true);
  });

  it("lets a viewer change nothing", () => {
    expect(maySharedWrite("viewer", "content", false)).toBe(false);
    expect(maySharedWrite("viewer", "into", false)).toBe(false);
    expect(maySharedWrite("viewer", "place", false)).toBe(false);
  });

  it("marks the items shared with the account and gives a folder opened from them its role", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);

    const list = await browser.browse("shared-with-me");
    const folder = await browser.browse("shared-with-me:them~day1");

    expect(list.items).toEqual([expect.objectContaining({ uid: "them~trip", shareTop: true })]);
    expect(folder.role).toBe("editor");
    expect(folder.items[0].shareTop).toBeUndefined();
  });

  it("refuses every change to what a viewer reads", async () => {
    const browser = sharedDrive(tree, [], ["them~shelf"]);
    await browser.browse("shared-with-me");

    await expect(browser.rename("them~book", "new.txt")).rejects.toThrow(READ_ONLY);
    await expect(browser.trash(["them~book"])).rejects.toThrow(READ_ONLY);
    await expect(browser.createFolder("shared-with-me:them~shelf", "New")).rejects.toThrow(READ_ONLY);
    expect(browser.client.renamed).toEqual([]);
    expect(browser.client.trashed).toEqual([]);
    expect(browser.client.made).toEqual([]);
  });

  it("renames and trashes inside a share the account edits", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);
    await browser.browse("shared-with-me");

    await browser.rename("them~note", "new.txt");
    await browser.trash(["them~day1"]);

    expect(browser.client.renamed).toEqual(["them~note"]);
    expect(browser.client.trashed).toEqual(["them~day1"]);
  });

  it("makes a folder inside a share the account edits, the shared folder itself included", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);
    await browser.browse("shared-with-me");

    await browser.createFolder("shared-with-me:them~day1", "Photos");
    await browser.createFolder("them~trip", "Food");

    expect(browser.client.made).toEqual(["them~day1/Photos", "them~trip/Food"]);
  });

  it("never renames or trashes the item shared with an editor itself", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);
    await browser.browse("shared-with-me");

    await expect(browser.rename("them~trip", "Trip 2")).rejects.toThrow(READ_ONLY);
    await expect(browser.trash(["them~trip"])).rejects.toThrow(READ_ONLY);
    expect(browser.client.renamed).toEqual([]);
    expect(browser.client.trashed).toEqual([]);
  });

  it("shows a folder someone else shares, asked for by its own uid, as the Shared place does", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);

    const listing = await browser.browse("them~day1");

    expect(listing.folderUid).toBe("shared-with-me:them~day1");
    expect(listing.role).toBe("editor");
  });

  it("refuses every content change to what a viewer reads, and an upload into it", async () => {
    const browser = sharedDrive(tree, [], ["them~shelf"]);
    await browser.browse("shared-with-me");

    await expect(browser.saveText("them~book", Buffer.from("x"), "r1")).rejects.toThrow(READ_ONLY);
    await expect(browser.restoreVersion("them~book", "r0")).rejects.toThrow(READ_ONLY);
    await expect(browser.startUpload("shared-with-me:them~shelf", [])).rejects.toThrow(READ_ONLY);
  });

  it("starts an upload into a folder of a share the account edits", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);
    await browser.browse("shared-with-me");

    expect(await browser.startUpload("shared-with-me:them~day1", [])).toEqual({ started: true });
  });

  it("never moves into Photos what someone else shares", async () => {
    const session = new ProtonSession() as any;
    session.photos = {};
    session.sdkBase = {};
    session.myBrowser = { isOthers: (uid: string) => uid.startsWith("them~") };

    await expect(session.startMyFilesImport([], [{ uid: "them~note", folder: "Day 1" }], true)).rejects.toThrow(READ_ONLY);
  });

  it("makes nothing in a list of the Shared place", async () => {
    const browser = sharedDrive(tree, [], ["them~trip"]);

    await expect(browser.createFolder("shared-with-me", "New")).rejects.toThrow(PROTECTED);
    await expect(browser.startUpload("shared-with-me", [])).rejects.toThrow(PROTECTED);
  });

  it("still changes what the account shares out", async () => {
    const browser = sharedDrive(tree, ["me~docs"], []);

    await browser.rename("me~plan", "plan2.txt");

    expect(browser.client.renamed).toEqual(["me~plan"]);
  });
});

class ProtonDriveError extends Error {
  name = "ProtonDriveError";
}

class ConnectionError extends Error {
  name = "ConnectionError";
}

/** What goes wrong on the next reads: one volume's nodes, or the list of shared uids itself. */
type Trouble = { volume?: string; error?: Error; feed?: Error };

/** The browser over `sharedDrive`, its reads failing as `trouble` says when they run. */
function troubledDrive(nodes: Node[], out: string[], withMe: string[], trouble: Trouble) {
  const browser = sharedDrive(nodes, out, withMe);
  const client = browser.client as any;
  const readNodes = client.iterateNodes;
  const readWithMe = client.iterateSharedWithMeNodeUids;
  client.iterateNodes = async function* (uids: string[]) {
    if (trouble.volume && uids[0]?.startsWith(`${trouble.volume}~`)) throw trouble.error;
    yield* readNodes(uids);
  };
  client.iterateSharedWithMeNodeUids = async function* () {
    if (trouble.feed) throw trouble.feed;
    yield* readWithMe();
  };
  return browser;
}

const annTree: Node[] = [
  ...tree,
  { uid: "ann~album", name: "Album", type: "folder", membership: membership("editor", "ann@example.com") },
  { uid: "ann~pic", name: "pic.txt", type: "file", parentUid: "ann~album" },
];

const uidsOf = (listing: { items: { uid: string }[] } | null) => listing?.items.map((i) => i.uid);

describe("the Shared place of My files when a share fails", () => {
  it("drops a share no longer listed once the whole list reads", async () => {
    const withMe = ["them~menu", "ann~album"];
    const browser = troubledDrive(annTree, [], withMe, {});
    await browser.browse("shared-with-me");
    withMe.splice(1);

    const listing = await browser.browse("shared-with-me", undefined, true);

    expect(uidsOf(listing)).toEqual(["them~menu"]);
  });

  it("keeps the last row of a share that fails on its own and lists the rest", async () => {
    const trouble: Trouble = {};
    const browser = troubledDrive(annTree, [], ["them~menu", "ann~album"], trouble);
    await browser.browse("shared-with-me");
    Object.assign(trouble, { volume: "ann", error: new ProtonDriveError("Some items could not be loaded") });

    const listing = await browser.browse("shared-with-me", undefined, true);

    expect(uidsOf(listing)).toEqual(["ann~album", "them~menu"]);
    expect(listing.items[0]).toEqual(expect.objectContaining({ role: "editor", sharedBy: "ann@example.com" }));
  });

  it("leaves out a failing share it never listed and lists the rest", async () => {
    const browser = troubledDrive(annTree, [], ["them~menu", "ann~album"], { volume: "ann", error: new ProtonDriveError("locked") });

    const listing = await browser.browse("shared-with-me");

    expect(uidsOf(listing)).toEqual(["them~menu"]);
  });

  it("still opens a folder of a share kept from the last read, with its role", async () => {
    const trouble: Trouble = {};
    const browser = troubledDrive(annTree, [], ["ann~album"], trouble);
    await browser.browse("shared-with-me");
    Object.assign(trouble, { volume: "ann", error: new ProtonDriveError("locked") });
    await browser.browse("shared-with-me", undefined, true);

    const listing = await browser.browse("shared-with-me:ann~album");

    expect(listing.role).toBe("editor");
    expect(uidsOf(listing)).toEqual(["ann~pic"]);
  });

  it("throws when the list itself fails and keeps the last list to show, even after a refresh", async () => {
    const trouble: Trouble = {};
    const browser = troubledDrive(annTree, [], ["them~menu", "ann~album"], trouble);
    await browser.browse("shared-with-me");
    browser.invalidate();
    trouble.feed = new ConnectionError("offline");

    await expect(browser.browse("shared-with-me")).rejects.toThrow("offline");

    expect(uidsOf(browser.kept("shared-with-me"))).toEqual(["ann~album", "them~menu"]);
  });

  it("still keeps a failing share's row on the first good read after the list failed", async () => {
    const trouble: Trouble = {};
    const browser = troubledDrive(annTree, [], ["them~menu", "ann~album"], trouble);
    await browser.browse("shared-with-me");
    trouble.feed = new ConnectionError("offline");
    await expect(browser.browse("shared-with-me", undefined, true)).rejects.toThrow("offline");
    Object.assign(trouble, { feed: undefined, volume: "ann", error: new ProtonDriveError("locked") });

    const listing = await browser.browse("shared-with-me", undefined, true);

    expect(uidsOf(listing)).toEqual(["ann~album", "them~menu"]);
  });

  it("throws when a share fails for an unknown reason", async () => {
    const browser = troubledDrive(annTree, [], ["them~menu", "ann~album"], { volume: "ann", error: new TypeError("broken") });

    await expect(browser.browse("shared-with-me")).rejects.toThrow("broken");
  });

  it("keeps what the account shares out when its own volume fails on its own", async () => {
    const trouble: Trouble = {};
    const browser = troubledDrive(annTree, ["me~docs"], [], trouble);
    await browser.browse("shared-by-me");
    Object.assign(trouble, { volume: "me", error: new ProtonDriveError("locked") });

    const listing = await browser.browse("shared-by-me", undefined, true);

    expect(uidsOf(listing)).toEqual(["me~docs"]);
  });
});
