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
import { readTrashPrefs, shownTrash, trashFiltersFor, trashKind, type TrashRow } from "./trashView";

const row = (name: string, over: Partial<TrashRow> = {}): TrashRow => ({ name, type: "file", mediaType: null, captureTime: 0, size: 0, ...over });

const photo = row("beach.jpg", { mediaType: "image/jpeg", captureTime: 300, size: 5000 });
const clip = row("clip.mp4", { mediaType: "video/mp4", captureTime: 100, size: 90000 });
const report = row("report.pdf", { mediaType: "application/pdf", captureTime: 200, size: 300 });
const zip = row("old.zip", { mediaType: "application/zip", captureTime: 400, size: 70000 });
const folder = row("Taxes", { type: "folder", captureTime: 500 });
const album = row("Holiday", { type: "album", captureTime: 50 });
const all = [photo, clip, report, zip, folder, album];

describe("the Trash view's kinds", () => {
  it("puts a photo, a video, a document and an archive each in its own group", () => {
    expect([photo, clip, report, zip].map(trashKind)).toEqual(["photos", "videos", "documents", "other"]);
  });

  it("groups folders and albums together", () => {
    expect([folder, album].map(trashKind)).toEqual(["folders", "folders"]);
  });

  it("knows a photo by its name when Drive gave no media type", () => {
    expect(trashKind(row("IMG_1.HEIC"))).toBe("photos");
  });

  it("offers only the filters that would show something", () => {
    expect(trashFiltersFor([photo, album])).toEqual(["all", "photos", "folders"]);
  });

  it("offers All alone for an empty trash", () => {
    expect(trashFiltersFor([])).toEqual(["all"]);
  });
});

describe("what the Trash view shows", () => {
  it("shows folders and albums first by name, then the newest first", () => {
    expect(shownTrash(all, "all", { by: "date", asc: false }).map((r) => r.name)).toEqual([
      "Taxes",
      "Holiday",
      "old.zip",
      "beach.jpg",
      "report.pdf",
      "clip.mp4",
    ]);
  });

  it("sorts the files by size, smallest first", () => {
    expect(shownTrash(all, "all", { by: "size", asc: true }).map((r) => r.name)).toEqual([
      "Holiday",
      "Taxes",
      "report.pdf",
      "beach.jpg",
      "old.zip",
      "clip.mp4",
    ]);
  });

  it("sorts by name with numbers in order", () => {
    const rows = [row("photo 10.jpg"), row("photo 2.jpg"), row("Photo 1.jpg")];

    expect(shownTrash(rows, "all", { by: "name", asc: true }).map((r) => r.name)).toEqual(["Photo 1.jpg", "photo 2.jpg", "photo 10.jpg"]);
  });

  it("settles a tie on the sort by the name", () => {
    const rows = [row("b.txt", { captureTime: 1 }), row("a.txt", { captureTime: 1 })];

    expect(shownTrash(rows, "all", { by: "date", asc: true }).map((r) => r.name)).toEqual(["a.txt", "b.txt"]);
  });

  it("sorts by type, the extension", () => {
    expect(shownTrash([zip, report, photo], "all", { by: "type", asc: true }).map((r) => r.name)).toEqual(["beach.jpg", "report.pdf", "old.zip"]);
  });

  it("shows only the chosen group under a filter", () => {
    expect(shownTrash(all, "documents", { by: "name", asc: true })).toEqual([report]);
  });

  it("shows nothing under a filter no item falls in", () => {
    expect(shownTrash([photo], "videos", { by: "name", asc: true })).toEqual([]);
  });
});

describe("the stored Trash view choices", () => {
  it("reads what was stored", () => {
    expect(readTrashPrefs({ sort: { by: "size", asc: true }, filter: "videos", layout: "list" })).toEqual({
      sort: { by: "size", asc: true },
      filter: "videos",
      layout: "list",
    });
  });

  it("falls back to the newest first in a grid for nothing stored", () => {
    expect(readTrashPrefs(undefined)).toEqual({ sort: { by: "date", asc: false }, filter: "all", layout: "grid" });
  });

  it("drops a part this build does not know", () => {
    expect(readTrashPrefs({ sort: { by: "colour", asc: "yes" }, filter: "music", layout: "cards" })).toEqual({
      sort: { by: "date", asc: false },
      filter: "all",
      layout: "grid",
    });
  });
});
