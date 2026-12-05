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

import {
  conflictName,
  conflictTag,
  DELETE_GUARD,
  digestWanted,
  heldDeletes,
  moveDigestWanted,
  planSync,
  type BaseNode,
  type DriveNode,
  type LocalNode,
  type Op,
  type PlanInput,
} from "./computerSyncPlan.ts";

const T = 1_700_000_000_000;

const lf = (rel: string, size = 10, mtimeMs = T): LocalNode => ({ rel, kind: "file", size, mtimeMs });
const ld = (rel: string): LocalNode => ({ rel, kind: "dir" });
const df = (rel: string, uid: string, rev = "r1", size = 10, mtimeMs = T): DriveNode => ({ rel, kind: "file", uid, rev, size, mtimeMs });
const dd = (rel: string, uid: string): DriveNode => ({ rel, kind: "dir", uid });
const bf = (rel: string, uid: string, rev = "r1", size = 10, mtimeMs = T): BaseNode => ({ rel, kind: "file", uid, rev, size, mtimeMs });
const bd = (rel: string, uid: string): BaseNode => ({ rel, kind: "dir", uid });

const keyed = <T extends { rel: string }>(items: T[], caseless = false) => new Map(items.map((i) => [caseless ? i.rel.toLowerCase() : i.rel, i]));

function plan(local: LocalNode[], drive: DriveNode[], base: BaseNode[], extra: Partial<PlanInput> = {}) {
  return planSync({ local: keyed(local), drive: keyed(drive), base: keyed(base), keyOf: (r) => r, slackMs: 2000, ...extra });
}

const kinds = (ops: Op[]) => ops.map((o) => o.op);

describe("planSync: files with no base (first sync)", () => {
  it("uploads a file only here", () => {
    expect(plan([lf("a.txt")], [], []).ops).toEqual([{ op: "upload", rel: "a.txt" }]);
  });

  it("downloads a file only on Drive", () => {
    expect(plan([], [df("a.txt", "u1")], []).ops).toEqual([
      { op: "download", rel: "a.txt", uid: "u1", rev: "r1", size: 10, mtimeMs: T, replace: false },
    ]);
  });

  it("adopts a file the same on both sides", () => {
    expect(plan([lf("a.txt")], [df("a.txt", "u1", "r1", 10, T + 1500)], []).ops).toEqual([
      { op: "adopt", node: { rel: "a.txt", kind: "file", uid: "u1", rev: "r1", size: 10, mtimeMs: T } },
    ]);
  });

  it("makes a conflict of a file that differs on both sides", () => {
    expect(kinds(plan([lf("a.txt", 11)], [df("a.txt", "u1")], []).ops)).toEqual(["conflict"]);
  });

  it("never deletes anything when there is no base", () => {
    const p = plan([lf("a.txt")], [df("b.txt", "u2")], []);
    expect(p.deletesHere + p.deletesThere).toBe(0);
    expect(kinds(p.ops).sort()).toEqual(["download", "upload"]);
  });
});

