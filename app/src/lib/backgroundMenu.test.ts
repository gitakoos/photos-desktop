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
import { backgroundMenuItems, type BackgroundPlace } from "./backgroundMenu";

const at = (over: Partial<BackgroundPlace>): BackgroundPlace => ({
  view: "photos",
  filtered: false,
  albumOpen: false,
  arranging: false,
  libraryPage: null,
  overPage: false,
  ...over,
});

describe("the menu on a page's empty space", () => {
  it("offers the uploads and a reload on the timeline", () => {
    expect(backgroundMenuItems(at({}))).toEqual([["uploadFiles", "uploadFolder"], ["reload"]]);
  });

  it("offers only a reload on a narrowed timeline such as Favorites or a person", () => {
    expect(backgroundMenuItems(at({ filtered: true }))).toEqual([["reload"]]);
  });

  it("offers a new album and the album uploads on the album list", () => {
    expect(backgroundMenuItems(at({ view: "albums" }))).toEqual([
      ["newAlbum"],
      ["uploadFolderAsAlbum", "uploadIntoNewAlbum"],
      ["reload"],
    ]);
  });

  it("offers adding photos inside an open album", () => {
    expect(backgroundMenuItems(at({ view: "albums", albumOpen: true }))).toEqual([["addFromLibrary", "addFromComputer"], ["reload"]]);
  });

  it("offers nothing while an album is being rearranged", () => {
    expect(backgroundMenuItems(at({ view: "albums", albumOpen: true, arranging: true }))).toEqual([]);
  });

  it("offers a reload on the library pages", () => {
    expect(backgroundMenuItems(at({ view: "albums", libraryPage: "people" }))).toEqual([["reload"]]);
    expect(backgroundMenuItems(at({ view: "albums", libraryPage: "hidden" }))).toEqual([["reload"]]);
    expect(backgroundMenuItems(at({ view: "albums", libraryPage: "duplicates" }))).toEqual([["reload"]]);
  });

  it("offers nothing on the map, which takes its own clicks", () => {
    expect(backgroundMenuItems(at({ view: "albums", libraryPage: "map" }))).toEqual([]);
  });

  it("offers a reload in Shared and the trash", () => {
    expect(backgroundMenuItems(at({ view: "shared" }))).toEqual([["reload"]]);
    expect(backgroundMenuItems(at({ view: "trash" }))).toEqual([["reload"]]);
  });

  it("leaves My files to its own menu", () => {
    expect(backgroundMenuItems(at({ view: "myfiles" }))).toEqual([]);
  });

  it("offers nothing while the upload or settings page is over the view", () => {
    expect(backgroundMenuItems(at({ overPage: true }))).toEqual([]);
  });
});
