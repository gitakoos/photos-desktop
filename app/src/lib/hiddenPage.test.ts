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
import { hiddenEmptyState } from "./hiddenPage";

describe("what the Hidden page says with nothing to show", () => {
  it("says no matches when the filter took every hidden photo", () => {
    expect(hiddenEmptyState(0, 0, true)).toBe("noMatches");
  });

  it("says nothing is hidden when nothing is", () => {
    expect(hiddenEmptyState(0, 0, false)).toBe("nothingHidden");
  });

  it("says nothing while a hidden album is left", () => {
    expect(hiddenEmptyState(0, 1, true)).toBeNull();
  });

  it("says nothing while a photo is shown", () => {
    expect(hiddenEmptyState(1, 0, false)).toBeNull();
  });
});
