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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ALREADY_SYNCED,
  BAD_NAME,
  ComputerSync,
  driveNameFor,
  folderSignature,
  insideRoot,
  inspectFolder,
  listLocal,
  localNameOk,
  NO_DEVICE,
  NOT_COPIED,
  NOT_EMPTY,
  OVERLAPS,
  pathsOverlap,
  samePath,
  walkLocal,
  writeRules,
  type LocalFile,
} from "./computerSync.ts";
import type { WatchPlan } from "./computerSyncPortal.ts";
import { SyncedFolderList, type SyncedFolder } from "./computerSyncStore.ts";
import { QUIET_MS, SCAN_MS, type FolderSignature, type Timers } from "./computerSyncWatch.ts";
import { NAME_TAKEN, NOT_FOUND } from "./myFilesBrowse.ts";
import type { DeviceEntry } from "./myFilesDevices.ts";
import { SyncIgnore } from "./syncIgnore.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pfp-computer-sync-"));
  temps.push(dir);
  return dir;
}

function write(root: string, rel: string, text = "x", mtime?: Date): void {
  const path = join(root, ...rel.split("/"));
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  if (mtime) utimesSync(path, mtime, mtime);
}

const read = (root: string, rel: string) => readFileSync(join(root, ...rel.split("/")), "utf8");
const there = (root: string, rel: string) => existsSync(join(root, ...rel.split("/")));

type FakeNode = { uid: string; parentUid: string; name: string; type: "file" | "folder"; content?: Buffer; rev: number; modified?: Date; trashed?: boolean };

function fakeDrive() {
  const nodes = new Map<string, FakeNode>();
  const devices: DeviceEntry[] = [];
  let next = 0;
  let offline = false;
  let failCopy = false;
  let copyDropsDeep = false;
  const calls = { deletedDevices: [] as string[], copied: [] as string[], createDevice: 0, createFolder: 0, uploads: [] as string[], revisions: [] as string[], trashed: [] as string[], renamed: [] as string[], moved: [] as string[], downloads: 0 };
  const childNamed = (parent: string, name: string) => [...nodes.values()].find((n) => n.parentUid === parent && n.name === name && !n.trashed);
  const sameName = () => Object.assign(new Error("A file or folder with that name already exists"), { code: 2500 });
  const down = () => Object.assign(new Error("offline"), { name: "ConnectionError" });
  const revOf = (n: FakeNode) => `r-${n.uid}-${n.rev}`;
  const client = {
    iterateFolderChildren: async function* (uid: string) {
      if (offline) throw down();
      for (const n of [...nodes.values()]) {
        if (n.parentUid !== uid) continue;
        yield {
          uid: n.uid,
          type: n.type,
          name: n.name.startsWith("!undecryptable") ? { ok: false, error: new Error("x") } : { ok: true, value: n.name },
          ...(n.trashed ? { trashTime: new Date() } : {}),
          ...(n.type === "file"
            ? {
                activeRevision: {
                  uid: revOf(n),
                  claimedSize: n.content?.length,
                  claimedModificationTime: n.modified,
                  claimedDigests: { sha1: createHash("sha1").update(n.content ?? Buffer.alloc(0)).digest("hex"), sha1Verified: false },
                },
              }
            : {}),
        };
      }
    },
    createFolder: async (parent: string, name: string) => {
      calls.createFolder++;
      if (childNamed(parent, name)) throw sameName();
      const uid = `f${next++}`;
      nodes.set(uid, { uid, parentUid: parent, name, type: "folder", rev: 0 });
      return { uid };
    },
    getNode: async (uid: string) => {
      if (offline) throw down();
      const n = nodes.get(uid) ?? (devices.some((d) => d.rootFolderUid === uid) ? { uid, type: "folder", name: "root", trashed: false } : null);
      if (!n) throw new Error("Node not found");
      return { uid, type: n.type, parentUid: (n as FakeNode).parentUid, name: { ok: true, value: n.name }, ...(n.trashed ? { trashTime: new Date() } : {}) };
    },
    getAvailableName: async (parent: string, name: string) => {
      let candidate = name;
      for (let i = 2; childNamed(parent, candidate); i++) candidate = `${name} (${i})`;
      return candidate;
    },
    createDevice: async (name: string, type: string) => {
      calls.createDevice++;
      const uid = `dev${next++}`;
      const rootFolderUid = `root-${uid}`;
      devices.push({ uid, name, kind: type === "Windows" ? "windows" : "linux", rootFolderUid });
      return { uid, type, rootFolderUid, creationTime: new Date() };
    },
    getMyFilesRootFolder: async () => ({ uid: "myroot" }),
    copyNodes: async function* (items: { uid: string; name: string }[], parent: string) {
      for (const { uid, name } of items) {
        if (failCopy) {
          yield { uid, ok: false, error: new Error("copy refused") };
          continue;
        }
        const copyUnder = (from: string, into: string, as: string, depth: number) => {
          const newUid = `c${next++}`;
          nodes.set(newUid, { ...nodes.get(from)!, uid: newUid, parentUid: into, name: as });
          if (copyDropsDeep && depth > 0) return newUid;
          for (const child of [...nodes.values()]) if (child.parentUid === from && !child.trashed) copyUnder(child.uid, newUid, child.name, depth + 1);
          return newUid;
        };
        const newUid = copyUnder(uid, parent, name, 0);
        calls.copied.push(name);
        yield { uid, ok: true, newUid };
      }
    },
    renameDevice: async (uid: string, name: string) => {
      const d = devices.find((x) => x.uid === uid)!;
      d.name = name;
      return { uid, name };
    },
    deleteDevice: async (uid: string) => {
      calls.deletedDevices.push(uid);
      devices.splice(devices.findIndex((d) => d.uid === uid), 1);
    },
    trashNodes: async function* (uids: string[]) {
      for (const uid of uids) {
        const n = nodes.get(uid);
        if (n) n.trashed = true;
        calls.trashed.push(n?.name ?? uid);
        yield { uid, ok: !!n };
      }
    },
    renameNode: async (uid: string, name: string) => {
      const n = nodes.get(uid)!;
      if (childNamed(n.parentUid, name)) throw sameName();
      calls.renamed.push(`${n.name}>${name}`);
      n.name = name;
      return { uid };
    },
    moveNodes: async function* (uids: string[], parent: string) {
      for (const uid of uids) {
        const n = nodes.get(uid)!;
        calls.moved.push(n.name);
        n.parentUid = parent;
        yield { uid, ok: true };
      }
    },
  };
  const addFolder = (parent: string, name: string) => {
    const uid = `f${next++}`;
    nodes.set(uid, { uid, parentUid: parent, name, type: "folder", rev: 0 });
    return uid;
  };
  const addFile = (parent: string, name: string, text: string, modified = new Date("2026-01-01T00:00:00Z")) => {
    const uid = `n${next++}`;
    nodes.set(uid, { uid, parentUid: parent, name, type: "file", content: Buffer.from(text), modified, rev: 1 });
    return uid;
  };
  const edit = (uid: string, text: string, modified = new Date("2026-02-01T00:00:00Z")) => {
    const n = nodes.get(uid)!;
    n.content = Buffer.from(text);
    n.modified = modified;
    n.rev++;
  };
  const upload = async (parentUid: string, file: LocalFile, _signal: AbortSignal, progress: (sent: number) => void, replaceUid?: string) => {
    const content = await readFile(file.path);
    if (replaceUid) {
      calls.revisions.push(file.rel);
      const n = nodes.get(replaceUid)!;
      n.content = content;
      n.modified = file.modified;
      n.rev++;
      return { uid: n.uid, rev: revOf(n) };
    }
    const name = file.rel.slice(file.rel.lastIndexOf("/") + 1);
    if (childNamed(parentUid, name)) throw new Error(NAME_TAKEN);
    progress(file.size);
    calls.uploads.push(file.rel);
    const uid = `n${next++}`;
    nodes.set(uid, { uid, parentUid, name, type: "file", content, modified: file.modified, rev: 1 });
    return { uid, rev: revOf(nodes.get(uid)!) };
  };
  const download = async (uid: string, path: string) => {
    calls.downloads++;
    await writeFile(path, nodes.get(uid)!.content!, { flag: "wx" });
  };
  const live = (uid: string) => !!nodes.get(uid) && !nodes.get(uid)!.trashed;
  const namesUnder = (parent: string): string[] => [...nodes.values()].filter((n) => n.parentUid === parent && !n.trashed).map((n) => n.name).sort();
  const find = (parent: string, name: string) => childNamed(parent, name);
  const text = (parent: string, name: string) => childNamed(parent, name)?.content?.toString();
  return {
    client,
    nodes,
    devices,
    calls,
    upload,
    download,
    addFile,
    addFolder,
    edit,
    live,
    namesUnder,
    find,
    text,
    setOffline: (v: boolean) => (offline = v),
    setFailCopy: (v: boolean) => (failCopy = v),
    setCopyDropsDeep: (v: boolean) => (copyDropsDeep = v),
  };
}

