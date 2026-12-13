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
/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import {
  findReplacements,
  followEach,
  Followed,
  nameVariants,
  REPLACE_WINDOW_MS,
  ReplaceMarks,
  replacementOf,
  stagedReplaceNext,
  UNMARKED_WINDOW_MS,
  type Found,
} from "./replaceFollow.ts";
import { initStore, setDataKey } from "./store.ts";

const TRASHED_AT = Date.UTC(2026, 10, 1, 12, 0, 0);
const TAKEN_AT = Date.UTC(2024, 5, 1, 9, 30, 0);

function node(
  uid: string,
  opts: { name?: string; replaces?: string; createdMs?: number; trashedMs?: number; captureMs?: number; sha1?: string } = {},
): any {
  return {
    uid,
    name: { ok: true, value: opts.name ?? "IMG_1.jpg" },
    creationTime: new Date(opts.createdMs ?? TRASHED_AT - 60_000),
    ...(opts.trashedMs ? { trashTime: new Date(opts.trashedMs) } : {}),
    photo: { captureTime: new Date(opts.captureMs ?? TAKEN_AT) },
    activeRevision: {
      ok: true,
      value: {
        claimedAdditionalMetadata: opts.replaces ? { PhotosForProton: { Replaces: opts.replaces } } : {},
        claimedDigests: { sha1: opts.sha1 ?? `sha1-of-${uid}` },
      },
    },
  };
}

const old = () => node("vol~old", { trashedMs: TRASHED_AT, createdMs: Date.UTC(2020, 0, 1) });

const photosOf = (nodes: any[]) => {
  const byUid = new Map(nodes.map((n) => [n.uid, n]));
  return {
    iterateNodes: async function* (uids: string[]) {
      for (const uid of uids) yield byUid.get(uid) ?? { missingUid: uid };
    },
  };
};
const named = (uids: string[]) => async () => uids;

