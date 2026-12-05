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
import { actedOnSelection, contextTarget, fromKeyboard, isMenuKey, keyboardTarget, menuPoint, opensSelectionMenu } from "./contextTarget";

describe("contextTarget", () => {
  it("acts on an item outside the selection alone and outlines it", () => {
    expect(contextTarget(new Set(["a", "b"]), "c")).toEqual({ uids: ["c"], fromSelection: false, outlined: "c" });
  });

  it("acts on an item alone when nothing is selected", () => {
    expect(contextTarget(new Set(), "a")).toEqual({ uids: ["a"], fromSelection: false, outlined: "a" });
  });

  it("acts on the whole selection when the item is in it", () => {
    expect(contextTarget(new Set(["a", "b"]), "b")).toEqual({ uids: ["a", "b"], fromSelection: true, outlined: null });
  });

  it("treats a selection of one as the selection", () => {
    expect(contextTarget(new Set(["a"]), "a")).toEqual({ uids: ["a"], fromSelection: true, outlined: null });
  });

  it("does not change the selection it is given", () => {
    const selected = new Set(["a"]);

    contextTarget(selected, "b");

    expect([...selected]).toEqual(["a"]);
  });
});

describe("opensSelectionMenu", () => {
  it("opens the selection's menu on an item of a selection of several", () => {
    expect(opensSelectionMenu(new Set(["a", "b"]), "a")).toBe(true);
  });

  it("opens the item's own menu on an item outside the selection", () => {
    expect(opensSelectionMenu(new Set(["a", "b"]), "c")).toBe(false);
  });

  it("opens the item's own menu when it is the only one selected", () => {
    expect(opensSelectionMenu(new Set(["a"]), "a")).toBe(false);
  });

  it("opens the item's own menu with nothing selected", () => {
    expect(opensSelectionMenu(new Set(), "a")).toBe(false);
  });
});

describe("actedOnSelection", () => {
  it("lets the selection go after an action on all of it", () => {
    expect(actedOnSelection(new Set(["a", "b"]), ["a", "b"])).toBe(true);
  });

  it("keeps the selection after an action on an item outside it", () => {
    expect(actedOnSelection(new Set(["a", "b"]), ["c"])).toBe(false);
  });

  it("keeps the selection when only part of the action was in it", () => {
    expect(actedOnSelection(new Set(["a"]), ["a", "c"])).toBe(false);
  });

  it("has nothing to let go with no selection", () => {
    expect(actedOnSelection(new Set(), ["a"])).toBe(false);
  });

  it("lets nothing go for an action on nothing", () => {
    expect(actedOnSelection(new Set(["a"]), [])).toBe(false);
  });
});

describe("keyboardTarget", () => {
  it("is the selection when there is one", () => {
    expect(keyboardTarget(new Set(["a", "b"]))).toEqual({ uids: ["a", "b"], fromSelection: true, outlined: null });
  });

  it("is nothing with an empty selection, so the background menu opens", () => {
    expect(keyboardTarget(new Set())).toBeNull();
  });
});

describe("isMenuKey", () => {
  const key = (k: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({
    key: k,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    ...mods,
  });

  it("takes the menu key", () => {
    expect(isMenuKey(key("ContextMenu"))).toBe(true);
  });

  it("takes Shift+F10", () => {
    expect(isMenuKey(key("F10", { shiftKey: true }))).toBe(true);
  });

  it("leaves F10 alone", () => {
    expect(isMenuKey(key("F10"))).toBe(false);
  });

  it("leaves Ctrl+Shift+F10 alone", () => {
    expect(isMenuKey(key("F10", { shiftKey: true, ctrlKey: true }))).toBe(false);
  });
});

describe("fromKeyboard", () => {
  it("is the mouse for a right-click", () => {
    expect(fromKeyboard({ clientX: 5, clientY: 5, button: 2, ctrlKey: false })).toBe(false);
  });

  it("is the mouse for a Ctrl+click", () => {
    expect(fromKeyboard({ clientX: 5, clientY: 5, button: 0, ctrlKey: true })).toBe(false);
  });

  it("is the keyboard for the menu key", () => {
    expect(fromKeyboard({ clientX: 0, clientY: 0, button: 0, ctrlKey: false })).toBe(true);
  });
});

describe("menuPoint", () => {
  it("opens where the pointer is", () => {
    expect(menuPoint({ clientX: 40, clientY: 50, button: 2, ctrlKey: false }, { left: 100, bottom: 200 })).toEqual({ x: 40, y: 50 });
  });

  it("opens at the item's corner for a menu opened from the keyboard", () => {
    expect(menuPoint({ clientX: 0, clientY: 0, button: 0, ctrlKey: false }, { left: 100, bottom: 200 })).toEqual({ x: 112, y: 188 });
  });

  it("stays at the event's point with no item to anchor to", () => {
    expect(menuPoint({ clientX: 7, clientY: 9, button: 0, ctrlKey: false }, null)).toEqual({ x: 7, y: 9 });
  });
});
