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

import { parseSyncedFolders, serializeSyncedFolders, SyncedFolderList, type SyncedFolder } from "./computerSyncStore.ts";

const folder = (id: string, extra: Partial<SyncedFolder> = {}): SyncedFolder => ({
  id,
  localPath: `/home/me/${id}`,
  name: id,
  driveFolderUid: `v~f-${id}`,
  deviceUid: "d1",
  paused: false,
  addedMs: 1000,
  last: null,
  differs: [],
  conflicts: [],
  held: null,
  approved: [],
  ...extra,
});

function memoryFile(initial: Buffer | null = null) {
  const file: { bytes: Buffer | null | undefined; writes: number } = { bytes: initial, writes: 0 };
  return {
    file,
    io: {
      read: () => file.bytes,
      write: (plain: Buffer) => {
        file.bytes = plain;
        file.writes++;
      },
    },
  };
}

describe("parseSyncedFolders", () => {
  it("reads back the real path of a folder reached through the document portal", () => {
    const list = [folder("a", { localPath: "/run/user/0/doc/1289e594/a", hostPath: "/root/a" })];

    expect(parseSyncedFolders(serializeSyncedFolders(list))).toEqual(list);
  });

  it("drops a real path kept for a folder that is not the portal's", () => {
    const [read] = parseSyncedFolders(serializeSyncedFolders([folder("a", { hostPath: "/root/elsewhere" })]));

    expect(read.hostPath).toBeUndefined();
  });

  it("reads back what was written", () => {
    const list = [
      folder("a", { paused: true, differs: ["x.txt"] }),
      folder("b", { last: { phase: "error", atMs: 5, problem: "upload_failed", progress: { filesTotal: 3, filesDone: 2, bytesTotal: 30, bytesDone: 20, same: 1, differs: 0, failed: 1 } } }),
    ];

    expect(parseSyncedFolders(serializeSyncedFolders(list))).toEqual(list);
  });

  it("answers an empty list for no file or a damaged one", () => {
    expect(parseSyncedFolders(null)).toEqual([]);
    expect(parseSyncedFolders("{not json")).toEqual([]);
    expect(parseSyncedFolders('{"folders": 5}')).toEqual([]);
  });

  it("drops an entry missing its path, its Drive folder or its device", () => {
    const text = JSON.stringify({ folders: [{ id: "a", localPath: "", driveFolderUid: "f", deviceUid: "d" }, folder("b")] });

    expect(parseSyncedFolders(text).map((f) => f.id)).toEqual(["b"]);
  });

  it("keeps the first of two entries with the same id", () => {
    const text = JSON.stringify({ folders: [folder("a", { name: "first" }), folder("a", { name: "second" })] });

    expect(parseSyncedFolders(text).map((f) => f.name)).toEqual(["first"]);
  });

  it("forgets a last run it does not know", () => {
    const text = JSON.stringify({ folders: [{ ...folder("a"), last: { phase: "half", atMs: 1 } }] });

    expect(parseSyncedFolders(text)[0].last).toBeNull();
  });

  it("drops a problem it does not know but keeps the run", () => {
    const text = JSON.stringify({ folders: [{ ...folder("a"), last: { phase: "error", atMs: 1, problem: "melted", progress: {} } }] });

    expect(parseSyncedFolders(text)[0].last).toEqual({
      phase: "error",
      atMs: 1,
      progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesDone: 0, same: 0, differs: 0, failed: 0 },
    });
  });

  it("reads back conflicts, held deletes and another computer's folder", () => {
    const list = [
      folder("a", {
        foreign: true,
        sourceName: "Laptop",
        conflicts: [{ rel: "a.txt", copy: "a (# Edit conflict 2024-05-17 ab12 #).txt", atMs: 7 }],
        held: { side: "drive", count: 25, keys: ["A"] },
        approved: [
          { side: "here", count: 21, keys: ["x", "y"] },
          { side: "drive", count: 22, keys: ["z"] },
        ],
        last: { phase: "held", atMs: 9, progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesDone: 0, same: 0, differs: 0, failed: 0 } },
      }),
    ];

    expect(parseSyncedFolders(serializeSyncedFolders(list))).toEqual(list);
  });

  it("reads a confirmed batch written as one batch, and keeps the last one of each side", () => {
    const one = JSON.stringify({ folders: [{ ...folder("a"), approved: { side: "here", count: 21, keys: ["x"] } }] });
    const many = JSON.stringify({
      folders: [
        {
          ...folder("a"),
          approved: [
            { side: "here", count: 21, keys: ["x"] },
            { side: "here", count: 22, keys: ["y"] },
            { side: "moon", count: 1, keys: [] },
          ],
        },
      ],
    });

    expect(parseSyncedFolders(one)[0].approved).toEqual([{ side: "here", count: 21, keys: ["x"] }]);
    expect(parseSyncedFolders(many)[0].approved).toEqual([{ side: "here", count: 22, keys: ["y"] }]);
  });

  it("drops a held batch for a side it does not know", () => {
    const text = JSON.stringify({ folders: [{ ...folder("a"), held: { side: "moon", count: 3, keys: [] } }] });

    expect(parseSyncedFolders(text)[0].held).toBeNull();
  });

  it("keeps at most 200 differing paths", () => {
    const text = JSON.stringify({ folders: [{ ...folder("a"), differs: Array.from({ length: 250 }, (_, i) => `f${i}`) }] });

    expect(parseSyncedFolders(text)[0].differs).toHaveLength(200);
  });
});

