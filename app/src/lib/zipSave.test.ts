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

import { fileNameOf, zipFileName, zipMessages, zipPasswordProblem } from "./zipSave";

describe("zipPasswordProblem", () => {
  it("takes a printable ASCII password typed the same twice", () => {
    expect(zipPasswordProblem("Summer 2024!", "Summer 2024!")).toBeNull();
  });

  it("asks for a password when none is typed", () => {
    expect(zipPasswordProblem("", "")).toBe("zip.empty");
  });

  it("refuses accented letters that 7-Zip cannot take", () => {
    expect(zipPasswordProblem("jelszó", "jelszó")).toBe("zip.ascii");
  });

  it("says when the repeat does not match", () => {
    expect(zipPasswordProblem("secret", "secreT")).toBe("zip.mismatch");
  });
});

describe("zipFileName", () => {
  it("names the file after the day with padded month and day", () => {
    expect(zipFileName(new Date(2026, 0, 5, 23, 59))).toBe("Photos 2026-01-05.zip");
  });
});

describe("fileNameOf", () => {
  it("takes the last part of a Windows path", () => {
    expect(fileNameOf("C:\\Users\\x\\Downloads\\Trip.zip")).toBe("Trip.zip");
  });

  it("takes the last part of a Linux path", () => {
    expect(fileNameOf("/home/x/Trip.zip")).toBe("Trip.zip");
  });
});

describe("zipMessages", () => {
  it("counts every photo saved with the file name", () => {
    expect(zipMessages({ outcome: "saved", done: 3, failed: 0, hidden: 0, file: "C:\\x\\Trip.zip" })).toEqual([
      { key: "zip.saved", n: 3, vars: { file: "Trip.zip" } },
    ]);
  });

  it("names the saved and the failed count when some failed", () => {
    expect(zipMessages({ outcome: "saved", done: 2, failed: 1, hidden: 0, file: "/x/Trip.zip" })).toEqual([
      { key: "zip.partial", vars: { ok: 2, failed: 1, file: "Trip.zip" } },
    ]);
  });

  it("says nothing was saved when every photo failed", () => {
    expect(zipMessages({ outcome: "saved", done: 0, failed: 2, hidden: 0, file: "/x/Trip.zip" })).toEqual([{ key: "zip.none" }]);
  });

  it("adds the hidden count left out under the saved count", () => {
    expect(zipMessages({ outcome: "saved", done: 2, failed: 0, hidden: 1, file: "/x/Trip.zip" })).toEqual([
      { key: "zip.saved", n: 2, vars: { file: "Trip.zip" } },
      { key: "zip.hiddenLeftOut", n: 1 },
    ]);
  });

  it("names only the hidden count when every photo asked for was hidden", () => {
    expect(zipMessages({ outcome: "saved", done: 0, failed: 0, hidden: 3, file: "/x/Trip.zip" })).toEqual([
      { key: "zip.hiddenLeftOut", n: 3 },
    ]);
  });

  it("reports a cancel, a failure and a busy save", () => {
    expect(zipMessages({ outcome: "cancelled", done: 1, failed: 0, hidden: 0, file: "/x/a.zip" })).toEqual([{ key: "zip.cancelled" }]);
    expect(zipMessages({ outcome: "error", done: 1, failed: 0, hidden: 0, file: "/x/a.zip" })).toEqual([{ key: "zip.failed" }]);
    expect(zipMessages({ outcome: "busy" })).toEqual([{ key: "zip.busy" }]);
  });

  it("says nothing when the save dialog was closed", () => {
    expect(zipMessages({ outcome: "dismissed" })).toEqual([]);
  });
});