describe("planSync: files with a base", () => {
  const base = [bf("a.txt", "u1")];

  it("does nothing when neither side changed", () => {
    expect(plan([lf("a.txt")], [df("a.txt", "u1")], base).ops).toEqual([]);
  });

  it("sends nothing up for a file whose time alone changed here", () => {
    const here: LocalNode = { rel: "a.txt", kind: "file", size: 10, mtimeMs: T + 60_000, sha1: "aa11" };
    const there: DriveNode = { rel: "a.txt", kind: "file", uid: "u1", rev: "r1", size: 10, mtimeMs: T, sha1: "AA11" };

    expect(kinds(plan([here], [there], base).ops)).toEqual(["adopt"]);
  });

  it("fetches nothing for a new Drive revision holding the bytes this computer has", () => {
    const here: LocalNode = { rel: "a.txt", kind: "file", size: 10, mtimeMs: T, sha1: "aa11" };
    const there: DriveNode = { rel: "a.txt", kind: "file", uid: "u1", rev: "r2", size: 10, mtimeMs: T + 60_000, sha1: "aa11" };

    expect(kinds(plan([here], [there], base).ops)).toEqual(["adopt"]);
  });

  it("uploads a file changed here to other bytes of the same size", () => {
    const here: LocalNode = { rel: "a.txt", kind: "file", size: 10, mtimeMs: T + 60_000, sha1: "bb22" };
    const there: DriveNode = { rel: "a.txt", kind: "file", uid: "u1", rev: "r1", size: 10, mtimeMs: T, sha1: "aa11" };

    expect(plan([here], [there], base).ops).toEqual([{ op: "upload", rel: "a.txt", replaceUid: "u1" }]);
  });

  it("uploads a revision of a file changed here", () => {
    expect(plan([lf("a.txt", 12)], [df("a.txt", "u1")], base).ops).toEqual([{ op: "upload", rel: "a.txt", replaceUid: "u1" }]);
  });

  it("downloads a file changed on Drive over the copy here", () => {
    expect(plan([lf("a.txt")], [df("a.txt", "u1", "r2", 12)], base).ops).toEqual([
      { op: "download", rel: "a.txt", uid: "u1", rev: "r2", size: 12, mtimeMs: T, replace: true },
    ]);
  });

  it("makes a conflict of a file changed on both sides", () => {
    expect(plan([lf("a.txt", 12)], [df("a.txt", "u1", "r2", 13)], base).ops).toEqual([
      { op: "conflict", rel: "a.txt", uid: "u1", rev: "r2", size: 13, mtimeMs: T },
    ]);
  });

  it("adopts a file changed on both sides to the same contents", () => {
    expect(kinds(plan([lf("a.txt", 12, T + 5000)], [df("a.txt", "u1", "r2", 12, T + 5000)], base).ops)).toEqual(["adopt"]);
  });

  it("makes a conflict of a file changed on both sides to the same size and time but other contents", () => {
    const here: LocalNode = { rel: "a.txt", kind: "file", size: 12, mtimeMs: T + 5000, sha1: "aa11" };
    const there: DriveNode = { rel: "a.txt", kind: "file", uid: "u1", rev: "r2", size: 12, mtimeMs: T + 5000, sha1: "BB22" };

    expect(kinds(plan([here], [there], base).ops)).toEqual(["conflict"]);
  });

  it("adopts a file changed on both sides when the digests match whatever the case", () => {
    const here: LocalNode = { rel: "a.txt", kind: "file", size: 12, mtimeMs: T + 5000, sha1: "aa11" };
    const there: DriveNode = { rel: "a.txt", kind: "file", uid: "u1", rev: "r2", size: 12, mtimeMs: T + 9000, sha1: "AA11" };

    expect(kinds(plan([here], [there], base).ops)).toEqual(["adopt"]);
  });

  it("trashes on Drive a file deleted here", () => {
    const p = plan([], [df("a.txt", "u1")], base);
    expect(p.ops).toEqual([{ op: "trashDrive", rel: "a.txt", uid: "u1", kind: "file", files: 1 }]);
    expect(p.deletesThere).toBe(1);
  });

  it("recycles here a file deleted on Drive", () => {
    const p = plan([lf("a.txt")], [], base);
    expect(p.ops).toEqual([{ op: "recycleLocal", rel: "a.txt", kind: "file", files: 1 }]);
    expect(p.deletesHere).toBe(1);
  });

  it("restores on Drive a file edited here and deleted there", () => {
    expect(plan([lf("a.txt", 12)], [], base).ops).toEqual([{ op: "upload", rel: "a.txt" }]);
  });

  it("restores here a file edited on Drive and deleted here", () => {
    expect(plan([], [df("a.txt", "u1", "r2")], base).ops).toEqual([
      { op: "download", rel: "a.txt", uid: "u1", rev: "r2", size: 10, mtimeMs: T, replace: false },
    ]);
  });

  it("forgets a file gone from both sides", () => {
    expect(plan([], [], base).ops).toEqual([{ op: "forget", key: "a.txt" }]);
  });

  it("keeps this computer's rules file in a conflict", () => {
    const p = plan([lf(".protonignore", 12)], [df(".protonignore", "u1", "r2", 13)], [bf(".protonignore", "u1")], {
      localWins: (rel) => rel === ".protonignore",
    });
    expect(p.ops).toEqual([{ op: "upload", rel: ".protonignore", replaceUid: "u1" }]);
  });
});