describe("finding the photo that replaced one in the trash", () => {
  it("takes the photo marked as replacing it", () => {
    const found = replacementOf(old(), [node("vol~other"), node("vol~new", { replaces: "old", createdMs: TRASHED_AT - 3 * 3_600_000 })]);

    expect(found).toEqual({ oldUid: "vol~old", newUid: "vol~new", by: "mark" });
  });

  it("follows a copy replaced again in turn to the one out of the trash", () => {
    const found = replacementOf(old(), [node("vol~mid", { replaces: "old", trashedMs: TRASHED_AT + 1 }), node("vol~last", { replaces: "mid" })]);

    expect(found).toEqual({ oldUid: "vol~old", newUid: "vol~last", by: "mark" });
  });

  it("takes no marked copy left beside a photo trashed long after the copy went up", () => {
    const keptCopy = node("vol~copy", { replaces: "old", createdMs: TRASHED_AT - REPLACE_WINDOW_MS - 1 });

    expect(replacementOf(old(), [keptCopy])).toBeNull();
  });

  it("takes no marked photo that went up after the original was already in the trash", () => {
    expect(replacementOf(old(), [node("vol~new", { replaces: "old", createdMs: TRASHED_AT + 3_600_000 })])).toBeNull();
  });

  it("takes the photo the mark index names, whatever its name", () => {
    const renamed = node("vol~new", { name: "Holiday.jpg", replaces: "old" });

    expect(replacementOf(old(), [renamed], new Map([["old", "vol~new"]]))).toEqual({ oldUid: "vol~old", newUid: "vol~new", by: "mark" });
  });

  it("takes an unmarked photo of the same name, capture time and other bytes uploaded within minutes of the trash", () => {
    const found = replacementOf(old(), [node("vol~new", { createdMs: TRASHED_AT - 30_000 })]);

    expect(found).toEqual({ oldUid: "vol~old", newUid: "vol~new", by: "name" });
  });

  it("takes no unmarked photo that is the same file put back", () => {
    expect(replacementOf(old(), [node("vol~new", { createdMs: TRASHED_AT + 30_000, sha1: "sha1-of-vol~old" })])).toBeNull();
  });

  it("takes no unmarked photo of the same name taken at another time", () => {
    expect(replacementOf(old(), [node("vol~new", { createdMs: TRASHED_AT + 30_000, captureMs: TAKEN_AT + 1000 })])).toBeNull();
  });

  it("takes no unmarked photo when the original's bytes are not known", () => {
    const unknown = node("vol~old", { trashedMs: TRASHED_AT, createdMs: Date.UTC(2020, 0, 1), sha1: "" });

    expect(replacementOf(unknown, [node("vol~new", { createdMs: TRASHED_AT })])).toBeNull();
  });

  it("takes no unmarked photo uploaded long before or after the original went to the trash", () => {
    expect(replacementOf(old(), [node("vol~new", { createdMs: TRASHED_AT - UNMARKED_WINDOW_MS - 1 })])).toBeNull();
    expect(replacementOf(old(), [node("vol~new", { createdMs: TRASHED_AT + UNMARKED_WINDOW_MS + 1 })])).toBeNull();
  });

  it("takes no unmarked photo of another name, or one of two that could be it", () => {
    expect(replacementOf(old(), [node("vol~new", { name: "IMG_2.jpg", createdMs: TRASHED_AT })])).toBeNull();
    expect(replacementOf(old(), [node("vol~a", { createdMs: TRASHED_AT }), node("vol~b", { createdMs: TRASHED_AT })])).toBeNull();
  });

  it("takes no photo marked as replacing another, whatever its name and time", () => {
    expect(replacementOf(old(), [node("vol~new", { replaces: "someone-else", createdMs: TRASHED_AT })])).toBeNull();
  });

  it("looks only for photos in the trash, by the names a replacement goes up under", async () => {
    const asked: string[][] = [];
    const photos = photosOf([old(), node("vol~live", { name: "IMG_9.jpg" }), node("vol~new", { replaces: "old" })]);
    const sameNamed = async (names: string[]) => {
      asked.push(names);
      return ["vol~new"];
    };

    const found = await findReplacements({ photos, sameNamed }, ["vol~old", "vol~live", "vol~gone"]);

    expect(found).toEqual([{ oldUid: "vol~old", newUid: "vol~new", by: "mark" }]);
    expect(asked).toEqual([nameVariants("IMG_1.jpg")]);
  });

  it("follows a chain through a trashed middle the name lookup does not list", async () => {
    const mid = node("vol~mid", { replaces: "old", trashedMs: TRASHED_AT + 1 });
    const last = node("vol~last", { replaces: "mid" });
    const photos = photosOf([old(), mid, last]);

    const found = await findReplacements({ photos, sameNamed: named(["vol~last"]) }, ["vol~old"]);

    expect(found).toEqual([{ oldUid: "vol~old", newUid: "vol~last", by: "mark" }]);
  });

  it("finds a renamed replacement through the marks seen in the library", async () => {
    const photos = photosOf([old(), node("vol~new", { name: "Edited.png", replaces: "old" })]);

    const found = await findReplacements({ photos, sameNamed: named([]), marks: () => new Map([["old", "vol~new"]]) }, ["vol~old"]);

    expect(found).toEqual([{ oldUid: "vol~old", newUid: "vol~new", by: "mark" }]);
  });

  it("finds a renamed replacement among the photos taken at the same time", async () => {
    const photos = photosOf([old(), node("vol~new", { name: "Edited.png", replaces: "old" })]);
    const sameCaptured = (ms: number) => (ms === TAKEN_AT ? ["vol~new"] : []);

    const found = await findReplacements({ photos, sameNamed: named([]), sameCaptured }, ["vol~old"]);

    expect(found).toEqual([{ oldUid: "vol~old", newUid: "vol~new", by: "mark" }]);
  });

  it("cannot tell when the names cannot be looked up", async () => {
    expect(await findReplacements({ photos: photosOf([old()]), sameNamed: async () => null }, ["vol~old"])).toBeNull();
  });

  it("looks up the photo's own name and its stem in every format a replacement is written in", () => {
    expect(nameVariants("IMG_1.HEIC")).toEqual(["IMG_1.HEIC", "IMG_1.jpg", "IMG_1.jpeg", "IMG_1.png", "IMG_1.webp", "IMG_1.mp4"]);
    expect(nameVariants("IMG_1.jpg")).toEqual(["IMG_1.jpg", "IMG_1.jpeg", "IMG_1.png", "IMG_1.webp", "IMG_1.mp4"]);
  });
});

