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
import { myFilesPlace, rowShown, uploadRows, uploadTotals } from "./uploadRows";
import type { MyFilesUploadStatus } from "./myFiles";
import type { SyncedFolder } from "./computers";

const syncedFolder = (over: Partial<SyncedFolder> & { id: string; name: string }): SyncedFolder => ({
  localPath: "C:/x",
  driveFolderUid: "u",
  state: "syncing",
  progress: { filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesDone: 0, same: 0, differs: 0, failed: 0 },
  differs: [],
  conflicts: [],
  ...over,
});

const myFilesStatus = (over: Partial<MyFilesUploadStatus> = {}): MyFilesUploadStatus => ({
  running: false,
  total: 3,
  done: 1,
  failed: 2,
  bytesTotal: 0,
  bytesDone: 0,
  cancelled: false,
  items: [],
  itemsTotal: 0,
  ...over,
});

describe("uploadRows", () => {
  it("shows the file a synced folder is sending, under its folder", () => {
    const rows = uploadRows(
      [],
      [],
      [
        syncedFolder({ id: "a", name: "Docs", current: { rel: "Work/2026/plan.pdf", size: 200, done: 50, up: true } }),
        syncedFolder({ id: "b", name: "Music", current: { rel: "song.mp3", size: 90, done: 10, up: false } }),
        syncedFolder({ id: "c", name: "Notes" }),
      ],
    );

    expect(rows).toEqual([
      {
        name: "plan.pdf",
        status: "uploading",
        size: 200,
        sent: 50,
        key: "sa",
        source: "myfiles",
        destination: { kind: "computer", folder: "Docs", path: "Work/2026" },
      },
    ]);
  });

  it("names a photo's album, or Photos without one", () => {
    const rows = uploadRows(
      [
        { name: "a.jpg", album: "Trip", status: "done" },
        { name: "b.jpg", album: null, status: "pending" },
      ],
      [],
    );

    expect(rows.map((r) => r.destination)).toEqual([{ kind: "album", name: "Trip" }, { kind: "photos" }]);
  });

  it("puts a My files upload under its folder", () => {
    const rows = uploadRows([], [{ name: "c.pdf", folderUid: "f1", folderPath: "Work/2026", status: "failed", size: 10, sent: 10 }]);

    expect(rows).toEqual([
      { name: "c.pdf", status: "failed", key: "m0", source: "myfiles", destination: { kind: "myfiles", folderUid: "f1", path: "Work/2026" } },
    ]);
  });

  it("keeps the progress of a My files file still going up", () => {
    const [row] = uploadRows([], [{ name: "d.mov", folderUid: "f1", folderPath: "", status: "uploading", size: 100, sent: 40 }]);

    expect(row).toMatchObject({ size: 100, sent: 40 });
  });

  it("lists the photos first, then My files, each with its own key", () => {
    const rows = uploadRows(
      [{ name: "a.jpg", album: null, status: "done" }],
      [{ name: "c.pdf", folderUid: "f1", folderPath: "", status: "done", size: 1, sent: 1 }],
    );

    expect(rows.map((r) => [r.key, r.source])).toEqual([
      ["p0", "photos"],
      ["m0", "myfiles"],
    ]);
  });

  it("is empty with nothing in either queue", () => {
    expect(uploadRows([], [])).toEqual([]);
  });
});

describe("rowShown", () => {
  const [photo, file] = uploadRows(
    [{ name: "a.jpg", album: null, status: "done" }],
    [{ name: "c.pdf", folderUid: "f1", folderPath: "", status: "done", size: 1, sent: 1 }],
  );

  it("shows every row for All", () => {
    expect([rowShown(photo, "all"), rowShown(file, "all")]).toEqual([true, true]);
  });

  it("shows only the photos for Photos", () => {
    expect([rowShown(photo, "photos"), rowShown(file, "photos")]).toEqual([true, false]);
  });

  it("shows only My files for My files", () => {
    expect([rowShown(photo, "myfiles"), rowShown(file, "myfiles")]).toEqual([false, true]);
  });
});

describe("uploadTotals", () => {
  const photos = { total: 5, done: 3, skipped: 1, failed: 1 };

  it("adds both queues for All", () => {
    expect(uploadTotals(photos, myFilesStatus(), "all")).toEqual({ total: 8, done: 4, skipped: 1, failed: 3 });
  });

  it("counts only the photos for Photos", () => {
    expect(uploadTotals(photos, myFilesStatus(), "photos")).toEqual(photos);
  });

  it("counts only My files for My files", () => {
    expect(uploadTotals(photos, myFilesStatus(), "myfiles")).toEqual({ total: 3, done: 1, skipped: 0, failed: 2 });
  });

  it("counts nothing for My files when it has no upload", () => {
    expect(uploadTotals(photos, null, "myfiles")).toEqual({ total: 0, done: 0, skipped: 0, failed: 0 });
  });
});

describe("myFilesPlace", () => {
  it("names the top of My files alone", () => {
    expect(myFilesPlace("My files", "")).toBe("My files");
  });

  it("names a folder by its path under My files", () => {
    expect(myFilesPlace("My files", "Work/2026")).toBe("My files / Work / 2026");
  });
});