describe("planSync: folders", () => {
  it("makes a folder on Drive that is new here, and here one new on Drive", () => {
    expect(plan([ld("A")], [], []).ops).toEqual([{ op: "mkdirDrive", rel: "A" }]);
    expect(plan([], [dd("B", "f1")], []).ops).toEqual([{ op: "mkdirLocal", rel: "B", uid: "f1" }]);
  });

  it("trashes a folder deleted here as one, with every file in it counted", () => {
    const p = plan([], [dd("A", "f1"), df("A/x", "u1"), df("A/y", "u2")], [bd("A", "f1"), bf("A/x", "u1"), bf("A/y", "u2")]);
    expect(p.ops).toEqual([{ op: "trashDrive", rel: "A", uid: "f1", kind: "dir", files: 2 }]);
    expect(p.deletesThere).toBe(2);
  });

  it("recycles a folder deleted on Drive as one", () => {
    const p = plan([ld("A"), lf("A/x")], [], [bd("A", "f1"), bf("A/x", "u1")]);
    expect(p.ops).toEqual([{ op: "recycleLocal", rel: "A", kind: "dir", files: 1 }]);
  });

  it("keeps a folder deleted on Drive that holds a file edited here, and makes it again on Drive", () => {
    const p = plan([ld("A"), lf("A/x", 99), lf("A/y")], [], [bd("A", "f1"), bf("A/x", "u1"), bf("A/y", "u2")]);
    expect(p.ops).toEqual([
      { op: "forget", key: "A" },
      { op: "mkdirDrive", rel: "A" },
      { op: "upload", rel: "A/x" },
      { op: "recycleLocal", rel: "A/y", kind: "file", files: 1 },
    ]);
  });

  it("keeps a folder deleted here that holds a file edited on Drive, and makes it again here", () => {
    const p = plan([], [dd("A", "f1"), df("A/x", "u1", "r2")], [bd("A", "f1"), bf("A/x", "u1")]);
    expect(kinds(p.ops)).toEqual(["forget", "mkdirLocal", "download"]);
  });

  it("recycles only the synced files of a folder that holds files the rules leave out", () => {
    const p = plan([ld("A"), lf("A/x")], [], [bd("A", "f1"), bf("A/x", "u1")], { localKeepsMore: new Set(["A"]) });
    expect(p.ops).toEqual([{ op: "recycleLocal", rel: "A/x", kind: "file", files: 1 }]);
  });

  it("trashes only the synced files of a Drive folder that holds items the rules leave out", () => {
    const p = plan([], [dd("A", "f1"), df("A/x", "u1"), df("A/keep.psd", "u9")], [bd("A", "f1"), bf("A/x", "u1")], {
      ignored: (rel) => rel.endsWith(".psd"),
    });
    expect(p.ops).toEqual([{ op: "trashDrive", rel: "A/x", uid: "u1", kind: "file", files: 1 }]);
  });
});

describe("planSync: renames and moves", () => {
  it("renames here a file renamed on Drive, and edits it when Drive changed it too", () => {
    expect(kinds(plan([lf("a.txt")], [df("b.txt", "u1", "r2")], [bf("a.txt", "u1")]).ops)).toEqual(["moveLocal", "download"]);
  });

  it("renames here a file renamed on Drive", () => {
    const p = plan([lf("a.txt")], [df("b.txt", "u1")], [bf("a.txt", "u1")]);
    expect(p.ops).toEqual([{ op: "moveLocal", kind: "file", from: "a.txt", to: "b.txt" }]);
    expect(p.deletesHere + p.deletesThere).toBe(0);
  });

  it("renames on Drive a file renamed here", () => {
    const p = plan([lf("b.txt", 10, T)], [df("a.txt", "u1")], [bf("a.txt", "u1")]);
    expect(p.ops).toEqual([{ op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "b.txt" }]);
  });

  it("moves on Drive a renamed folder of more than twenty files instead of deleting them", () => {
    const names = Array.from({ length: 30 }, (_, i) => `f${i}.jpg`);
    const p = plan(
      [ld("New"), ...names.map((n, i) => lf(`New/${n}`, i + 1))],
      [dd("Old", "f1"), ...names.map((n, i) => df(`Old/${n}`, `u${i}`, "r1", i + 1))],
      [bd("Old", "f1"), ...names.map((n, i) => bf(`Old/${n}`, `u${i}`, "r1", i + 1))],
    );
    expect(p.ops).toEqual([{ op: "moveDrive", uid: "f1", kind: "dir", from: "Old", to: "New" }]);
    expect(p.deletesThere).toBe(0);
    expect(heldDeletes(p, [])).toBeNull();
  });

  it("moves here a folder renamed on Drive, with what is in it", () => {
    const p = plan([ld("Old"), lf("Old/x")], [dd("New", "f1"), df("New/x", "u1")], [bd("Old", "f1"), bf("Old/x", "u1")]);
    expect(p.ops).toEqual([{ op: "moveLocal", kind: "dir", from: "Old", to: "New" }]);
    expect(p.deletesHere + p.deletesThere).toBe(0);
  });

  it("does not guess a move when two new files look the same", () => {
    const p = plan([lf("b.txt"), lf("c.txt")], [df("a.txt", "u1")], [bf("a.txt", "u1")]);
    expect(kinds(p.ops).sort()).toEqual(["trashDrive", "upload", "upload"]);
  });
});