describe("following a replacement made on another device", () => {
  beforeEach(() => {
    setDataKey(randomBytes(32));
    initStore(mkdtempSync(join(tmpdir(), "pfp-replace-follow-")));
  });

  it("moves the offline pin once, however often the replacement is found", () => {
    const followed = new Followed();
    const pins = new Set(["vol~old"]);
    const found: Found[] = [{ oldUid: "vol~old", newUid: "vol~new", by: "mark" }];
    const move = (f: Found) => {
      pins.delete(f.oldUid);
      pins.add(f.newUid);
    };

    expect(followEach(found, followed, move)).toBe(1);
    pins.add("vol~old");
    expect(followEach(found, followed, move)).toBe(0);

    expect([...pins].sort()).toEqual(["vol~new", "vol~old"]);
  });

  it("remembers what was followed across a restart", () => {
    new Followed().add("vol~new");

    expect(new Followed().has("vol~new")).toBe(true);
    expect(new Followed().has("vol~other")).toBe(false);
  });

  it("still acts on a replacement when the note cannot be written", () => {
    const acted: string[] = [];
    const locked = { has: () => false, add: () => { throw new Error("locked"); } };

    expect(followEach([{ oldUid: "vol~a", newUid: "vol~b", by: "name" }], locked, (f) => acted.push(f.newUid))).toBe(1);
    expect(acted).toEqual(["vol~b"]);
  });

  it("keeps the marks seen on photos across a restart", () => {
    expect(new ReplaceMarks().noteFrom([node("vol~new", { replaces: "old" }), node("vol~plain")])).toEqual([["vol~old", "vol~new"]]);

    expect(new ReplaceMarks().snapshot()).toEqual(new Map([["old", "vol~new"]]));
  });

  it("reads the changed photos for their marks", async () => {
    const marks = new ReplaceMarks();

    expect(await marks.noteUids(photosOf([node("vol~new", { replaces: "old" })]), ["vol~new", "vol~gone"])).toEqual([["vol~old", "vol~new"]]);

    expect(marks.snapshot()).toEqual(new Map([["old", "vol~new"]]));
  });
});

describe("a file saved over a photo whose replacement did not finish", () => {
  it("is dropped once a replacement holding exactly these bytes is in the library and the original in the trash", async () => {
    const photos = photosOf([old(), node("vol~new", { replaces: "old", sha1: "ABC123" })]);

    expect(await stagedReplaceNext({ photos, sameNamed: named(["vol~new"]) }, "vol~old", "abc123")).toBe("drop");
  });

  it("goes up beside a replacement made elsewhere with other bytes", async () => {
    const photos = photosOf([old(), node("vol~theirs", { replaces: "old", sha1: "other" })]);

    expect(await stagedReplaceNext({ photos, sameNamed: named(["vol~theirs"]) }, "vol~old", "abc123")).toBe("conflict");
  });

  it("is sent again as the replacement while the original is still live", async () => {
    const photos = photosOf([node("vol~old"), node("vol~new", { replaces: "old" })]);

    expect(await stagedReplaceNext({ photos, sameNamed: named(["vol~new"]) }, "vol~old", "abc123")).toBe("replace");
  });

  it("goes up as a new photo when the original is in the trash with no marked replacement", async () => {
    const photos = photosOf([old(), node("vol~same-name", { createdMs: TRASHED_AT, captureMs: TAKEN_AT + 5000 })]);

    expect(await stagedReplaceNext({ photos, sameNamed: named(["vol~same-name"]) }, "vol~old", "abc123")).toBe("upload");
  });

  it("goes up as a new photo when the original is gone for good", async () => {
    expect(await stagedReplaceNext({ photos: photosOf([]), sameNamed: named([]) }, "vol~old", "abc123")).toBe("upload");
  });

  it("waits when Drive cannot be asked", async () => {
    const failing = {
      iterateNodes: async function* (): AsyncGenerator<any> {
        throw new Error("offline");
      },
    };

    expect(await stagedReplaceNext({ photos: failing, sameNamed: named([]) }, "vol~old", "abc123")).toBe("wait");
    expect(await stagedReplaceNext({ photos: photosOf([old()]), sameNamed: async () => null }, "vol~old", "abc123")).toBe("wait");
  });
});
