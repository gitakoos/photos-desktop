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
import { startView } from "./startPage";

const on = { myFilesAccess: true, sidebarLayout: true };

describe("the page the app opens on", () => {
  it("is My files when chosen and My files is on", () => {
    expect(startView({ ...on, startPage: "myfiles" })).toBe("myfiles");
  });

  it("is Photos when Photos is chosen", () => {
    expect(startView({ ...on, startPage: "photos" })).toBe("photos");
  });

  it("falls back to Photos when My files was chosen but is turned off", () => {
    expect(startView({ myFilesAccess: false, sidebarLayout: true, startPage: "myfiles" })).toBe("photos");
  });

  it("falls back to Photos without the sidebar My files lives in", () => {
    expect(startView({ myFilesAccess: true, sidebarLayout: false, startPage: "myfiles" })).toBe("photos");
  });

  it("is Photos for settings saved before the choice existed", () => {
    expect(startView(on)).toBe("photos");
  });

  it("is Photos for a value it does not know", () => {
    expect(startView({ ...on, startPage: "albums" })).toBe("photos");
  });
});