describe("planSync: renames and moves among other changes", () => {
  const sha = (l: LocalNode, sha1: string): LocalNode => (l.kind === "file" ? { ...l, sha1 } : l);
  const dsha = (d: DriveNode, sha1: string): DriveNode => (d.kind === "file" ? { ...d, sha1 } : d);

  it("renames a file and uploads one added in the same run", () => {
    const p = plan([lf("b.txt"), lf("c.txt", 20, T + 9000)], [df("a.txt", "u1")], [bf("a.txt", "u1")]);
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "b.txt" },
      { op: "upload", rel: "c.txt" },
    ]);
    expect(p.deletesThere).toBe(0);
  });

  it("renames a file whose time here lost a fraction of a millisecond", () => {
    const p = plan([lf("b.txt", 10, T)], [df("a.txt", "u1")], [bf("a.txt", "u1", "r1", 10, T + 0.7)]);
    expect(p.ops).toEqual([{ op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "b.txt" }]);
  });

  it("renames a file and sends a revision of another edited in the same run", () => {
    const p = plan([lf("b.txt"), lf("x.txt", 30, T + 9000)], [df("a.txt", "u1"), df("x.txt", "u2", "r1", 12)], [bf("a.txt", "u1"), bf("x.txt", "u2", "r1", 12)]);
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "b.txt" },
      { op: "upload", rel: "x.txt", replaceUid: "u2" },
    ]);
  });

  it("swaps two names on Drive through a passing name, sending nothing", () => {
    const p = plan([lf("a.txt", 20), lf("b.txt", 10)], [df("a.txt", "u1", "r1", 10), df("b.txt", "u2", "r1", 20)], [bf("a.txt", "u1", "r1", 10), bf("b.txt", "u2", "r1", 20)]);
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: ".~pfp-move-1-a.txt" },
      { op: "moveDrive", uid: "u2", kind: "file", from: "b.txt", to: "a.txt" },
      { op: "moveDrive", uid: "u1", kind: "file", from: ".~pfp-move-1-a.txt", to: "b.txt" },
    ]);
    expect(p.deletesThere).toBe(0);
  });

  it("moves a file on along a chain of renames, the free name first", () => {
    const p = plan([lf("b.txt", 10), lf("c.txt", 20)], [df("a.txt", "u1", "r1", 10), df("b.txt", "u2", "r1", 20)], [bf("a.txt", "u1", "r1", 10), bf("b.txt", "u2", "r1", 20)]);
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "u2", kind: "file", from: "b.txt", to: "c.txt" },
      { op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "b.txt" },
    ]);
  });

  it("moves a file into a folder made in the same run, after the folder", () => {
    const p = plan([ld("New"), lf("New/a.txt")], [df("a.txt", "u1")], [bf("a.txt", "u1")]);
    expect(p.ops).toEqual([
      { op: "mkdirDrive", rel: "New" },
      { op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "New/a.txt" },
    ]);
  });

  it("moves a renamed folder that gained a file, and uploads only that file", () => {
    const p = plan(
      [ld("New"), lf("New/x", 1), lf("New/y", 2), lf("New/z", 3, T + 9000)],
      [dd("Old", "f1"), df("Old/x", "u1", "r1", 1), df("Old/y", "u2", "r1", 2)],
      [bd("Old", "f1"), bf("Old/x", "u1", "r1", 1), bf("Old/y", "u2", "r1", 2)],
    );
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "f1", kind: "dir", from: "Old", to: "New" },
      { op: "upload", rel: "New/z" },
    ]);
  });

  it("moves a renamed folder whose file was edited, and sends that file as a revision", () => {
    const p = plan(
      [ld("New"), lf("New/x", 5, T + 9000), lf("New/y", 2)],
      [dd("Old", "f1"), df("Old/x", "u1", "r1", 1), df("Old/y", "u2", "r1", 2)],
      [bd("Old", "f1"), bf("Old/x", "u1", "r1", 1), bf("Old/y", "u2", "r1", 2)],
    );
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "f1", kind: "dir", from: "Old", to: "New" },
      { op: "upload", rel: "New/x", replaceUid: "u1" },
    ]);
  });

  it("takes the copy whose SHA-1 matches when two new files look the same", () => {
    const p = plan([sha(lf("b.txt"), "bb"), sha(lf("c.txt"), "aa")], [dsha(df("a.txt", "u1"), "AA")], [bf("a.txt", "u1")]);
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "c.txt" },
      { op: "upload", rel: "b.txt" },
    ]);
  });

  it("renames a file whose time changed when the SHA-1 matches, and keeps the new time", () => {
    const p = plan([sha(lf("b.txt", 10, T + 60_000), "aa")], [dsha(df("a.txt", "u1"), "aa")], [bf("a.txt", "u1")]);
    expect(p.ops).toEqual([
      { op: "moveDrive", uid: "u1", kind: "file", from: "a.txt", to: "b.txt" },
      { op: "adopt", node: { rel: "b.txt", kind: "file", uid: "u1", rev: "r1", size: 10, mtimeMs: T + 60_000 } },
    ]);
  });

  it("never pairs a file whose SHA-1 differs, even at the same size and time", () => {
    const p = plan([sha(lf("b.txt"), "bb")], [dsha(df("a.txt", "u1"), "aa")], [bf("a.txt", "u1")]);
    expect(kinds(p.ops).sort()).toEqual(["trashDrive", "upload"]);
  });

  it("does not move a file onto a name another file still holds", () => {
    const p = plan([lf("b.txt", 10)], [df("a.txt", "u1", "r1", 10), df("b.txt", "u2", "r1", 20)], [bf("a.txt", "u1", "r1", 10), bf("b.txt", "u2", "r1", 20)]);
    expect(p.ops).toEqual([
      { op: "upload", rel: "b.txt", replaceUid: "u2" },
      { op: "trashDrive", rel: "a.txt", uid: "u1", kind: "file", files: 1 },
    ]);
  });

  it("does not move a file that was copied and then edited where it was", () => {
    const p = plan([lf("a.txt", 30, T + 9000), lf("copy.txt")], [df("a.txt", "u1")], [bf("a.txt", "u1")]);
    expect(p.ops).toEqual([
      { op: "upload", rel: "a.txt", replaceUid: "u1" },
      { op: "upload", rel: "copy.txt" },
    ]);
  });
});