type Drive = ReturnType<typeof fakeDrive>;

/** How a test runs the engine's watching: its clock, its looks, and which folders are looked over. */
type WatchOpts = { timers?: Timers; signature?: FolderSignature; watchPlan?: (folder: SyncedFolder) => WatchPlan; platform?: NodeJS.Platform; beforeRecycle?: () => Promise<void> };

function setup(opts: { storedUid?: string | null; drive?: Drive } & WatchOpts = {}) {
  const drive = opts.drive ?? fakeDrive();
  let stored: string | null = opts.storedUid ?? null;
  let bytes: Buffer | null = null;
  let origins: string | null = null;
  const bases = new Map<string, Buffer>();
  const bin = tempDir();
  const recycled: string[] = [];
  const attention: { name: string; conflicts: number; held: unknown }[] = [];
  let ids = 0;
  const make = () =>
    new ComputerSync({
      client: drive.client,
      folders: new SyncedFolderList({ read: () => bytes, write: (plain) => (bytes = plain) }),
      device: { read: () => stored, write: (uid) => (stored = uid) },
      origins: { read: () => origins, write: (text) => (origins = text) },
      devices: async () => [...drive.devices],
      upload: drive.upload,
      download: drive.download,
      recycle: async (path) => {
        await opts.beforeRecycle?.();
        recycled.push(path);
        renameSync(path, join(bin, `${recycled.length}-${path.slice(path.lastIndexOf("\\") + 1).slice(path.lastIndexOf("/") + 1)}`));
      },
      base: {
        read: (id) => bases.get(id) ?? null,
        write: (id, plain) => void bases.set(id, plain),
        remove: (id) => void bases.delete(id),
      },
      changed: () => {},
      attention: (what) => attention.push(what),
      hostName: "DESKTOP-TEST",
      platform: opts.platform ?? "linux",
      now: () => new Date(2024, 4, 17, 12).getTime(),
      newId: () => `id${ids++}`,
      random: () => 0,
      watch: () => ({ close: () => {} }),
      timers: opts.timers ?? { set: () => 0, clear: () => {}, now: () => 0 },
      signature: opts.signature,
      watchPlan: opts.watchPlan,
    });
  const signedInAgain = () => {
    bytes = null;
    bases.clear();
    return make();
  };
  return { drive, sync: make(), again: make, signedInAgain, stored: () => stored, origins: () => origins, recycled, bin, attention, bases };
}

/** A folder added and synced once, with `files` written first. */
async function synced(files: Record<string, string>, opts: { drive?: Drive } & WatchOpts = {}) {
  const s = setup(opts);
  const pc = await s.sync.addThisPc();
  const root = tempDir();
  for (const [rel, text] of Object.entries(files)) write(root, rel, text, new Date("2026-01-01T00:00:00Z"));
  const added = await s.sync.addFolder(root);
  await s.sync.whenIdle();
  const run = async () => {
    s.sync.runAll();
    await s.sync.whenIdle();
  };
  return { ...s, pc, root, added, top: added.driveFolderUid, run };
}

describe("walkLocal", () => {
  it("lists folders before what is in them and files with their sizes", async () => {
    const root = tempDir();
    write(root, "a/b/c.txt", "hello");
    write(root, "top.txt", "1");

    const walk = await walkLocal(root, new SyncIgnore(false));

    expect(walk.dirs).toEqual(["a", "a/b"]);
    expect(walk.files.map((f) => [f.rel, f.size])).toEqual([
      ["a/b/c.txt", 5],
      ["top.txt", 1],
    ]);
  });

  it("leaves out system, temporary and lock files and what .protonignore names", async () => {
    const root = tempDir();
    write(root, ".protonignore", "*.log\nbuild/\n");
    write(root, "keep.txt");
    write(root, "run.log");
    write(root, "build/out.bin");
    write(root, "save.tmp");
    write(root, "~$lock.docx");
    write(root, "desktop.ini");
    write(root, "Thumbs.db");
    write(root, "sub/.DS_Store");
    write(root, "sub/inner.txt");

    const walk = await walkLocal(root, new SyncIgnore(false));

    expect(walk.files.map((f) => f.rel)).toEqual([".protonignore", "keep.txt", "sub/inner.txt"]);
    expect(walk.dirs).toEqual(["sub"]);
  });

  it("reads a nested .protonignore for its own folder only", async () => {
    const root = tempDir();
    write(root, "docs/.protonignore", "*.pdf\n");
    write(root, "docs/a.pdf");
    write(root, "b.pdf");

    const walk = await walkLocal(root, new SyncIgnore(false));

    expect(walk.files.map((f) => f.rel)).toEqual(["b.pdf", "docs/.protonignore"]);
  });

  it("never follows a link to a folder", async () => {
    const root = tempDir();
    const outside = tempDir();
    write(outside, "secret.txt");
    write(root, "real.txt");
    symlinkSync(outside, join(root, "linked"), "junction");

    const walk = await walkLocal(root, new SyncIgnore(false));

    expect(walk.files.map((f) => f.rel)).toEqual(["real.txt"]);
    expect(walk.dirs).toEqual([]);
  });
});

describe("folderSignature", () => {
  it("stays the same while nothing in the folder changed", async () => {
    const root = tempDir();
    write(root, "a.txt", "one", new Date("2026-01-01T00:00:00Z"));

    expect(await folderSignature(root, "linux")).toEqual(await folderSignature(root, "linux"));
  });

  it("changes when a file is added, edited or removed", async () => {
    const root = tempDir();
    write(root, "a.txt", "one", new Date("2026-01-01T00:00:00Z"));
    const first = await folderSignature(root, "linux");
    write(root, "sub/b.txt", "two", new Date("2026-01-01T00:00:00Z"));
    const added = await folderSignature(root, "linux");
    write(root, "a.txt", "one more", new Date("2026-01-01T00:00:00Z"));
    const edited = await folderSignature(root, "linux");
    rmSync(join(root, "sub", "b.txt"));
    const removed = await folderSignature(root, "linux");

    expect(new Set([first, added, edited, removed].map((f) => f?.text)).size).toBe(4);
  });

  it("does not change for a file the rules leave out", async () => {
    const root = tempDir();
    write(root, ".protonignore", "/cache/\n", new Date("2026-01-01T00:00:00Z"));
    const before = await folderSignature(root, "linux");
    write(root, "cache/x.bin", "x");

    expect(await folderSignature(root, "linux")).toEqual(before);
  });

  it("is null for a folder that is not there", async () => {
    expect(await folderSignature(join(tempDir(), "missing"), "linux")).toBeNull();
  });
});

