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
import { inBarOrder, type SelectionBarKey } from "./selectionBarOrder";

const keys = (list: SelectionBarKey[]) => inBarOrder(list.map((key) => ({ key }))).map((a) => a.key);

describe("the selection bar's order", () => {
  it("puts Unhide first in Hidden, where the timeline starts with its own actions", () => {
    expect(keys(["editDate", "editPlace", "download", "offlineAdd", "unhide", "trash"])).toEqual([
      "unhide",
      "editDate",
      "editPlace",
      "download",
      "offlineAdd",
      "trash",
    ]);
  });

  it("keeps the timeline's order, Hide before Trash", () => {
    expect(keys(["trash", "hide", "download", "addToAlbum"])).toEqual(["addToAlbum", "download", "hide", "trash"]);
  });

  it("puts Share after Add to album and before the rest of the organize actions", () => {
    expect(keys(["labels", "share", "addToAlbum", "download"])).toEqual([
      "addToAlbum",
      "share",
      "labels",
      "download",
    ]);
  });

  it("puts Restore first and Delete forever last in the trash", () => {
    expect(keys(["deleteForever", "restore"])).toEqual(["restore", "deleteForever"]);
  });

  it("puts Download as ZIP right after Download", () => {
    expect(keys(["freeUp", "downloadZip", "download"])).toEqual(["download", "downloadZip", "freeUp"]);
  });

  it("gives nothing back for nothing", () => {
    expect(keys([])).toEqual([]);
  });
});