describe("moveDigestWanted", () => {
  const withSha = (d: DriveNode): DriveNode => (d.kind === "file" ? { ...d, sha1: "ff" } : d);

  it("asks for new files that look like the same moved file", () => {
    const local = keyed([lf("b.txt"), lf("c.txt")]);
    expect(moveDigestWanted(local, keyed([withSha(df("a.txt", "u1"))]), keyed([bf("a.txt", "u1")]), 2000)).toEqual(["b.txt", "c.txt"]);
  });

  it("asks for a new file of the same size but another time", () => {
    const local = keyed([lf("b.txt", 10, T + 60_000)]);
    expect(moveDigestWanted(local, keyed([withSha(df("a.txt", "u1"))]), keyed([bf("a.txt", "u1")]), 2000)).toEqual(["b.txt"]);
  });

  it("asks for nothing when the size and time name one pair", () => {
    const local = keyed([lf("b.txt"), lf("c.txt", 20)]);
    expect(moveDigestWanted(local, keyed([withSha(df("a.txt", "u1"))]), keyed([bf("a.txt", "u1")]), 2000)).toEqual([]);
  });

  it("asks for nothing when Drive gives no digest", () => {
    const local = keyed([lf("b.txt"), lf("c.txt")]);
    expect(moveDigestWanted(local, keyed([df("a.txt", "u1")]), keyed([bf("a.txt", "u1")]), 2000)).toEqual([]);
  });
});