describe("paths", () => {
  it("sees a folder inside another, and the same folder, as overlapping", () => {
    expect(pathsOverlap("/home/me/docs", "/home/me/docs/sub", false)).toBe(true);
    expect(pathsOverlap("/home/me/docs/sub", "/home/me/docs", false)).toBe(true);
    expect(pathsOverlap("/home/me/docs", "/home/me/docs/", false)).toBe(true);
  });

  it("does not take a folder whose name only starts the same as overlapping", () => {
    expect(pathsOverlap("/home/me/docs", "/home/me/docs2", false)).toBe(false);
  });

  it("matches case only where the disk ignores it", () => {
    expect(samePath("/home/me/Docs", "/home/me/docs", true)).toBe(true);
    expect(samePath("/home/me/Docs", "/home/me/docs", false)).toBe(false);
  });

  it("names a folder on Drive after the folder", () => {
    expect(driveNameFor("/home/me/Pictures")).toBe("Pictures");
  });
});

describe("the folder dialog's reads", () => {
  it("lists one level, folders first, without links or files always left out", async () => {
    const root = tempDir();
    write(root, "b.txt", "bb");
    write(root, "a/inner.txt");
    write(root, "Thumbs.db");
    write(root, "~$doc.docx");
    symlinkSync(tempDir(), join(root, "link"), "junction");

    expect(await listLocal(root, "")).toEqual([
      { name: "a", kind: "dir" },
      { name: "b.txt", kind: "file", size: 2 },
    ]);
    expect(await listLocal(root, "a")).toEqual([{ name: "inner.txt", kind: "file", size: 1 }]);
  });

  it("refuses a path that steps outside the folder", async () => {
    const root = tempDir();

    await expect(listLocal(root, "../x")).rejects.toThrow(NOT_FOUND);
    expect(insideRoot(root, "a/../../b")).toBeNull();
  });

  it("counts what a folder holds and reads its rules", async () => {
    const root = tempDir();
    write(root, "a.txt", "aaa");
    write(root, "sub/b.txt", "bb");
    write(root, ".protonignore", "*.log");
    write(root, "x.log", "zzzz");

    expect(await inspectFolder(root)).toEqual({ files: 3, bytes: 10, complete: true, rules: "*.log" });
  });

  it("says when it stopped counting early", async () => {
    const root = tempDir();
    write(root, "a.txt");
    write(root, "b.txt");
    write(root, "c.txt");

    const seen = await inspectFolder(root, 2);

    expect(seen.complete).toBe(false);
    expect(seen.files).toBe(2);
  });

  it("answers no rules for a folder without a rules file", async () => {
    expect((await inspectFolder(tempDir())).rules).toBeNull();
  });
});

describe("writeRules", () => {
  it("makes no rules file for no rules", async () => {
    const root = tempDir();

    await writeRules(root, "  ");

    expect(existsSync(join(root, ".protonignore"))).toBe(false);
  });

  it("writes the rules file, and writes it over with new rules", async () => {
    const root = tempDir();
    await writeRules(root, "*.log");

    await writeRules(root, "/Videos/raw/");

    expect(readFileSync(join(root, ".protonignore"), "utf8")).toBe("/Videos/raw/");
  });
});

describe("the folder dialog's tree and the written rules", () => {
  it("marks what the written rules leave out, its own given and a subfolder's read", async () => {
    const root = tempDir();
    write(root, "a.psd");
    write(root, "b.txt");
    write(root, "sub/.protonignore", "*.txt\n");
    write(root, "sub/c.txt");
    write(root, "sub/d.jpg");

    expect(await listLocal(root, "", "*.psd\n", "linux")).toEqual([
      { name: "sub", kind: "dir" },
      { name: ".protonignore", kind: "file", size: 0 },
      { name: "a.psd", kind: "file", size: 1, ruled: true },
      { name: "b.txt", kind: "file", size: 1 },
    ].filter((e) => e.name !== ".protonignore"));
    expect((await listLocal(root, "sub", "*.psd\n", "linux")).map((e) => [e.name, !!e.ruled])).toEqual([
      [".protonignore", false],
      ["c.txt", true],
      ["d.jpg", false],
    ]);
  });

  it("marks nothing without rules given", async () => {
    const root = tempDir();
    write(root, "a.psd");

    expect(await listLocal(root, "")).toEqual([{ name: "a.psd", kind: "file", size: 1 }]);
  });
});

describe("localNameOk", () => {
  it("refuses on Windows the names its disks cannot hold", () => {
    for (const name of ["a:b", "a?", "con", "COM1.txt", "trailing.", "trailing ", "a|b"]) expect(localNameOk(name, "win32")).toBe(false);
    expect(localNameOk("report.docx", "win32")).toBe(true);
  });

  it("takes them on Linux, but never a slash", () => {
    expect(localNameOk("a:b", "linux")).toBe(true);
    expect(localNameOk("a/b", "linux")).toBe(false);
  });
});

