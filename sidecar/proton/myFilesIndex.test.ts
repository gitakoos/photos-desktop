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

import { INDEX_FRESH_MS, KeptIndex } from "./myFilesIndex.ts";

const hit = (uid: string, name: string) => ({ uid, name, kind: "file" as const, isMedia: false, parentUid: "root", parentPath: "" });

const fileHolding = (text: string | null) => {
  let held: Buffer | null = text === null ? null : Buffer.from(text);
  return { read: () => held, write: (plain: Buffer) => void (held = plain), get: () => held?.toString("utf8") ?? null };
};

describe("the kept index of My files", () => {
  it("is empty and due when nothing was kept", () => {
    const index = new KeptIndex(fileHolding(null));

    expect(index.has()).toBe(false);
    expect(index.due(0)).toBe(true);
    expect(index.search("a", 10)).toEqual([]);
  });

  it("treats an unreadable copy as none", () => {
    const index = new KeptIndex(fileHolding("not json"));

    expect(index.has()).toBe(false);
  });

  it("drops entries that are not names of My files", () => {
    const index = new KeptIndex(fileHolding(JSON.stringify({ at: 5, entries: [hit("a", "Report.pdf"), { uid: 1 }, null] })));

    expect(index.search("report", 10)).toEqual([hit("a", "Report.pdf")]);
  });

  it("finds names case and accents aside, up to the limit", () => {
    const index = new KeptIndex(fileHolding(null));
    index.replace([hit("1", "Élet.jpg"), hit("2", "elet 2.jpg"), hit("3", "other.txt")], 0);

    expect(index.search("elet", 10).map((h) => h.uid)).toEqual(["1", "2"]);
    expect(index.search("elet", 1).map((h) => h.uid)).toEqual(["1"]);
  });

  it("writes what it was given so the next start reads it", () => {
    const file = fileHolding(null);
    new KeptIndex(file).replace([hit("1", "a.txt")], 42);

    const again = new KeptIndex(file);

    expect(again.has()).toBe(true);
    expect(again.search("a.txt", 10)).toEqual([hit("1", "a.txt")]);
  });

  it("is due once older than its freshness, or after a change here", () => {
    const index = new KeptIndex(fileHolding(null));
    index.replace([], 1000);

    expect(index.due(1000 + INDEX_FRESH_MS)).toBe(false);
    expect(index.due(1001 + INDEX_FRESH_MS)).toBe(true);
    index.markStale();
    expect(index.due(1000)).toBe(true);
  });
});
