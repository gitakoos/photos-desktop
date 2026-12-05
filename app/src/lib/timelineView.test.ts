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
import { narrowByFilter, orderTimeline } from "./timelineView";

const item = (uid: string, tags: number[] = []) => ({ uid, tags });
const names: Record<string, string> = { a: "img10.jpg", b: "img9.jpg", c: "beach.jpg" };
const nameOf = (it: { uid: string }) => names[it.uid] ?? "";
const uids = (list: { uid: string }[]) => list.map((it) => it.uid);

describe("orderTimeline", () => {
  it("keeps the newest first by date taken", () => {
    expect(uids(orderTimeline([item("a"), item("b"), item("c")], { by: "taken", asc: false }, nameOf))).toEqual(["a", "b", "c"]);
  });

  it("turns the list round for oldest first", () => {
    expect(uids(orderTimeline([item("a"), item("b"), item("c")], { by: "taken", asc: true }, nameOf))).toEqual(["c", "b", "a"]);
  });

  it("sorts by name A first, reading numbers as numbers", () => {
    expect(uids(orderTimeline([item("a"), item("b"), item("c")], { by: "name", asc: true }, nameOf))).toEqual(["c", "b", "a"]);
  });

  it("sorts by name Z first when turned round", () => {
    expect(uids(orderTimeline([item("a"), item("b"), item("c")], { by: "name", asc: false }, nameOf))).toEqual(["a", "b", "c"]);
  });

  it("gives nothing back for nothing", () => {
    expect(orderTimeline([], { by: "name", asc: true }, nameOf)).toEqual([]);
  });
});

describe("narrowByFilter", () => {
  const list = [item("fav", [0]), item("shot", [1]), item("plain")];
  const noVideo = () => false;

  it("keeps everything with no category and all media", () => {
    expect(uids(narrowByFilter(list, [], "all", noVideo))).toEqual(["fav", "shot", "plain"]);
  });

  it("keeps an item with a tag of any chosen category", () => {
    expect(uids(narrowByFilter(list, [[0], [1]], "all", noVideo))).toEqual(["fav", "shot"]);
  });

  it("keeps only videos when videos are asked for", () => {
    expect(uids(narrowByFilter(list, [], "video", (it) => it.uid === "shot"))).toEqual(["shot"]);
  });

  it("counts an item it cannot tell as a photo", () => {
    expect(uids(narrowByFilter(list, [], "photo", () => undefined))).toEqual(["fav", "shot", "plain"]);
  });
});
