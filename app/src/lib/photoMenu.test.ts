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
import { photoMenu } from "./photoMenu";

type Row = { key: string; separator?: boolean };
const row = (key: string): Row => ({ key });
const shape = (rows: Row[]) => rows.map((r) => (r.separator ? `| ${r.key}` : r.key));

describe("a photo's right-click menu", () => {
  it("sets view, organize, edit, take along, hide and trash apart in that order", () => {
    const menu = photoMenu<Row>({
      trash: row("trash"),
      hide: row("hide"),
      download: row("download"),
      editDate: row("editDate"),
      favorite: row("favorite"),
      album: row("album"),
      open: row("open"),
    });
    expect(shape(menu)).toEqual(["open", "| album", "favorite", "| editDate", "| download", "| hide", "| trash"]);
  });

  it("keeps the same order whatever order the view lists its rows in", () => {
    const a = photoMenu<Row>({ share: row("share"), offline: row("offline"), download: row("download"), reveal: row("reveal") });
    const b = photoMenu<Row>({ reveal: row("reveal"), download: row("download"), offline: row("offline"), share: row("share") });
    expect(shape(a)).toEqual(["share", "offline", "download", "reveal"]);
    expect(shape(b)).toEqual(shape(a));
  });

  it("puts Download as ZIP right after Download", () => {
    const menu = photoMenu<Row>({ reveal: row("reveal"), downloadZip: row("downloadZip"), download: row("download") });
    expect(shape(menu)).toEqual(["download", "downloadZip", "reveal"]);
  });

  it("leaves out the rows that do not apply, and their divider with an emptied group", () => {
    const menu = photoMenu<Row>({ open: row("open"), rename: false, compress: undefined, share: null, trash: row("trash") });
    expect(shape(menu)).toEqual(["open", "| trash"]);
  });

  it("puts removing from an album and the cover with the album rows", () => {
    const menu = photoMenu<Row>({ cover: row("cover"), removeFromAlbum: row("removeFromAlbum"), album: row("album") });
    expect(shape(menu)).toEqual(["album", "removeFromAlbum", "cover"]);
  });

  it("puts the editors and the makers in one group", () => {
    const menu = photoMenu<Row>({
      makeCollage: row("makeCollage"),
      rename: row("rename"),
      stripMeta: row("stripMeta"),
      editPlace: row("editPlace"),
      open: row("open"),
    });
    expect(shape(menu)).toEqual(["open", "| editPlace", "stripMeta", "rename", "makeCollage"]);
  });

  it("is empty when a view offers nothing", () => {
    expect(photoMenu<Row>({})).toEqual([]);
  });
});
