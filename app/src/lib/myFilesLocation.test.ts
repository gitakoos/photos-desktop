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
import { locationPath } from "./myFilesLocation";

const root = { name: "" };

describe("the location of an item in My files", () => {
  it("is the place alone for an item at the top", () => {
    expect(locationPath([root], { label: "My files" })).toBe("/My files");
  });

  it("names the folder the item is in", () => {
    expect(locationPath([root, { name: "02 - Végzettség" }], { label: "My files" })).toBe("/My files/02 - Végzettség");
  });

  it("names every folder above a nested item", () => {
    expect(locationPath([root, { name: "Work" }, { name: "2026" }, { name: "Taxes" }], { label: "My files" })).toBe(
      "/My files/Work/2026/Taxes",
    );
  });

  it("starts inside a share from the list it came from and the item shared", () => {
    expect(locationPath([{ name: "" }, { name: "Trip" }, { name: "Day 1" }], { label: "Shared with me" })).toBe(
      "/Shared with me/Trip/Day 1",
    );
  });

  it("starts inside a computer from Computers and the computer's name", () => {
    expect(locationPath([{ name: "Laptop" }, { name: "Desktop" }], { label: "Computers", device: { unnamed: "Unnamed computer" } })).toBe(
      "/Computers/Laptop/Desktop",
    );
  });

  it("names a computer with no name of its own", () => {
    expect(locationPath([{ name: "" }], { label: "Computers", device: { unnamed: "Unnamed computer" } })).toBe("/Computers/Unnamed computer");
  });

  it("is the place alone while the chain is still empty", () => {
    expect(locationPath([], { label: "My files" })).toBe("/My files");
  });
});