describe("ComputerSync: this computer and its folders", () => {
  it("adds this computer once and keeps its uid", async () => {
    const { sync, drive, stored } = setup();

    const first = await sync.addThisPc();
    const second = await sync.addThisPc();

    expect(drive.calls.createDevice).toBe(1);
    expect(second.uid).toBe(first.uid);
    expect(stored()).toBe(first.uid);
    expect(first.name).toBe("DESKTOP-TEST");
  });

  it("does not take a computer of the same name for this one", async () => {
    const drive = fakeDrive();
    drive.devices.push({ uid: "other", name: "DESKTOP-TEST", kind: "windows", rootFolderUid: "root-other" });
    const { sync } = setup({ drive });

    const overview = await sync.overview();

    expect(overview.thisPc).toBeNull();
    expect(overview.pcName).toBe("DESKTOP-TEST");
  });

  it("refuses a folder before this computer is added, and a path that is not a folder", async () => {
    const { sync } = setup();
    const root = tempDir();
    write(root, "file.txt");

    await expect(sync.addFolder(root)).rejects.toThrow(NO_DEVICE);
    await sync.addThisPc();
    await expect(sync.addFolder(join(root, "file.txt"))).rejects.toThrow(NOT_FOUND);
    await expect(sync.addFolder("relative/path")).rejects.toThrow(NOT_FOUND);
  });

  it("makes the folder on Drive and uploads what syncs", async () => {
    const { drive, pc, added, top, sync } = await synced({ "a.txt": "aaa", "sub/b.txt": "bb", "~$lock.docx": "x", "temp.tmp": "x" });

    expect(drive.namesUnder(pc.rootFolderUid)).toEqual([added.name]);
    expect(drive.namesUnder(top)).toEqual(["a.txt", "sub"]);
    expect(drive.calls.uploads.sort()).toEqual(["a.txt", "sub/b.txt"]);
    expect(sync.status()[0]).toMatchObject({ state: "synced", progress: { filesTotal: 2, filesDone: 2, failed: 0 } });
  });

  it("uploads nothing when the same folder is added again", async () => {
    const s = await synced({ "a.txt": "aaa", "sub/b.txt": "bb" });
    s.sync.remove(s.added.id);
    const uploads = s.drive.calls.uploads.length;

    const second = await s.sync.addFolder(s.root);
    await s.sync.whenIdle();

    expect(second.driveFolderUid).toBe(s.top);
    expect(s.drive.calls.uploads.length).toBe(uploads);
    expect(s.drive.calls.downloads).toBe(0);
  });

  it("gives another folder of the same name its own folder on Drive after the first stopped syncing", async () => {
    const s = await synced({ "old.txt": "from the first disk" });
    s.sync.remove(s.added.id);
    const other = join(tempDir(), basename(s.root));
    mkdirSync(other);
    write(other, "new.txt", "from the second disk");

    const second = await s.sync.addFolder(other);
    await s.sync.whenIdle();

    expect(second.driveFolderUid).not.toBe(s.top);
    expect(second.name).toBe(`${basename(s.root)} (2)`);
    expect(there(other, "old.txt")).toBe(false);
    expect(s.drive.namesUnder(s.top)).toEqual(["old.txt"]);
    expect(s.drive.namesUnder(second.driveFolderUid)).toEqual(["new.txt"]);
  });

  it("keeps the same Drive folder for the same folder added again after signing in again", async () => {
    const s = await synced({ "a.txt": "aaa" });
    s.sync.stop();
    const fresh = s.signedInAgain();

    const second = await fresh.addFolder(s.root);
    await fresh.whenIdle();

    expect(second.driveFolderUid).toBe(s.top);
    expect(s.drive.calls.uploads).toEqual(["a.txt"]);
    expect(s.drive.calls.downloads).toBe(0);
  });

  it("notes the synced folder only as a digest, never its path", async () => {
    const s = await synced({ "a.txt": "aaa" });

    expect(s.origins()).toMatch(/^[0-9a-f]{32}\n$/);
    expect(s.origins()).not.toContain(basename(s.root));
  });

  it("gives a second folder of the same name its own folder on Drive, and refuses overlaps", async () => {
    const { sync } = setup();
    await sync.addThisPc();
    const one = join(tempDir(), "Photos");
    const two = join(tempDir(), "Photos");
    mkdirSync(one);
    mkdirSync(join(two, "inner"), { recursive: true });

    const a = await sync.addFolder(one);
    const b = await sync.addFolder(two);

    expect(b.name).toBe("Photos (2)");
    expect(b.driveFolderUid).not.toBe(a.driveFolderUid);
    await expect(sync.addFolder(one)).rejects.toThrow(ALREADY_SYNCED);
    await expect(sync.addFolder(join(two, "inner"))).rejects.toThrow(OVERLAPS);
  });

  it("removes a folder from the list and leaves both sides as they are", async () => {
    const s = await synced({ "a.txt": "a" });

    expect(s.sync.remove(s.added.id)).toBe(true);

    expect(s.sync.status()).toEqual([]);
    expect(there(s.root, "a.txt")).toBe(true);
    expect(s.drive.namesUnder(s.top)).toEqual(["a.txt"]);
    expect(s.bases.size).toBe(0);
  });
});

describe("ComputerSync: the account's computers", () => {
  const known = (drive: Drive, kind: DeviceEntry["kind"] = "linux") => {
    drive.devices.push({ uid: "old", name: "DESKTOP-TEST", kind, rootFolderUid: "root-old" });
  };

  it("takes a computer of this kind already on Drive as this one", async () => {
    const drive = fakeDrive();
    known(drive);
    const { sync, stored } = setup({ drive });

    await sync.useAsThisPc("old");

    expect(stored()).toBe("old");
    expect((await sync.overview()).thisPc?.uid).toBe("old");
    expect(drive.calls.createDevice).toBe(0);
  });

  it("refuses a computer of another kind as this one", async () => {
    const drive = fakeDrive();
    known(drive, "windows");
    const { sync, stored } = setup({ drive });

    await expect(sync.useAsThisPc("old")).rejects.toThrow(NOT_FOUND);
    expect(stored()).toBeNull();
  });

  it("renames a computer under a name Drive takes", async () => {
    const drive = fakeDrive();
    known(drive);
    const { sync } = setup({ drive });

    const renamed = await sync.renameDevice("old", "  Study/desk  ");

    expect(renamed.name).toBe("Study desk");
    expect(drive.devices[0].name).toBe("Study desk");
  });

  it("refuses an empty name for a computer", async () => {
    const drive = fakeDrive();
    known(drive);
    const { sync } = setup({ drive });

    await expect(sync.renameDevice("old", "   ")).rejects.toThrow(BAD_NAME);
    expect(drive.devices[0].name).toBe("DESKTOP-TEST");
  });

  it("removes this computer, stops its folders and keeps their files here", async () => {
    const s = await synced({ "a.txt": "aaa" });

    await s.sync.removeDevice(s.pc.uid, false);

    expect(s.drive.calls.deletedDevices).toEqual([s.pc.uid]);
    expect(s.sync.status()).toEqual([]);
    expect(s.stored()).toBe("");
    expect((await s.sync.overview()).thisPc).toBeNull();
    expect(read(s.root, "a.txt")).toBe("aaa");
  });

  it("copies a computer's folders into a folder of My files named after it before removing it", async () => {
    const drive = fakeDrive();
    known(drive);
    const docs = drive.addFolder("root-old", "Documents");
    drive.addFile(docs, "notes.txt", "n");
    drive.addFile("root-old", "loose.txt", "l");
    const { sync } = setup({ drive });

    const done = await sync.removeDevice("old", true);

    expect(done.copiedInto).toBe("DESKTOP-TEST");
    const into = drive.find("myroot", "DESKTOP-TEST")!.uid;
    expect(drive.namesUnder(into)).toEqual(["Documents", "loose.txt"]);
    expect(drive.calls.deletedDevices).toEqual(["old"]);
  });

  it("keeps a computer whose folders could not all be copied", async () => {
    const drive = fakeDrive();
    known(drive);
    drive.addFolder("root-old", "Documents");
    drive.setFailCopy(true);
    const { sync } = setup({ drive });

    await expect(sync.removeDevice("old", true)).rejects.toThrow("copy refused");
    expect(drive.calls.deletedDevices).toEqual([]);
    expect(drive.devices.map((d) => d.uid)).toEqual(["old"]);
  });
});

describe("ComputerSync: removing a computer after copying it", () => {
  const known = (drive: Drive) => {
    drive.devices.push({ uid: "old", name: "DESKTOP-TEST", kind: "linux", rootFolderUid: "root-old" });
  };

  it("keeps a computer holding an item whose name will not decrypt, and copies nothing", async () => {
    const drive = fakeDrive();
    known(drive);
    drive.addFolder("root-old", "Documents");
    drive.addFile("root-old", "!undecryptable", "x");
    const { sync } = setup({ drive });

    await expect(sync.removeDevice("old", true)).rejects.toThrow(NOT_COPIED);
    expect(drive.calls.deletedDevices).toEqual([]);
    expect(drive.namesUnder("myroot")).toEqual([]);
  });

  it("keeps a computer whose copy came out with less in it than the computer holds", async () => {
    const drive = fakeDrive();
    known(drive);
    const docs = drive.addFolder("root-old", "Documents");
    const deep = drive.addFolder(docs, "2024");
    drive.addFile(deep, "deep.txt", "d");
    drive.setCopyDropsDeep(true);
    const { sync } = setup({ drive });

    await expect(sync.removeDevice("old", true)).rejects.toThrow(NOT_COPIED);
    expect(drive.calls.deletedDevices).toEqual([]);
  });

  it("removes a computer whose folders were copied whole, however deep", async () => {
    const drive = fakeDrive();
    known(drive);
    const docs = drive.addFolder("root-old", "Documents");
    const deep = drive.addFolder(docs, "2024");
    drive.addFile(deep, "deep.txt", "d");
    const { sync } = setup({ drive });

    await sync.removeDevice("old", true);

    const into = drive.find("myroot", "DESKTOP-TEST")!.uid;
    const docsCopy = drive.find(into, "Documents")!.uid;
    expect(drive.namesUnder(drive.find(docsCopy, "2024")!.uid)).toEqual(["deep.txt"]);
    expect(drive.calls.deletedDevices).toEqual(["old"]);
  });
});

