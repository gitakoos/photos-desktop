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
import { menuOf } from "./menuGroups";

type Row = { key: string; separator?: boolean };
const row = (key: string): Row => ({ key });

describe("a menu built from groups", () => {
  it("puts one divider before each group after the first", () => {
    expect(menuOf<Row>([[row("a"), row("b")], [row("c")]])).toEqual([
      { key: "a", separator: false },
      { key: "b", separator: false },
      { key: "c", separator: true },
    ]);
  });

  it("leaves out the rows that do not apply", () => {
    expect(menuOf<Row>([[row("a"), false, null, undefined]])).toEqual([{ key: "a", separator: false }]);
  });

  it("draws no divider for a group with nothing left", () => {
    expect(menuOf<Row>([[row("a")], [false], [row("c")]])).toEqual([
      { key: "a", separator: false },
      { key: "c", separator: true },
    ]);
  });

  it("starts with no divider when the first groups are empty", () => {
    expect(menuOf<Row>([[null], [row("b")]])).toEqual([{ key: "b", separator: false }]);
  });

  it("is empty when nothing applies", () => {
    expect(menuOf<Row>([[false], []])).toEqual([]);
  });
});