describe("planSync: what is not known is never taken for gone", () => {
  it("leaves everything under a folder here that could not be read", () => {
    const p = plan([ld("A")], [dd("A", "f1"), df("A/x", "u1")], [bd("A", "f1"), bf("A/x", "u1")], { localUnknown: ["A"] });
    expect(p.ops).toEqual([]);
  });

  it("leaves everything under a Drive folder that could not be read whole", () => {
    const p = plan([ld("A"), lf("A/x")], [dd("A", "f1")], [bd("A", "f1"), bf("A/x", "u1")], { driveUnknown: ["A"] });
    expect(p.ops).toEqual([]);
  });

  it("leaves a path that is a file on one side and a folder on the other", () => {
    const p = plan([lf("A")], [dd("A", "f1")], []);
    expect(p.ops).toEqual([]);
    expect(p.clashes).toEqual(["A"]);
  });
});

describe("planSync: rule changes", () => {
  it("leaves a newly excluded file on Drive and forgets it", () => {
    const p = plan([], [df("a.psd", "u1")], [bf("a.psd", "u1")], { ignored: (rel) => rel.endsWith(".psd") });
    expect(p.ops).toEqual([{ op: "forget", key: "a.psd" }]);
    expect(p.deletesThere).toBe(0);
  });

  it("uploads a newly included file", () => {
    expect(plan([lf("a.psd")], [], []).ops).toEqual([{ op: "upload", rel: "a.psd" }]);
  });
});

describe("planSync: names whose case differs on a system that ignores case", () => {
  it("adopts a file whose name differs only in case", () => {
    const p = planSync({
      local: keyed([lf("Photo.JPG")], true),
      drive: keyed([df("photo.jpg", "u1")], true),
      base: new Map(),
      keyOf: (r) => r.toLowerCase(),
      slackMs: 2000,
    });
    expect(kinds(p.ops)).toEqual(["adopt"]);
  });
});