describe("ComputerSync: a folder of this computer synced again", () => {
  it("syncs the Drive folder with a folder here again after it was stopped, keeping both sides", async () => {
    const s = await synced({ "a.txt": "aaa" });
    s.sync.remove(s.added.id);
    write(s.root, "b.txt", "bbb");
    const made = s.drive.calls.createFolder;

    const again = await s.sync.addOwnAgain(s.top, s.root);
    await s.sync.whenIdle();

    expect(again.driveFolderUid).toBe(s.top);
    expect(s.drive.namesUnder(s.top)).toEqual(["a.txt", "b.txt"]);
    expect(read(s.root, "a.txt")).toBe("aaa");
    expect(s.drive.calls.createFolder).toBe(made);
  });

  it("refuses a Drive folder that is synced already", async () => {
    const s = await synced({ "a.txt": "aaa" });

    await expect(s.sync.addOwnAgain(s.top, tempDir())).rejects.toThrow(ALREADY_SYNCED);
  });

  it("refuses a folder that is not one of this computer's own on Drive", async () => {
    const drive = fakeDrive();
    drive.devices.push({ uid: "other", name: "Laptop", kind: "linux", rootFolderUid: "root-other" });
    const theirs = drive.addFolder("root-other", "Docs");
    const s = setup({ drive });
    await s.sync.addThisPc();

    await expect(s.sync.addOwnAgain(theirs, tempDir())).rejects.toThrow(NOT_FOUND);
    expect(s.sync.status()).toEqual([]);
  });
});

