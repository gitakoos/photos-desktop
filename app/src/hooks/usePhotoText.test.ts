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

import { hitsLookup } from "./usePhotoText";

describe("the photos found by their words", () => {
  const holds = hitsLookup([
    { phrase: "tofu", keys: ["linkA"] },
    { phrase: "soy sauce", keys: [] },
  ]);

  it("finds a timeline photo by its Drive link id", () => {
    expect(holds("tofu", "vol~linkA")).toBe(true);
  });

  it("finds no photo for a phrase no photo holds", () => {
    expect(holds("soy sauce", "vol~linkA")).toBe(false);
  });

  it("finds no photo for a phrase not asked about", () => {
    expect(holds("miso", "vol~linkA")).toBe(false);
  });
});