describe("heldDeletes", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`);

  it("lets twenty deletes through", () => {
    const names = many(DELETE_GUARD);
    const p = plan([lf("kept")], [...names.map((n, i) => df(n, `u${i}`)), df("kept", "k")], [...names.map((n, i) => bf(n, `u${i}`)), bf("kept", "k")]);
    expect(heldDeletes(p, [])).toBeNull();
  });

  it("holds every delete on Drive when the folder here comes up empty", () => {
    const p = plan([], [df("a", "u1"), df("b", "u2")], [bf("a", "u1"), bf("b", "u2")]);
    expect(heldDeletes(p, [])).toEqual({ side: "drive", count: 2, keys: ["a", "b"] });
  });

  it("holds every delete here when the Drive folder comes up empty", () => {
    const p = plan([lf("a")], [], [bf("a", "u1")]);
    expect(heldDeletes(p, [])).toEqual({ side: "here", count: 1, keys: ["a"] });
  });

  it("lets an emptied folder's deletes run once they are confirmed", () => {
    const p = plan([], [df("a", "u1")], [bf("a", "u1")]);
    expect(heldDeletes(p, [{ side: "drive", keys: ["a"] }])).toBeNull();
  });

  it("holds twenty-one deletes on Drive", () => {
    const names = many(DELETE_GUARD + 1);
    const p = plan([], names.map((n, i) => df(n, `u${i}`)), names.map((n, i) => bf(n, `u${i}`)));
    expect(heldDeletes(p, [])).toEqual({ side: "drive", count: 21, keys: names });
  });

  it("holds twenty-one deletes here", () => {
    const names = many(DELETE_GUARD + 1);
    const p = plan(names.map((n) => lf(n)), [], names.map((n, i) => bf(n, `u${i}`)));
    expect(heldDeletes(p, [])?.side).toBe("here");
  });

  it("lets the deletes through once each was confirmed", () => {
    const names = many(DELETE_GUARD + 1);
    const p = plan([], names.map((n, i) => df(n, `u${i}`)), names.map((n, i) => bf(n, `u${i}`)));
    expect(heldDeletes(p, [{ side: "drive", keys: names }])).toBeNull();
  });

  it("holds again when more were deleted than were confirmed", () => {
    const names = many(DELETE_GUARD + 2);
    const p = plan([], names.map((n, i) => df(n, `u${i}`)), names.map((n, i) => bf(n, `u${i}`)));
    expect(heldDeletes(p, [{ side: "drive", keys: names.slice(1) }])?.count).toBe(22);
  });

  it("lets deletes on both sides through once each side was confirmed", () => {
    const goneHere = many(25).map((n) => `h${n}`);
    const goneThere = many(25).map((n) => `d${n}`);
    const p = plan(
      goneThere.map((n) => lf(n)),
      goneHere.map((n, i) => df(n, `h${i}`)),
      [...goneHere.map((n, i) => bf(n, `h${i}`)), ...goneThere.map((n, i) => bf(n, `d${i}`))],
    );

    expect(heldDeletes(p, [{ side: "here", keys: goneThere }])?.side).toBe("drive");
    expect(heldDeletes(p, [{ side: "drive", keys: goneHere }])?.side).toBe("here");
    expect(
      heldDeletes(p, [
        { side: "here", keys: goneThere },
        { side: "drive", keys: goneHere },
      ]),
    ).toBeNull();
  });

  it("counts the files of a folder deleted whole", () => {
    const names = many(25);
    const p = plan([], [dd("A", "f"), ...names.map((n, i) => df(`A/${n}`, `u${i}`))], [bd("A", "f"), ...names.map((n, i) => bf(`A/${n}`, `u${i}`))]);
    expect(heldDeletes(p, [])).toEqual({ side: "drive", count: 25, keys: ["A"] });
  });
});

describe("conflictName", () => {
  const day = new Date(2024, 4, 17, 15, 4);

  it("puts the mark before the extension", () => {
    expect(conflictName("report.docx", day, "ab12")).toBe("report (# Edit conflict 2024-05-17 ab12 #).docx");
  });

  it("puts it at the end of a name with no extension", () => {
    expect(conflictName("Makefile", day, "zz00")).toBe("Makefile (# Edit conflict 2024-05-17 zz00 #)");
  });

  it("keeps a leading dot as part of the name", () => {
    expect(conflictName(".env", day, "abcd")).toBe(".env (# Edit conflict 2024-05-17 abcd #)");
  });

  it("uses only the last dot", () => {
    expect(conflictName("a.tar.gz", day, "abcd")).toBe("a.tar (# Edit conflict 2024-05-17 abcd #).gz");
  });

  it("makes a tag of four letters and digits", () => {
    expect(conflictTag(() => 0)).toBe("aaaa");
    expect(conflictTag(() => 0.999)).toBe("9999");
  });
});

describe("digestWanted", () => {
  const withSha = (d: DriveNode): DriveNode => (d.kind === "file" ? { ...d, sha1: "ff" } : d);

  it("asks for the same-size files a side changed, and the new ones on both sides", () => {
    const local = keyed([lf("both.txt", 12, T + 5000), lf("new.txt"), lf("same.txt"), lf("bigger.txt", 20, T + 5000), lf("touched.txt", 10, T + 9000), lf("driveRev.txt")]);
    const drive = keyed([
      withSha(df("both.txt", "u1", "r2", 12)),
      withSha(df("new.txt", "u2")),
      withSha(df("same.txt", "u3")),
      withSha(df("bigger.txt", "u4", "r2", 12)),
      withSha(df("touched.txt", "u5")),
      withSha(df("driveRev.txt", "u6", "r2")),
    ]);
    const base = keyed([bf("both.txt", "u1"), bf("same.txt", "u3"), bf("bigger.txt", "u4"), bf("touched.txt", "u5"), bf("driveRev.txt", "u6")]);

    expect(digestWanted(local, drive, base, 2000)).toEqual(["both.txt", "new.txt", "touched.txt", "driveRev.txt"]);
  });

  it("asks for nothing when Drive gives no digest", () => {
    const local = keyed([lf("both.txt", 12, T + 5000)]);
    const drive = keyed([df("both.txt", "u1", "r2", 12)]);
    const base = keyed([bf("both.txt", "u1")]);

    expect(digestWanted(local, drive, base, 2000)).toEqual([]);
  });
});