describe("ComputerSync: changes made here", () => {
  it("sends a file edited here as a new revision", async () => {
    const s = await synced({ "a.txt": "one" });
    write(s.root, "a.txt", "two!", new Date("2026-03-01T00:00:00Z"));

    await s.run();

    expect(s.drive.calls.revisions).toEqual(["a.txt"]);
    expect(s.drive.text(s.top, "a.txt")).toBe("two!");
  });

  it("sends the rest of a file still being written as its next revision, with no conflict copy", async () => {
    const drive = fakeDrive();
    const send = drive.upload;
    let grown = false;
    drive.upload = async (parentUid, file, signal, progress, replaceUid) => {
      const sent = await send(parentUid, file, signal, progress, replaceUid);
      if (!grown && file.rel === "grow.txt") {
        grown = true;
        write(dirname(file.path), "grow.txt", "first half, second half", new Date("2026-01-01T00:00:30Z"));
      }
      return sent;
    };
    const s = await synced({ "grow.txt": "first half" }, { drive });

    await s.run();

    expect(s.drive.calls.revisions).toEqual(["grow.txt"]);
    expect(s.drive.namesUnder(s.top)).toEqual(["grow.txt"]);
    expect(s.drive.text(s.top, "grow.txt")).toBe("first half, second half");
    expect(readdirSync(s.root)).toEqual(["grow.txt"]);
  });

  it("trashes on Drive a file deleted here", async () => {
    const s = await synced({ "a.txt": "a", "b.txt": "b" });
    rmSync(join(s.root, "a.txt"));

    await s.run();

    expect(s.drive.calls.trashed).toEqual(["a.txt"]);
    expect(s.drive.namesUnder(s.top)).toEqual(["b.txt"]);
  });

  it("renames on Drive a file renamed here, without sending it again", async () => {
    const s = await synced({ "a.txt": "a" });
    renameSync(join(s.root, "a.txt"), join(s.root, "renamed.txt"));

    await s.run();

    expect(s.drive.calls.renamed).toEqual(["a.txt>renamed.txt"]);
    expect(s.drive.calls.uploads).toEqual(["a.txt"]);
    expect(s.drive.calls.trashed).toEqual([]);
  });

  it("moves on Drive a folder of thirty files renamed here, and the delete guard stays quiet", async () => {
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Old/f${i}.txt`, `x${"y".repeat(i)}`]));
    const s = await synced(files);
    renameSync(join(s.root, "Old"), join(s.root, "New"));

    await s.run();

    expect(s.drive.calls.renamed).toEqual(["Old>New"]);
    expect(s.drive.calls.trashed).toEqual([]);
    expect(s.sync.status()[0].state).toBe("synced");
  });

  it("makes on Drive a folder made here", async () => {
    const s = await synced({ "a.txt": "a" });
    mkdirSync(join(s.root, "Empty"));

    await s.run();

    expect(s.drive.namesUnder(s.top)).toEqual(["Empty", "a.txt"]);
  });
});

describe("ComputerSync: a folder looked over on a timer", () => {
  /** Timers that run only when the test moves the clock. */
  function manualTimers() {
    let now = 0;
    let next = 1;
    const due = new Map<number, { at: number; fn: () => void }>();
    const timers: Timers = {
      set: (fn, ms) => {
        due.set(next, { at: now + ms, fn });
        return next++;
      },
      clear: (h) => void due.delete(h as number),
      now: () => now,
    };
    const advance = (ms: number) => {
      const end = now + ms;
      for (;;) {
        const first = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!first || first[1].at > end) break;
        due.delete(first[0]);
        now = first[1].at;
        first[1].fn();
      }
      now = end;
    };
    return { timers, advance };
  }

  it("trashes on Drive a file deleted where no watcher hears it, in the run the next look starts", async () => {
    const clock = manualTimers();
    let looking: Promise<unknown> = Promise.resolve();
    const s = await synced(
      { "a.txt": "a", "b.txt": "b" },
      {
        timers: clock.timers,
        watchPlan: (f) => ({ path: f.localPath, scan: true }),
        signature: (path) => (looking = folderSignature(path, "linux")),
      },
    );
    await looking;
    rmSync(join(s.root, "a.txt"));

    clock.advance(SCAN_MS);
    await looking;
    await new Promise((r) => setTimeout(r, 0));
    clock.advance(QUIET_MS);
    await s.sync.whenIdle();

    expect(s.drive.calls.trashed).toEqual(["a.txt"]);
    expect(s.drive.namesUnder(s.top)).toEqual(["b.txt"]);
  });
});

describe("ComputerSync: renames among other changes in one run", () => {
  const quietAfter = async (s: Awaited<ReturnType<typeof synced>>) => {
    const before = JSON.stringify(s.drive.calls);
    await s.run();
    expect(JSON.stringify(s.drive.calls)).toBe(before);
  };

  it("renames a file whose time holds a fraction of a millisecond, and uploads a file added beside it", async () => {
    const s = await synced({ "a.txt": "aaa" });
    utimesSync(join(s.root, "a.txt"), 1767225600.0007, 1767225600.0007);
    await s.run();
    renameSync(join(s.root, "a.txt"), join(s.root, "b.txt"));
    write(s.root, "c.txt", "new");

    await s.run();

    expect(s.drive.calls.renamed).toEqual(["a.txt>b.txt"]);
    expect(s.drive.calls.uploads).toEqual(["a.txt", "c.txt"]);
    expect(s.drive.calls.trashed).toEqual([]);
    await quietAfter(s);
  });

  it("swaps two names on Drive without sending either file again", async () => {
    const s = await synced({ "a.txt": "one", "b.txt": "two!" });
    const [ua, ub] = [s.drive.find(s.top, "a.txt")!.uid, s.drive.find(s.top, "b.txt")!.uid];
    renameSync(join(s.root, "a.txt"), join(s.root, "t.txt"));
    renameSync(join(s.root, "b.txt"), join(s.root, "a.txt"));
    renameSync(join(s.root, "t.txt"), join(s.root, "b.txt"));

    await s.run();

    expect(s.drive.find(s.top, "a.txt")!.uid).toBe(ub);
    expect(s.drive.find(s.top, "b.txt")!.uid).toBe(ua);
    expect(s.drive.text(s.top, "a.txt")).toBe("two!");
    expect(s.drive.namesUnder(s.top)).toEqual(["a.txt", "b.txt"]);
    expect(s.drive.calls).toMatchObject({ uploads: ["a.txt", "b.txt"], revisions: [], trashed: [] });
    await quietAfter(s);
  });

  it("moves a file into a folder made in the same run", async () => {
    const s = await synced({ "a.txt": "a" });
    const uid = s.drive.find(s.top, "a.txt")!.uid;
    mkdirSync(join(s.root, "New"));
    renameSync(join(s.root, "a.txt"), join(s.root, "New", "a.txt"));

    await s.run();

    expect(s.drive.find(s.drive.find(s.top, "New")!.uid, "a.txt")!.uid).toBe(uid);
    expect(s.drive.calls).toMatchObject({ uploads: ["a.txt"], trashed: [] });
    await quietAfter(s);
  });

  it("moves a renamed folder that gained a file, keeping the folder and its files", async () => {
    const s = await synced({ "Old/x.txt": "1", "Old/y.txt": "22" });
    const folder = s.drive.find(s.top, "Old")!.uid;
    renameSync(join(s.root, "Old"), join(s.root, "New"));
    write(s.root, "New/z.txt", "333");

    await s.run();

    expect(s.drive.find(s.top, "New")!.uid).toBe(folder);
    expect(s.drive.namesUnder(folder)).toEqual(["x.txt", "y.txt", "z.txt"]);
    expect(s.drive.calls).toMatchObject({ renamed: ["Old>New"], trashed: [] });
    expect(s.drive.calls.uploads.slice(2)).toEqual(["New/z.txt"]);
    await quietAfter(s);
  });
});

describe("ComputerSync: changes made on Drive", () => {
  it("fetches a file edited on Drive over the copy here, with Drive's time", async () => {
    const s = await synced({ "a.txt": "one" });
    s.drive.edit(s.drive.find(s.top, "a.txt")!.uid, "changed on drive", new Date("2026-02-01T00:00:00Z"));

    await s.run();

    expect(read(s.root, "a.txt")).toBe("changed on drive");
    expect(s.drive.calls.revisions).toEqual([]);
    await s.run();
    expect(s.drive.calls.downloads).toBe(1);
  });

  it("fetches a file added on Drive, and a folder", async () => {
    const s = await synced({ "a.txt": "a" });
    const sub = s.drive.addFolder(s.top, "FromDrive");
    s.drive.addFile(sub, "new.txt", "hello");

    await s.run();

    expect(read(s.root, "FromDrive/new.txt")).toBe("hello");
    expect(s.drive.calls.uploads).toEqual(["a.txt"]);
  });

  it("sends a file trashed on Drive to the recycle bin here, never deleting it", async () => {
    const s = await synced({ "a.txt": "keep me", "b.txt": "b" });
    s.drive.find(s.top, "a.txt")!.trashed = true;

    await s.run();

    expect(there(s.root, "a.txt")).toBe(false);
    expect(s.recycled.map((p) => p.slice(-5))).toEqual(["a.txt"]);
    expect(readdirSync(s.bin).length).toBe(1);
  });

  it("renames here a file renamed on Drive", async () => {
    const s = await synced({ "a.txt": "a" });
    await s.drive.client.renameNode(s.drive.find(s.top, "a.txt")!.uid, "b.txt");

    await s.run();

    expect(there(s.root, "a.txt")).toBe(false);
    expect(read(s.root, "b.txt")).toBe("a");
    expect(s.drive.calls.downloads).toBe(0);
  });

  it("leaves everything as it is when a name on Drive will not decrypt", async () => {
    const s = await synced({ "a.txt": "a" });
    s.drive.find(s.top, "a.txt")!.name = "!undecryptable";

    await s.run();

    expect(there(s.root, "a.txt")).toBe(true);
    expect(s.recycled).toEqual([]);
  });
});

describe("ComputerSync: what this computer does not know of", () => {
  it("never trashes on Drive a folder deleted here that holds a name this system cannot hold", async () => {
    const s = await synced({ "A/c.txt": "c", "keep.txt": "k" }, { platform: "win32" });
    const a = s.drive.find(s.top, "A")!.uid;
    const odd = s.drive.addFile(a, "a:b.jpg", "from a Mac");
    await s.run();
    rmSync(join(s.root, "A"), { recursive: true });

    await s.run();

    expect(s.drive.live(a)).toBe(true);
    expect(s.drive.live(odd)).toBe(true);
    expect(s.drive.namesUnder(a)).toEqual(["a:b.jpg"]);
    expect(s.drive.calls.trashed).toEqual(["c.txt"]);
  });

  it("never trashes on Drive a folder deleted here that holds a name that will not decrypt", async () => {
    const s = await synced({ "A/c.txt": "c", "keep.txt": "k" });
    const a = s.drive.find(s.top, "A")!.uid;
    const odd = s.drive.addFile(a, "!undecryptable", "x");
    await s.run();
    rmSync(join(s.root, "A"), { recursive: true });

    await s.run();

    expect(s.drive.live(a)).toBe(true);
    expect(s.drive.live(odd)).toBe(true);
    expect(s.drive.calls.trashed).toEqual([]);
  });

  it("keeps here a folder trashed on Drive that holds a file still being downloaded", async () => {
    const s = await synced({ "A/a.txt": "a", "keep.txt": "k" });
    write(s.root, "A/movie.mkv.part", "half");
    s.drive.find(s.top, "A")!.trashed = true;

    await s.run();

    expect(there(s.root, "A/movie.mkv.part")).toBe(true);
    expect(there(s.root, "A/a.txt")).toBe(false);
    expect(s.recycled.map((p) => p.slice(-5))).toEqual(["a.txt"]);
  });

  it("recycles whole a folder trashed on Drive that holds only files the system made", async () => {
    const s = await synced({ "A/a.txt": "a", "keep.txt": "k" });
    write(s.root, "A/desktop.ini", "[.ShellClassInfo]");
    write(s.root, "A/Thumbs.db", "x");
    s.drive.find(s.top, "A")!.trashed = true;

    await s.run();

    expect(there(s.root, "A")).toBe(false);
    expect(s.recycled.map((p) => basename(p))).toEqual(["A"]);
  });
});

describe("ComputerSync: both sides", () => {
  it("keeps Drive's version under the name and this computer's as a conflict copy on both sides", async () => {
    const s = await synced({ "notes.txt": "base" });
    write(s.root, "notes.txt", "mine!", new Date("2026-03-01T00:00:00Z"));
    s.drive.edit(s.drive.find(s.top, "notes.txt")!.uid, "theirs");

    await s.run();

    const copy = "notes (# Edit conflict 2024-05-17 aaaa #).txt";
    expect(read(s.root, "notes.txt")).toBe("theirs");
    expect(read(s.root, copy)).toBe("mine!");
    expect(s.drive.text(s.top, copy)).toBe("mine!");
    expect(s.sync.status()[0].conflicts).toEqual([{ rel: "notes.txt", copy, atMs: new Date(2024, 4, 17, 12).getTime() }]);
    expect(s.attention).toEqual([{ name: s.added.name, conflicts: 1, held: null }]);
  });

  it("makes a conflict when both sides changed to the same size and time but other contents", async () => {
    const s = await synced({ "notes.txt": "base" });
    const at = new Date("2026-03-01T00:00:00Z");
    write(s.root, "notes.txt", "mine!", at);
    s.drive.edit(s.drive.find(s.top, "notes.txt")!.uid, "their", at);

    await s.run();

    const copy = "notes (# Edit conflict 2024-05-17 aaaa #).txt";
    expect(read(s.root, "notes.txt")).toBe("their");
    expect(read(s.root, copy)).toBe("mine!");
  });

  it("takes both sides as one when they changed to the same contents", async () => {
    const s = await synced({ "notes.txt": "base" });
    const at = new Date("2026-03-01T00:00:00Z");
    write(s.root, "notes.txt", "same!", at);
    s.drive.edit(s.drive.find(s.top, "notes.txt")!.uid, "same!", at);

    await s.run();

    expect(s.sync.status()[0].conflicts).toEqual([]);
    expect(s.drive.namesUnder(s.top)).toEqual(["notes.txt"]);
  });

  it("restores a file edited here that Drive trashed", async () => {
    const s = await synced({ "a.txt": "a" });
    s.drive.find(s.top, "a.txt")!.trashed = true;
    write(s.root, "a.txt", "edited", new Date("2026-03-01T00:00:00Z"));

    await s.run();

    expect(s.drive.text(s.top, "a.txt")).toBe("edited");
    expect(s.recycled).toEqual([]);
  });

  it("restores a file edited on Drive that was deleted here", async () => {
    const s = await synced({ "a.txt": "a" });
    rmSync(join(s.root, "a.txt"));
    s.drive.edit(s.drive.find(s.top, "a.txt")!.uid, "newer");

    await s.run();

    expect(read(s.root, "a.txt")).toBe("newer");
    expect(s.drive.calls.trashed).toEqual([]);
  });

  async function conflicted() {
    const s = await synced({ "notes.txt": "base" });
    write(s.root, "notes.txt", "mine!", new Date("2026-03-01T00:00:00Z"));
    s.drive.edit(s.drive.find(s.top, "notes.txt")!.uid, "theirs");
    await s.run();
    return { ...s, copy: "notes (# Edit conflict 2024-05-17 aaaa #).txt" };
  }

  it("keeps Drive's version: the copy goes on both sides", async () => {
    const s = await conflicted();

    await s.sync.resolveConflict(s.added.id, "notes.txt", "drive");
    await s.sync.whenIdle();

    expect(there(s.root, s.copy)).toBe(false);
    expect(s.drive.find(s.top, s.copy)).toBeUndefined();
    expect(read(s.root, "notes.txt")).toBe("theirs");
    expect(s.sync.status()[0].conflicts).toEqual([]);
  });

  it("starts no run of the folder while a conflict is being settled", async () => {
    let release = () => {};
    let gate: Promise<void> | null = null;
    const s = await synced({ "notes.txt": "base" }, { beforeRecycle: () => gate ?? Promise.resolve() });
    write(s.root, "notes.txt", "mine!", new Date("2026-03-01T00:00:00Z"));
    s.drive.edit(s.drive.find(s.top, "notes.txt")!.uid, "theirs");
    await s.run();
    gate = new Promise((done) => (release = done));

    const settling = s.sync.resolveConflict(s.added.id, "notes.txt", "drive");
    await new Promise((r) => setTimeout(r, 30));
    s.sync.runAll();
    s.sync.driveChanged();

    expect(s.sync.status()[0].state).not.toBe("syncing");
    release();
    gate = null;
    await settling;
    await s.sync.whenIdle();
    expect(s.sync.status()[0]).toMatchObject({ state: "synced", conflicts: [] });
  });

  it("keeps this computer's version: it goes back under the name, on Drive too", async () => {
    const s = await conflicted();

    await s.sync.resolveConflict(s.added.id, "notes.txt", "local");
    await s.sync.whenIdle();

    expect(read(s.root, "notes.txt")).toBe("mine!");
    expect(s.drive.text(s.top, "notes.txt")).toBe("mine!");
    expect(there(s.root, s.copy)).toBe(false);
    expect(s.drive.find(s.top, s.copy)).toBeUndefined();
  });

  it("keeps both: the copy stays a file of its own", async () => {
    const s = await conflicted();

    await s.sync.resolveConflict(s.added.id, "notes.txt", "both");
    await s.sync.whenIdle();

    expect(read(s.root, s.copy)).toBe("mine!");
    expect(s.drive.text(s.top, s.copy)).toBe("mine!");
    expect(s.sync.status()[0].conflicts).toEqual([]);
  });

  it("keeps this computer's rules file when both changed it", async () => {
    const s = setup();
    await s.sync.addThisPc();
    const root = tempDir();
    write(root, "a.txt");
    const added = await s.sync.addFolder(root, "*.log\n");
    await s.sync.whenIdle();
    write(root, ".protonignore", "*.log\n*.bak\n", new Date("2026-04-01T00:00:00Z"));
    s.drive.edit(s.drive.find(added.driveFolderUid, ".protonignore")!.uid, "other\n");

    s.sync.runAll();
    await s.sync.whenIdle();

    expect(s.drive.text(added.driveFolderUid, ".protonignore")).toBe("*.log\n*.bak\n");
    expect(s.sync.status()[0].conflicts).toEqual([]);
  });
});

describe("ComputerSync: the delete guard", () => {
  const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}.txt`, `file ${i}`]));

  it("holds 21 deletes made here, trashes nothing, and asks", async () => {
    const s = await synced(many);
    for (const rel of Object.keys(many)) rmSync(join(s.root, rel));

    await s.run();

    expect(s.drive.calls.trashed).toEqual([]);
    expect(s.sync.status()[0]).toMatchObject({ state: "held", held: { side: "drive", count: 21 } });
    expect(s.attention.at(-1)?.held).toMatchObject({ side: "drive", count: 21 });
  });

  it("deletes them once told to", async () => {
    const s = await synced(many);
    for (const rel of Object.keys(many)) rmSync(join(s.root, rel));
    await s.run();

    await s.sync.applyHeld(s.added.id);
    await s.sync.whenIdle();

    expect(s.drive.calls.trashed.length).toBe(21);
    expect(s.sync.status()[0].state).toBe("synced");
  });

  it("brings them back here when told to restore them", async () => {
    const s = await synced(many);
    for (const rel of Object.keys(many)) rmSync(join(s.root, rel));
    await s.run();

    await s.sync.restoreHeld(s.added.id);
    await s.sync.whenIdle();

    expect(s.drive.calls.trashed).toEqual([]);
    expect(read(s.root, "f7.txt")).toBe("file 7");
    expect(s.sync.status()[0].state).toBe("synced");
  });

  it("deletes on both sides once each side was confirmed, without asking again", async () => {
    const both = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${i < 25 ? "h" : "d"}${i}.txt`, `file ${i}`]));
    const s = await synced(both);
    for (const rel of Object.keys(both)) {
      if (rel.startsWith("h")) rmSync(join(s.root, rel));
      else s.drive.find(s.top, rel)!.trashed = true;
    }
    await s.run();
    const first = s.sync.status()[0].held?.side;

    await s.sync.applyHeld(s.added.id);
    await s.sync.whenIdle();
    const second = s.sync.status()[0].held?.side;
    await s.sync.applyHeld(s.added.id);
    await s.sync.whenIdle();

    expect([first, second].sort()).toEqual(["drive", "here"]);
    expect(s.sync.status()[0].state).toBe("synced");
    expect(s.drive.calls.trashed.length).toBe(25);
    expect(s.recycled.length).toBe(25);
  });

  it("holds 21 files trashed on Drive before recycling any here", async () => {
    const s = await synced(many);
    for (const rel of Object.keys(many)) s.drive.find(s.top, rel)!.trashed = true;

    await s.run();

    expect(s.recycled).toEqual([]);
    expect(s.sync.status()[0]).toMatchObject({ state: "held", held: { side: "here", count: 21 } });
  });
});

describe("ComputerSync: rules", () => {
  it("writes the rules before the first upload, so what they name is never sent", async () => {
    const { sync, drive } = setup();
    await sync.addThisPc();
    const root = tempDir();
    write(root, "keep.txt");
    write(root, "Videos/raw/clip.bin");

    await sync.addFolder(root, "/Videos/raw/");
    await sync.whenIdle();

    expect(drive.calls.uploads.sort()).toEqual([".protonignore", "keep.txt"]);
  });

  it("leaves a newly excluded file on Drive, and sends a newly included one", async () => {
    const s = await synced({ "a.txt": "a", "drafts/b.txt": "b" });

    await s.sync.setRules(s.added.id, "/a.txt\n");
    await s.sync.whenIdle();
    expect(s.drive.find(s.top, "a.txt")).toBeDefined();
    expect(s.drive.calls.trashed).toEqual([]);

    rmSync(join(s.root, "a.txt"));
    s.sync.runAll();
    await s.sync.whenIdle();
    expect(s.drive.find(s.top, "a.txt")).toBeDefined();

    write(s.root, "a.txt", "back");
    await s.sync.setRules(s.added.id, "");
    await s.sync.whenIdle();
    expect(s.sync.status()[0].conflicts.map((c) => c.rel)).toEqual(["a.txt"]);
  });

  it("answers null for rules of a folder it does not hold", async () => {
    expect(await setup().sync.setRules("nope", "*.log")).toBeNull();
  });
});

describe("ComputerSync: another computer's folder", () => {
  async function other() {
    const drive = fakeDrive();
    drive.devices.push({ uid: "laptop", name: "Laptop", kind: "windows", rootFolderUid: "root-laptop" });
    const docs = drive.addFolder("root-laptop", "Docs");
    drive.addFile(docs, "a.txt", "from the laptop");
    const s = setup({ drive });
    return { ...s, docs };
  }

  it("refuses a folder here that holds anything", async () => {
    const s = await other();
    const root = tempDir();
    write(root, "mine.txt");

    await expect(s.sync.addForeign("laptop", s.docs, root)).rejects.toThrow(NOT_EMPTY);
  });

  it("fills an empty folder here and keeps it in sync both ways", async () => {
    const s = await other();
    const root = tempDir();

    const added = await s.sync.addForeign("laptop", s.docs, root);
    await s.sync.whenIdle();
    expect(added).toMatchObject({ foreign: true, sourceName: "Laptop", name: "Docs" });
    expect(read(root, "a.txt")).toBe("from the laptop");

    write(root, "b.txt", "from here");
    s.sync.runAll();
    await s.sync.whenIdle();
    expect(s.drive.text(s.docs, "b.txt")).toBe("from here");
    expect(s.sync.status()[0].state).toBe("synced");
  });

  it("refuses the same Drive folder twice", async () => {
    const s = await other();
    await s.sync.addForeign("laptop", s.docs, tempDir());

    await expect(s.sync.addForeign("laptop", s.docs, tempDir())).rejects.toThrow(ALREADY_SYNCED);
  });
});

describe("ComputerSync: state", () => {
  it("stops at a pause and goes on at a resume", async () => {
    const s = await synced({ "a.txt": "a" });
    s.sync.pause(s.added.id);
    write(s.root, "b.txt", "b");

    s.sync.runAll();
    await s.sync.whenIdle();
    expect(s.drive.calls.uploads).toEqual(["a.txt"]);
    expect(s.sync.status()[0].state).toBe("paused");

    s.sync.resume(s.added.id);
    await s.sync.whenIdle();
    expect(s.drive.calls.uploads).toEqual(["a.txt", "b.txt"]);
  });

  it("waits for the network rather than taking a cut connection for deletes", async () => {
    const s = await synced({ "a.txt": "a" });
    s.drive.setOffline(true);

    await s.run();

    expect(s.sync.status()[0].state).toBe("offline");
    expect(there(s.root, "a.txt")).toBe(true);
    s.drive.setOffline(false);
    await s.run();
    expect(s.sync.status()[0].state).toBe("synced");
  });

  it("goes on from the base after a new start, so nothing is sent twice", async () => {
    const s = await synced({ "a.txt": "a" });
    const fresh = s.again();
    write(s.root, "b.txt", "b");

    await fresh.overview();
    await fresh.whenIdle();

    expect(s.drive.calls.uploads).toEqual(["a.txt", "b.txt"]);
    expect(s.drive.calls.downloads).toBe(0);
  });

  it("shows an error for a folder whose Drive folder or folder here is gone", async () => {
    const s = await synced({ "a.txt": "a" });
    s.drive.nodes.get(s.top)!.trashed = true;
    await s.run();
    expect(s.sync.status()[0]).toMatchObject({ state: "error", problem: "drive_missing" });
    expect(s.recycled).toEqual([]);

    s.drive.nodes.get(s.top)!.trashed = false;
    rmSync(s.root, { recursive: true, force: true });
    await s.run();
    expect(s.sync.status()[0]).toMatchObject({ state: "error", problem: "local_missing" });
    expect(s.drive.calls.trashed).toEqual([]);
  });

  it("runs this computer's folders again at once when it is taken back as this PC", async () => {
    const s = await synced({ "a.txt": "a" });
    s.drive.devices.push({ uid: "other", name: "OTHER", kind: "linux", rootFolderUid: "root-other" });
    await s.sync.useAsThisPc("other");
    await s.run();
    expect(s.sync.status()[0]).toMatchObject({ state: "error", problem: "device_missing" });

    await s.sync.useAsThisPc(s.pc.uid);
    await s.sync.whenIdle();

    expect(s.sync.status()[0]).toMatchObject({ state: "synced" });
  });

  it("shows every folder as an error once this computer is removed from Drive", async () => {
    const s = await synced({ "a.txt": "a" });
    s.drive.devices.splice(0);

    await s.sync.overview();

    expect(s.sync.status()[0]).toMatchObject({ state: "error", problem: "device_missing" });
  });
});
