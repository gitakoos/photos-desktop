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

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { exportOfflineFile, exportOfflineFiles, type OfflineExportDeps } from "./myFilesOfflineExport.ts";
import { MyFilesPendingEdits } from "./myFilesPendingEdits.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function destination(): string {
  const dir = mkdtempSync(join(tmpdir(), "pfp-offline-export-"));
  dirs.push(dir);
  return dir;
}

/** list.txt kept as "milk"; note.txt kept as "old" with an edit "new" waiting; nothing else here. */
function local(): OfflineExportDeps {
  const kept: Record<string, { name: string; content: string }> = {
    list: { name: "list.txt", content: "milk" },
    note: { name: "note.txt", content: "old" },
  };
  const edits: Record<string, { name: string; content: string }> = { note: { name: "note.txt", content: "new" } };
  const write = (dest: string, content: string) => {
    writeFileSync(dest, content);
    return content.length;
  };
  return {
    pending: {
      pending: (uid) => edits[uid] ?? null,
      copyTo: async (uid, dest) => write(dest, edits[uid].content),
    },
    kept: (uid) => kept[uid] ?? null,
    copyKept: async (uid, dest) => write(dest, kept[uid].content),
  };
}

describe("saving a file kept offline to a folder", () => {
  it("writes the kept copy under the file's own name", async () => {
    const dir = destination();

    const done = await exportOfflineFile("list", dir, local());

    expect(done).toEqual({ uid: "list", path: join(dir, "list.txt"), name: "list.txt", size: 4, edited: false });
    expect(readFileSync(join(dir, "list.txt"), "utf8")).toBe("milk");
  });

  it("never writes over a file already there", async () => {
    const dir = destination();
    writeFileSync(join(dir, "list.txt"), "mine");
    writeFileSync(join(dir, "list (2).txt"), "mine too");

    const done = await exportOfflineFile("list", dir, local());

    expect(done.name).toBe("list (3).txt");
    expect(readFileSync(join(dir, "list.txt"), "utf8")).toBe("mine");
    expect(readFileSync(join(dir, "list (2).txt"), "utf8")).toBe("mine too");
    expect(readFileSync(join(dir, "list (3).txt"), "utf8")).toBe("milk");
  });

  it("writes the edit waiting for upload rather than the kept copy", async () => {
    const dir = destination();

    const done = await exportOfflineFile("note", dir, local());

    expect(done.edited).toBe(true);
    expect(readFileSync(join(dir, "note.txt"), "utf8")).toBe("new");
  });

  it("writes an edit queued in the pending edits, under the edit's name", async () => {
    const dir = destination();
    const blobs = new Map<string, Buffer>();
    const edits = new MyFilesPendingEdits({
      file: { read: () => null, write: () => {} },
      blobs: {
        open: (key) => {
          const parts: Buffer[] = [];
          return {
            write: (chunk) => void parts.push(Buffer.from(chunk)),
            finish: async () => (blobs.set(key, Buffer.concat(parts)), parts.length),
            abort: async () => {},
          };
        },
        has: (key) => blobs.has(key),
        read: async function* (key) {
          yield blobs.get(key)!;
        },
        copyTo: async (key, dest) => (writeFileSync(dest, blobs.get(key)!), blobs.get(key)!.length),
        remove: (key) => void blobs.delete(key),
      },
      client: () => null,
    });
    await edits.enqueue({
      uid: "list",
      name: "list.txt",
      parentUid: "notes",
      baseRevisionUid: "r1",
      content: (async function* () {
        yield Buffer.from("milk, eggs");
      })(),
      mediaType: "text/plain",
      modificationTime: 5000,
    });

    const done = await exportOfflineFile("list", dir, { ...local(), pending: edits });

    expect(done).toEqual({ uid: "list", path: join(dir, "list.txt"), name: "list.txt", size: 10, edited: true });
    expect(readFileSync(join(dir, "list.txt"), "utf8")).toBe("milk, eggs");
  });

  it("makes a name Windows refuses safe", async () => {
    const dir = destination();
    const deps = local();
    deps.kept = () => ({ name: "a:b?.txt" });

    const done = await exportOfflineFile("list", dir, deps);

    expect(done.name).toBe("a_b_.txt");
  });

  it("refuses a file with nothing kept here", async () => {
    const dir = destination();

    await expect(exportOfflineFile("other", dir, local())).rejects.toThrow("NOT_FOUND");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a destination that is not a folder", async () => {
    await expect(exportOfflineFile("list", join(destination(), "missing"), local())).rejects.toThrow("NOT_FOUND");
  });

  it("leaves no empty file behind when the copy fails", async () => {
    const dir = destination();
    const deps = local();
    deps.copyKept = async () => {
      throw new Error("unreadable");
    };

    await expect(exportOfflineFile("list", dir, deps)).rejects.toThrow("unreadable");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("saves each file of a choice and answers one that fails with its error", async () => {
    const dir = destination();

    const results = await exportOfflineFiles(["list", "other", "note"], dir, local());

    expect(results).toEqual([
      { uid: "list", path: join(dir, "list.txt"), name: "list.txt", size: 4, edited: false },
      { uid: "other", error: "NOT_FOUND" },
      { uid: "note", path: join(dir, "note.txt"), name: "note.txt", size: 3, edited: true },
    ]);
  });
});

describe("saving a folder kept offline to a folder", () => {
  /** Trip holding list.txt and Notes, Notes holding note.txt (edited here), an empty Empty and a file never read in. */
  function folders(): OfflineExportDeps {
    const tree: Record<string, { uid: string; kind: string; name: string }[]> = {
      trip: [
        { uid: "list", kind: "file", name: "list.txt" },
        { uid: "notes", kind: "folder", name: "Notes" },
      ],
      notes: [
        { uid: "note", kind: "file", name: "note.txt" },
        { uid: "empty", kind: "folder", name: "Empty" },
        { uid: "unread", kind: "file", name: "unread.txt" },
      ],
      empty: [],
    };
    const names: Record<string, string> = { trip: "Trip", notes: "Notes", empty: "Empty" };
    return {
      ...local(),
      folder: (uid) => (uid in names ? { name: names[uid] } : null),
      children: (uid) => tree[uid] ?? [],
    };
  }

  it("writes the folder with everything under it, each edit waiting in place of its kept copy", async () => {
    const dir = destination();

    const results = await exportOfflineFiles(["trip"], dir, folders());

    expect(readFileSync(join(dir, "Trip", "list.txt"), "utf8")).toBe("milk");
    expect(readFileSync(join(dir, "Trip", "Notes", "note.txt"), "utf8")).toBe("new");
    expect(readdirSync(join(dir, "Trip", "Notes", "Empty"))).toEqual([]);
    expect(results).toEqual([
      { uid: "list", path: join(dir, "Trip", "list.txt"), name: "list.txt", size: 4, edited: false },
      { uid: "note", path: join(dir, "Trip", "Notes", "note.txt"), name: "note.txt", size: 3, edited: true },
      { uid: "unread", error: "NOT_FOUND" },
    ]);
  });

  it("never writes into a folder already there", async () => {
    const dir = destination();
    mkdirSync(join(dir, "Trip"));
    writeFileSync(join(dir, "Trip", "list.txt"), "mine");

    await exportOfflineFiles(["trip"], dir, folders());

    expect(readFileSync(join(dir, "Trip", "list.txt"), "utf8")).toBe("mine");
    expect(readFileSync(join(dir, "Trip (2)", "list.txt"), "utf8")).toBe("milk");
  });

  it("refuses a destination that is not a folder", async () => {
    await expect(exportOfflineFiles(["trip"], join(destination(), "missing"), folders())).rejects.toThrow("NOT_FOUND");
  });
});
