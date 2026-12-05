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
import { formatClock, joinPhotoVideoCounts, localeFor } from "./format";

describe("the count of a selection of photos and videos", () => {
  it("names both parts when the selection holds photos and videos", () => {
    expect(joinPhotoVideoCounts(9, 1, "9 photos", "1 video")).toBe("9 photos, 1 video");
  });

  it("names only the photos when there is no video", () => {
    expect(joinPhotoVideoCounts(3, 0, "3 photos", "0 videos")).toBe("3 photos");
  });

  it("names only the videos when there is no photo", () => {
    expect(joinPhotoVideoCounts(0, 2, "0 photos", "2 videos")).toBe("2 videos");
  });

  it("names the photos for an empty selection", () => {
    expect(joinPhotoVideoCounts(0, 0, "0 photos", "0 videos")).toBe("0 photos");
  });
});

describe("a playing time", () => {
  it("shows minutes and seconds under an hour", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(59.9)).toBe("0:59");
    expect(formatClock(61)).toBe("1:01");
    expect(formatClock(3599)).toBe("59:59");
  });

  it("adds the hours from an hour on", () => {
    expect(formatClock(3600)).toBe("1:00:00");
    expect(formatClock(3725)).toBe("1:02:05");
  });

  it("shows nothing played for a time not known", () => {
    expect(formatClock(Number.NaN)).toBe("0:00");
    expect(formatClock(Number.POSITIVE_INFINITY)).toBe("0:00");
    expect(formatClock(-3)).toBe("0:00");
  });
});

describe("the locale dates are written in", () => {
  it("is the app's language when the system speaks another", () => {
    expect(localeFor("hu", "en-US")).toBe("hu");
  });

  it("keeps the system's region when the system speaks the app's language", () => {
    expect(localeFor("en", "en-GB")).toBe("en-GB");
  });

  it("is the app's language under a C locale that fell back to English", () => {
    expect(localeFor("hu", "en")).toBe("hu");
  });

  it("formats a month in the app's language, not the system's", () => {
    expect(new Date(2026, 9, 1).toLocaleDateString(localeFor("de", "en-US"), { month: "long" })).toBe("Oktober");
  });
});
