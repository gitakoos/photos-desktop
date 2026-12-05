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
import { albumsToAsk, memberAlbums } from "./photoAlbums";

const albums = [
  { uid: "v~3", name: "zebra" },
  { uid: "v~1", name: "Budapest" },
  { uid: "v~2", name: "alps" },
  { uid: "v~4", name: "Other" },
];

describe("the albums a photo is in", () => {
  it("lists the photo's albums ordered by name, whatever the case", () => {
    expect(memberAlbums(albums, ["v~3", "v~1", "v~2"]).map((a) => a.name)).toEqual(["alps", "Budapest", "zebra"]);
  });

  it("leaves out an album the list does not hold", () => {
    expect(memberAlbums(albums, ["v~1", "v~hidden"]).map((a) => a.uid)).toEqual(["v~1"]);
  });

  it("is empty for a photo in no album", () => {
    expect(memberAlbums(albums, [])).toEqual([]);
  });

  it("lists an album once when the list holds it twice", () => {
    expect(memberAlbums([...albums, { uid: "v~1", name: "Budapest" }], ["v~1"]).map((a) => a.uid)).toEqual(["v~1"]);
  });
});

describe("when the album list is asked for", () => {
  it("asks for every album before the list has been read", () => {
    expect(albumsToAsk(null, ["v~1", "v~2"], new Set())).toEqual(["v~1", "v~2"]);
  });

  it("asks only for an album the list does not hold", () => {
    expect(albumsToAsk(albums, ["v~1", "v~new"], new Set())).toEqual(["v~new"]);
  });

  it("does not ask again for an album already asked for", () => {
    expect(albumsToAsk(albums, ["v~1", "v~hidden"], new Set(["v~hidden"]))).toEqual([]);
  });

  it("asks for nothing for a photo in no album", () => {
    expect(albumsToAsk(null, [], new Set())).toEqual([]);
  });
});
