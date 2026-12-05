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

import { tipAllowed } from "./Tooltip";

/** An element as far as the rule reads it: whether a menu is open, and whether it sits in one. */
function element(menuOpen: boolean, inMenu: boolean): Element {
  return {
    ownerDocument: { querySelector: () => (menuOpen ? {} : null) },
    closest: () => (inMenu ? {} : null),
  } as unknown as Element;
}

describe("tipAllowed", () => {
  it("shows a control's tip while no menu is open", () => {
    expect(tipAllowed(element(false, false))).toBe(true);
  });

  it("holds the tip of a control behind an open menu", () => {
    expect(tipAllowed(element(true, false))).toBe(false);
  });

  it("shows the tip of a row in the open menu", () => {
    expect(tipAllowed(element(true, true))).toBe(true);
  });
});
