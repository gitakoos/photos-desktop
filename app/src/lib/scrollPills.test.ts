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
import { backToTopShown, itemAtLine, monthPillShown, monthSections, monthYearOf } from "./scrollPills";

describe("monthPillShown", () => {
  it("hides before any scroll", () => {
    expect(monthPillShown(null, 5000)).toBe(false);
  });
  it("shows while the scroll goes on and for a beat after it stops", () => {
    expect(monthPillShown(1000, 1000)).toBe(true);
    expect(monthPillShown(1000, 1899)).toBe(true);
  });
  it("hides once the scroll has rested", () => {
    expect(monthPillShown(1000, 1900)).toBe(false);
  });
});

describe("backToTopShown", () => {
  it("hides at the top and close under it", () => {
    expect(backToTopShown(0, 800)).toBe(false);
    expect(backToTopShown(399, 800)).toBe(false);
  });
  it("shows from half a view down", () => {
    expect(backToTopShown(400, 800)).toBe(true);
    expect(backToTopShown(90000, 800)).toBe(true);
  });
  it("hides while the view has no height yet", () => {
    expect(backToTopShown(400, 0)).toBe(false);
  });
});

describe("itemAtLine", () => {
  // Two sections: 10 photos in 4 columns (3 rows) under a 50 px header, rows 100 px apart,
  // then 5 photos starting at 50 + 3 * 100 - 6 = 344.
  const tops = [0, 344];
  const counts = [10, 5];

  it("finds nothing in an empty list", () => {
    expect(itemAtLine([], [], 50, 4, 100, 10)).toBeNull();
  });
  it("reads a section's header as its first row", () => {
    expect(itemAtLine(tops, counts, 50, 4, 100, 20)).toEqual({ section: 0, index: 0 });
  });
  it("gives the first photo of the row at the line", () => {
    expect(itemAtLine(tops, counts, 50, 4, 100, 150)).toEqual({ section: 0, index: 4 });
    expect(itemAtLine(tops, counts, 50, 4, 100, 249)).toEqual({ section: 0, index: 4 });
    expect(itemAtLine(tops, counts, 50, 4, 100, 250)).toEqual({ section: 0, index: 8 });
  });
  it("moves to the next section exactly at its top", () => {
    expect(itemAtLine(tops, counts, 50, 4, 100, 343)).toEqual({ section: 0, index: 8 });
    expect(itemAtLine(tops, counts, 50, 4, 100, 344)).toEqual({ section: 1, index: 0 });
  });
  it("reads past the end as the last photo", () => {
    expect(itemAtLine(tops, counts, 50, 4, 100, 99999)).toEqual({ section: 1, index: 4 });
  });
  it("reads above the list as the first section", () => {
    expect(itemAtLine(tops, counts, 50, 4, 100, -40)).toEqual({ section: 0, index: 0 });
  });
  it("gives index 0 for a section with no photos", () => {
    expect(itemAtLine([0, 50], [0, 3], 50, 4, 100, 10)).toEqual({ section: 0, index: 0 });
  });
});

describe("monthSections", () => {
  const at = (year: number, month: number, day: number) => ({ id: `${year}-${month}-${day}`, ts: new Date(year, month, day, 12).getTime() });
  const may20 = at(2026, 4, 20);
  const may3 = at(2026, 4, 3);
  const apr28 = at(2026, 3, 28);
  const may2025 = at(2025, 4, 9);

  it("gives nothing for an empty list", () => {
    expect(monthSections([], (p: { ts: number }) => p.ts)).toEqual([]);
  });
  it("keeps one month's photos together, in the list's order", () => {
    const sections = monthSections([may20, may3, apr28], (p) => p.ts);
    expect(sections.map((s) => s.items.map((p) => p.id))).toEqual([["2026-4-20", "2026-4-3"], ["2026-3-28"]]);
  });
  it("keeps the same month of another year apart", () => {
    const sections = monthSections([may3, may2025], (p) => p.ts);
    expect(sections).toHaveLength(2);
    expect(sections[0].key).not.toBe(sections[1].key);
  });
  it("names a month the same for every photo in it", () => {
    const [may] = monthSections([may20, may3], (p) => p.ts);
    expect(may.items).toHaveLength(2);
    expect(may.key).toMatch(/2026/);
  });
  it("follows an oldest-first order as well", () => {
    const sections = monthSections([apr28, may3, may20], (p) => p.ts);
    expect(sections.map((s) => s.items.map((p) => p.id))).toEqual([["2026-3-28"], ["2026-4-3", "2026-4-20"]]);
  });
});

describe("monthYearOf", () => {
  it("writes the year first in Hungarian", () => {
    expect(monthYearOf(2026, 9, "hu")).toBe("2026. október");
  });

  it("writes the month first in English and German", () => {
    expect(monthYearOf(2026, 9, "en")).toBe("October 2026");
    expect(monthYearOf(2026, 9, "de")).toBe("Oktober 2026");
  });

  it("names January and December of the year asked for", () => {
    expect(monthYearOf(2025, 0, "en")).toBe("January 2025");
    expect(monthYearOf(2025, 11, "en")).toBe("December 2025");
  });
});
