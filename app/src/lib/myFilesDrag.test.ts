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
import { dragSelection, dropPlan, pastDragStart, pressStart } from "./myFilesDrag";

const dragged = new Set(["a", "b"]);

describe("dropping the selection on a folder", () => {
  it("moves the items into a folder of the list", () => {
    expect(dropPlan({ uid: "docs", kind: "folder" }, dragged, "here", false)).toEqual({ mode: "move", targetUid: "docs" });
  });

  it("copies them instead while Ctrl is held", () => {
    expect(dropPlan({ uid: "docs", kind: "folder" }, dragged, "here", true)).toEqual({ mode: "copy", targetUid: "docs" });
  });

  it("moves them to the top of My files from the first step of the path", () => {
    expect(dropPlan({ uid: "", kind: "crumb" }, dragged, "here", false)).toEqual({ mode: "move", targetUid: undefined });
  });

  it("does nothing on a folder that is one of the items dragged", () => {
    expect(dropPlan({ uid: "a", kind: "folder" }, dragged, "here", false)).toBeNull();
  });

  it("does nothing for a move into the folder the items are in already", () => {
    expect(dropPlan({ uid: "here", kind: "crumb" }, dragged, "here", false)).toBeNull();
  });

  it("copies into the folder the items are in, under free names, with Ctrl", () => {
    expect(dropPlan({ uid: "here", kind: "crumb" }, dragged, "here", true)).toEqual({ mode: "copy", targetUid: "here" });
  });

  it("does nothing off any folder", () => {
    expect(dropPlan(null, dragged, "here", false)).toBeNull();
  });

  it("does nothing with nothing dragged", () => {
    expect(dropPlan({ uid: "docs", kind: "folder" }, new Set(), "here", false)).toBeNull();
  });
});

describe("when a press becomes a drag", () => {
  it("waits while the pointer stays near the press", () => {
    expect(pastDragStart({ x: 10, y: 10 }, { x: 15, y: 14 })).toBe(false);
  });

  it("starts once the pointer goes far enough", () => {
    expect(pastDragStart({ x: 10, y: 10 }, { x: 10, y: 16 })).toBe(true);
  });
});

describe("what a press in the list starts", () => {
  const press = { button: 0, onItem: true, onDot: false, shift: false, canDrag: true };

  it("drags an item pressed, selected or not", () => {
    expect(pressStart(press)).toBe("drag");
  });

  it("starts the selection band on the space around the items", () => {
    expect(pressStart({ ...press, onItem: false })).toBe("marquee");
  });

  it("starts no band inside an item that cannot be dragged now", () => {
    expect(pressStart({ ...press, canDrag: false })).toBe("none");
  });

  it("leaves a Shift press on an item to the click's range", () => {
    expect(pressStart({ ...press, shift: true })).toBe("none");
  });

  it("leaves a press on the selection dot to the dot", () => {
    expect(pressStart({ ...press, onDot: true })).toBe("none");
  });

  it("starts nothing with the right button", () => {
    expect(pressStart({ ...press, button: 2, onItem: false })).toBe("none");
  });
});

describe("what a drag carries", () => {
  it("carries the whole selection from one of its items", () => {
    expect(dragSelection("a", new Set(["a", "b"]))).toEqual(new Set(["a", "b"]));
  });

  it("carries only an item pressed outside the selection, which becomes the selection", () => {
    expect(dragSelection("c", new Set(["a", "b"]))).toEqual(new Set(["c"]));
  });

  it("carries the item pressed with nothing selected", () => {
    expect(dragSelection("c", new Set())).toEqual(new Set(["c"]));
  });
});
