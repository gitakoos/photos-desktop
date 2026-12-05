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

import { scrollToShowRow } from "./ViewerFilmstrip";

describe("the contents list following the selection", () => {
  it("stays put while the selected row is in view", () => {
    expect(scrollToShowRow(5, 0, 600, 60)).toBeNull();
  });

  it("scrolls down just far enough to show a row below the view", () => {
    expect(scrollToShowRow(10, 0, 600, 60)).toBe(60);
  });

  it("scrolls up to the top of a row above the view", () => {
    expect(scrollToShowRow(2, 300, 600, 60)).toBe(120);
  });

  it("counts a row cut off at the bottom edge as out of view", () => {
    expect(scrollToShowRow(9, 0, 590, 60)).toBe(10);
  });

  it("keeps the first row at the very top", () => {
    expect(scrollToShowRow(0, 30, 600, 60)).toBe(0);
  });
});
