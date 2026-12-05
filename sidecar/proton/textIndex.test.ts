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

import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TEXT_DIR, initStore, setDataKey, wipeCache, writeSealedAtomic } from "./store.ts";
import { MAX_PHOTO_TEXT, TextStore, decodeTextShard, encodeTextShard, photoText, textHolds } from "./textIndex.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pfp-text-"));
  initStore(dir);
  setDataKey(randomBytes(32));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function loaded(): TextStore {
  const store = new TextStore();
  store.load();
  return store;
}

describe("the text kept for a photo", () => {
  it("is folded, its spaces made single, a line per block", () => {
    expect(photoText(["  Organic   TOFU ", "", "Szója szósz"])).toBe("organic tofu\nszoja szosz");
  });

  it("holds a phrase that runs from one line on to the next", () => {
    expect(textHolds("organic\ntofu", "organic tofu")).toBe(true);
    expect(textHolds("organic\ntofu", "tofu")).toBe(true);
    expect(textHolds("organic\ntofu", "tofu organic")).toBe(false);
  });

  it("is cut at its longest", () => {
    expect(photoText(["a".repeat(MAX_PHOTO_TEXT + 10)])).toHaveLength(MAX_PHOTO_TEXT);
  });
});

describe("a text shard", () => {
  it("comes back as written: text, no text, and could not be read", () => {
    const shard = new Map<string, string | null>([
      ["vol~a", "tofu\nmiso"],
      ["vol~b", ""],
      ["vol~c", null],
      ["vol~á", "étel"],
    ]);
    expect(decodeTextShard(encodeTextShard(shard))).toEqual(shard);
  });

  it("is refused when cut short", () => {
    const blob = encodeTextShard(new Map([["vol~a", "tofu"]]));
    expect(() => decodeTextShard(blob.subarray(0, blob.length - 2))).toThrow();
  });
});

describe("the text store", () => {
  it("keeps every photo's text across a restart, an empty text as read with none", () => {
    const store = loaded();
    store.put("vol~a", "organic tofu");
    store.put("vol~b", "");
    store.put("vol~c", null);
    store.flush();
    const again = loaded();
    expect(again.get("vol~a")).toBe("organic tofu");
    expect(again.get("vol~b")).toBe("");
    expect(again.has("vol~b")).toBe(true);
    expect(again.get("vol~c")).toBeNull();
    expect(again.get("vol~d")).toBeUndefined();
  });

  it("answers each phrase with the link ids of the photos whose text holds it", () => {
    const store = loaded();
    store.put("vol~a", "organic\ntofu");
    store.put("vol~b", "tofu salad");
    store.put("vol~c", "");
    store.put("vol~d", null);
    expect(store.matching(["Tofu", "organic tofu", "miso"])).toEqual([
      { phrase: "Tofu", keys: expect.arrayContaining(["a", "b"]) },
      { phrase: "organic tofu", keys: ["a"] },
      { phrase: "miso", keys: [] },
    ]);
    expect(store.matching(["tofu"])[0].keys).toHaveLength(2);
  });

  it("keeps only the photos still in the library", () => {
    const store = loaded();
    store.put("vol~a", "tofu");
    store.put("vol~gone", "tofu");
    store.keepOnly(new Set(["vol~a"]));
    store.flush();
    const again = loaded();
    expect(again.has("vol~a")).toBe(true);
    expect(again.has("vol~gone")).toBe(false);
  });

  it("moves a photo's text to the copy that replaced it", () => {
    const store = loaded();
    store.put("vol~old", "tofu");
    expect(store.move("vol~old", "vol~new")).toBe(true);
    store.flush();
    const again = loaded();
    expect(again.get("vol~new")).toBe("tofu");
    expect(again.has("vol~old")).toBe(false);
  });

  it("moves nothing onto a copy that has text of its own", () => {
    const store = loaded();
    store.put("vol~old", "tofu");
    store.put("vol~new", "miso");
    expect(store.move("vol~old", "vol~new")).toBe(false);
    expect(store.get("vol~new")).toBe("miso");
  });

  it("drops the text read by another model, so every photo is read again", () => {
    const store = loaded();
    store.put("vol~a", "tofu");
    store.flush();
    writeSealedAtomic(join(dir, TEXT_DIR, "model.enc"), Buffer.from("an older reader", "utf8"));
    expect(loaded().has("vol~a")).toBe(false);
  });

  it("empties on clear, on disk too", () => {
    const store = loaded();
    store.put("vol~a", "tofu");
    store.flush();
    store.clear();
    expect(store.has("vol~a")).toBe(false);
    expect(loaded().has("vol~a")).toBe(false);
  });

  it("goes with the rest of the account's data on a sign-out", () => {
    const store = loaded();
    store.put("vol~a", "tofu");
    store.flush();
    expect(existsSync(join(dir, TEXT_DIR))).toBe(true);
    wipeCache();
    expect(existsSync(join(dir, TEXT_DIR))).toBe(false);
  });
});
