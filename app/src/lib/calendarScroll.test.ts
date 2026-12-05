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
import {
  canStepMonth,
  indexOfMonth,
  monthHeight,
  monthIndexAt,
  monthOffsets,
  monthsInView,
  readCalendarLayout,
  scrollMonths,
  weekRows,
} from "./calendarScroll";

describe("scrollMonths", () => {
  it("starts at this month, newest first, and reaches January of the oldest year", () => {
    const months = scrollMonths({ year: 2026, month: 2 }, 2025);
    expect(months[0]).toEqual({ year: 2026, month: 2 });
    expect(months[1]).toEqual({ year: 2026, month: 1 });
    expect(months[3]).toEqual({ year: 2025, month: 11 });
    expect(months[months.length - 1]).toEqual({ year: 2025, month: 0 });
    expect(months).toHaveLength(15);
  });
  it("lists nothing after this month, even with photos dated later", () => {
    expect(scrollMonths({ year: 2026, month: 11 }, 2030)).toHaveLength(12);
    expect(scrollMonths({ year: 2026, month: 11 }, 2030)[0]).toEqual({ year: 2026, month: 11 });
  });
  it("still shows this year with no photos at all", () => {
    expect(scrollMonths({ year: 2026, month: 0 }, null)).toEqual([{ year: 2026, month: 0 }]);
  });
});

describe("indexOfMonth", () => {
  const months = scrollMonths({ year: 2026, month: 5 }, 2024);
  it("finds a month in the list", () => {
    expect(indexOfMonth(months, { year: 2026, month: 5 })).toBe(0);
    expect(indexOfMonth(months, { year: 2025, month: 11 })).toBe(6);
  });
  it("clamps a month after this one to the top and one before the list to its end", () => {
    expect(indexOfMonth(months, { year: 2027, month: 1 })).toBe(0);
    expect(indexOfMonth(months, { year: 2019, month: 3 })).toBe(29);
  });
});

describe("weekRows", () => {
  it("counts the week rows a month spans", () => {
    // February 2021 starts on a Monday and has 28 days.
    expect(weekRows(2021, 1, 1)).toBe(4);
    expect(weekRows(2026, 5, 1)).toBe(5);
    // August 2026 starts on a Saturday.
    expect(weekRows(2026, 7, 1)).toBe(6);
  });
});

describe("scroll position to month", () => {
  const metrics = { head: 100, pitch: 50, gap: 10 };
  const offsets = monthOffsets([5, 4, 6], metrics);
  it("stacks the months by their week rows", () => {
    expect(monthHeight(5, metrics)).toBe(340);
    expect(offsets).toEqual([0, 340, 630, 1020]);
  });
  it("maps a scroll position to the month it falls in", () => {
    expect(monthIndexAt(offsets, 0)).toBe(0);
    expect(monthIndexAt(offsets, 339)).toBe(0);
    expect(monthIndexAt(offsets, 340)).toBe(1);
    expect(monthIndexAt(offsets, 700)).toBe(2);
  });
  it("keeps to the list past either end", () => {
    expect(monthIndexAt(offsets, -50)).toBe(0);
    expect(monthIndexAt(offsets, 5000)).toBe(2);
    expect(monthIndexAt([0], 10)).toBe(0);
  });
  it("draws only the months near the view, older ones as the view moves down", () => {
    const long = monthOffsets([5, 5, 5, 5, 5, 5, 5, 5, 5, 5], metrics);
    expect(monthsInView(long, 0, 500, 1)).toEqual([0, 2]);
    expect(monthsInView(long, 1400, 1900, 1)).toEqual([3, 6]);
    expect(monthsInView(long, 3000, 3600, 1)).toEqual([7, 9]);
  });
});

describe("readCalendarLayout", () => {
  it("keeps the stored layout", () => {
    expect(readCalendarLayout("scroll")).toBe("scroll");
    expect(readCalendarLayout("month")).toBe("month");
  });
  it("falls back to a month at a time for anything else", () => {
    expect(readCalendarLayout(undefined)).toBe("month");
    expect(readCalendarLayout("grid")).toBe("month");
    expect(readCalendarLayout(1)).toBe("month");
  });
});

describe("canStepMonth", () => {
  const now = { year: 2026, month: 11 };
  it("stops the next step at the current month", () => {
    expect(canStepMonth({ year: 2026, month: 11 }, 1, now, 2005)).toBe(false);
    expect(canStepMonth({ year: 2026, month: 10 }, 1, now, 2005)).toBe(true);
  });
  it("stops the previous step at January of the oldest year", () => {
    expect(canStepMonth({ year: 2005, month: 0 }, -1, now, 2005)).toBe(false);
    expect(canStepMonth({ year: 2005, month: 1 }, -1, now, 2005)).toBe(true);
  });
  it("keeps to the current year when there are no photos", () => {
    expect(canStepMonth({ year: 2026, month: 0 }, -1, now, null)).toBe(false);
    expect(canStepMonth({ year: 2026, month: 5 }, -1, now, null)).toBe(true);
  });
});
