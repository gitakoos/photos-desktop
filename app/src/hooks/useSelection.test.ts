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
import { pressedEmpty } from "./useSelection";

const pressOn = (hit: string | null) => ({ closest: (selector: string) => (hit && selector.includes(hit) ? {} : null) });

describe("a press on the bare background", () => {
  it("counts a press beside the items", () => {
    expect(pressedEmpty(pressOn(null) as unknown as EventTarget)).toBe(true);
  });

  it("does not count a press on an item", () => {
    expect(pressedEmpty(pressOn("[data-uid]") as unknown as EventTarget)).toBe(false);
  });

  it("does not count a press on a button", () => {
    expect(pressedEmpty(pressOn("button") as unknown as EventTarget)).toBe(false);
  });

  it("does not count a press with no element under it", () => {
    expect(pressedEmpty(null)).toBe(false);
  });
});
