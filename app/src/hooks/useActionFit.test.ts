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
import { nextFit } from "./useActionFit";

describe("nextFit", () => {
  it("drops the labels first on a row that shows them", () => {
    expect(nextFit({ tier: "full", shown: 5 }, 5, true)).toEqual({ tier: "icons", shown: 5 });
  });

  it("moves one action into the menu at a time on an icon row", () => {
    expect(nextFit({ tier: "icons", shown: 5 }, 5, false)).toEqual({ tier: "icons", shown: 4 });
  });

  it("keeps at least one action on the row", () => {
    expect(nextFit({ tier: "icons", shown: 1 }, 5, false)).toBeNull();
  });

  it("moves the last action into the menu too on a row that may hold none", () => {
    expect(nextFit({ tier: "icons", shown: 1 }, 5, false, 0)).toEqual({ tier: "icons", shown: 0 });
  });
});
