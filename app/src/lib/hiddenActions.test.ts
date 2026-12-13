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
import { offeredFor, offeredWhenHidden, photoRowsFor } from "./hiddenActions";

describe("what a hidden photo is offered", () => {
  it("keeps the actions that leave the photo where it is", () => {
    const kept = {
      open: 1, favorite: 1, editDate: 1, editPlace: 1, editText: 1, stripMeta: 1,
      rename: 1, offline: 1, download: 1, reveal: 1, unhide: 1, trash: 1,
    };

    expect(photoRowsFor(true, kept)).toEqual(kept);
  });

  it("leaves out adding it to an album", () => {
    expect(offeredWhenHidden("album")).toBe(false);
  });

  it("keeps taking it out of its hidden album, as the phone does", () => {
    expect(offeredWhenHidden("removeFromAlbum")).toBe(true);
  });

  it("keeps setting it as its hidden album's cover", () => {
    expect(offeredWhenHidden("cover")).toBe(true);
  });

  it("leaves out sharing it", () => {
    expect(offeredWhenHidden("share")).toBe(false);
  });

  it("leaves out Download as ZIP and keeps Download", () => {
    expect([offeredWhenHidden("downloadZip"), offeredWhenHidden("download")]).toEqual([false, true]);
  });

  it("leaves out the editor, whose copy would land on the timeline", () => {
    expect(offeredWhenHidden("edit")).toBe(false);
  });

  it("leaves out making a GIF or a collage from it", () => {
    expect([offeredWhenHidden("makeGif"), offeredWhenHidden("makeCollage")]).toEqual([false, false]);
  });

  it("leaves out compress on Drive, which skips hidden photos", () => {
    expect(offeredWhenHidden("compress")).toBe(false);
  });

  it("leaves out labels and faces", () => {
    expect([offeredWhenHidden("labels"), offeredWhenHidden("faces")]).toEqual([false, false]);
  });
});

describe("offeredFor", () => {
  it("offers everything for a photo that is not hidden", () => {
    expect(offeredFor(false, "share")).toBe(true);
  });

  it("follows the hidden rule for a hidden photo", () => {
    expect([offeredFor(true, "share"), offeredFor(true, "download")]).toEqual([false, true]);
  });
});

describe("photoRowsFor", () => {
  it("drops the rows a hidden photo is not offered and keeps the rest as given", () => {
    expect(photoRowsFor(true, { album: "A", share: "S", favorite: "F", trash: "T", unhide: "U" })).toEqual({
      favorite: "F",
      trash: "T",
      unhide: "U",
    });
  });

  it("keeps every row for a photo that is not hidden", () => {
    expect(photoRowsFor(false, { album: "A", share: "S", trash: "T" })).toEqual({ album: "A", share: "S", trash: "T" });
  });

  it("gives nothing back for no rows", () => {
    expect(photoRowsFor(true, {})).toEqual({});
  });
});