describe("SyncedFolderList", () => {
  it("writes a folder put in and reads it from the file in a new list", () => {
    const { io } = memoryFile();
    new SyncedFolderList(io).put(folder("a"));

    expect(new SyncedFolderList(io).all()).toEqual([folder("a")]);
  });

  it("replaces a folder put in again under its id", () => {
    const { io } = memoryFile();
    const list = new SyncedFolderList(io);
    list.put(folder("a"));
    list.put(folder("a", { paused: true }));

    expect(list.all()).toEqual([folder("a", { paused: true })]);
  });

  it("changes one folder and leaves the others", () => {
    const { io } = memoryFile();
    const list = new SyncedFolderList(io);
    list.put(folder("a"));
    list.put(folder("b"));

    list.update("b", (f) => ({ ...f, paused: true }));

    expect(list.all().map((f) => f.paused)).toEqual([false, true]);
  });

  it("answers null for a change to a folder it does not hold, and writes nothing", () => {
    const { io, file } = memoryFile();
    const list = new SyncedFolderList(io);

    expect(list.update("x", (f) => f)).toBeNull();
    expect(file.writes).toBe(0);
  });

  it("removes a folder and says whether it held it", () => {
    const { io } = memoryFile();
    const list = new SyncedFolderList(io);
    list.put(folder("a"));

    expect(list.remove("a")).toBe(true);
    expect(list.remove("a")).toBe(false);
    expect(new SyncedFolderList(io).all()).toEqual([]);
  });

  it("never takes a locked store for an empty list, and writes nothing into it", () => {
    const { io, file } = memoryFile(serializeSyncedFolders([folder("a")]));
    const saved = file.bytes;
    file.bytes = undefined;
    const list = new SyncedFolderList(io);

    expect(list.all()).toEqual([]);
    expect(list.update("a", (f) => ({ ...f, paused: true }))).toBeNull();
    expect(() => list.put(folder("b"))).toThrow();
    file.bytes = saved;
    expect(list.all().map((f) => f.id)).toEqual(["a"]);
  });

  it("hands out copies, so a change made to one is not saved", () => {
    const { io } = memoryFile();
    const list = new SyncedFolderList(io);
    list.put(folder("a"));

    list.all()[0].differs.push("x");

    expect(list.get("a")?.differs).toEqual([]);
  });
});
