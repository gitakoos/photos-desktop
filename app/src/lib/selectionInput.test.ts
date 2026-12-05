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
import { clampRect, selectionKeyAction, takesTyping, type SelectionKeyState } from "./selectionInput";

const press = (key: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
  key,
  ctrl: !!mods.ctrl,
  alt: !!mods.alt,
  shift: !!mods.shift,
});
const idle: SelectionKeyState = { typing: false, blocked: false, selected: 3, selectable: 10, canTrash: true };

describe("the drag band on screen", () => {
  const grid = { x1: 240, y1: 60, x2: 1200, y2: 800 };

  it("stays as drawn inside the grid", () => {
    expect(clampRect({ x1: 300, y1: 100, x2: 500, y2: 400 }, grid)).toEqual({ x1: 300, y1: 100, x2: 500, y2: 400 });
  });

  it("stops at the grid's left edge rather than covering the sidebar", () => {
    expect(clampRect({ x1: 20, y1: 100, x2: 500, y2: 400 }, grid)).toEqual({ x1: 240, y1: 100, x2: 500, y2: 400 });
  });

  it("stops at the top and bottom while the pointer is past them for the auto-scroll", () => {
    expect(clampRect({ x1: 300, y1: 10, x2: 500, y2: 950 }, grid)).toEqual({ x1: 300, y1: 60, x2: 500, y2: 800 });
  });

  it("stops at the right edge", () => {
    expect(clampRect({ x1: 1100, y1: 100, x2: 1400, y2: 200 }, grid)).toEqual({ x1: 1100, y1: 100, x2: 1200, y2: 200 });
  });

  it("is gone when none of it is over the grid", () => {
    expect(clampRect({ x1: 0, y1: 100, x2: 200, y2: 400 }, grid)).toBeNull();
  });

  it("is gone when it only touches the edge", () => {
    expect(clampRect({ x1: 100, y1: 100, x2: 240, y2: 400 }, grid)).toBeNull();
  });
});

describe("what takes typing", () => {
  it("counts text inputs, text areas, lists and editable text", () => {
    expect(takesTyping({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(takesTyping({ tagName: "INPUT" })).toBe(true);
    expect(takesTyping({ tagName: "TEXTAREA" })).toBe(true);
    expect(takesTyping({ tagName: "SELECT" })).toBe(true);
    expect(takesTyping({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("leaves out switches, buttons and the page itself", () => {
    expect(takesTyping({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(takesTyping({ tagName: "BUTTON" })).toBe(false);
    expect(takesTyping({ tagName: "BODY" })).toBe(false);
    expect(takesTyping(null)).toBe(false);
  });
});

describe("the selection keys", () => {
  it("lets Escape go of the selection", () => {
    expect(selectionKeyAction(press("Escape"), idle)).toBe("clear");
  });

  it("does nothing on Escape with nothing selected", () => {
    expect(selectionKeyAction(press("Escape"), { ...idle, selected: 0 })).toBeNull();
  });

  it("leaves Escape to a text field that has the focus", () => {
    expect(selectionKeyAction(press("Escape"), { ...idle, typing: true })).toBeNull();
  });

  it("leaves Escape to an open dialog, menu or viewer", () => {
    expect(selectionKeyAction(press("Escape"), { ...idle, blocked: true })).toBeNull();
  });

  it("selects everything on Ctrl+A", () => {
    expect(selectionKeyAction(press("a", { ctrl: true }), { ...idle, selected: 0 })).toBe("selectAll");
    expect(selectionKeyAction(press("A", { ctrl: true, shift: true }), idle)).toBe("selectAll");
  });

  it("leaves Ctrl+Alt+A to the keyboard, where it is AltGr", () => {
    expect(selectionKeyAction(press("a", { ctrl: true, alt: true }), idle)).toBeNull();
  });

  it("does nothing on Ctrl+A in a view with nothing to select", () => {
    expect(selectionKeyAction(press("a", { ctrl: true }), { ...idle, selectable: 0 })).toBeNull();
  });

  it("leaves Ctrl+A to a text field", () => {
    expect(selectionKeyAction(press("a", { ctrl: true }), { ...idle, typing: true })).toBeNull();
  });

  it("trashes the selection on Delete where the view trashes", () => {
    expect(selectionKeyAction(press("Delete"), idle)).toBe("trash");
  });

  it("does not trash on Delete where the view has no trash", () => {
    expect(selectionKeyAction(press("Delete"), { ...idle, canTrash: false })).toBeNull();
  });

  it("does not trash on Delete with nothing selected", () => {
    expect(selectionKeyAction(press("Delete"), { ...idle, selected: 0 })).toBeNull();
  });

  it("does not trash on Shift+Delete", () => {
    expect(selectionKeyAction(press("Delete", { shift: true }), idle)).toBeNull();
  });

  it("ignores every other key", () => {
    expect(selectionKeyAction(press("Enter"), idle)).toBeNull();
    expect(selectionKeyAction(press("Backspace"), idle)).toBeNull();
  });
});
