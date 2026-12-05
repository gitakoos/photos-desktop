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

import { monthCells, stepMonth } from "./calendarDays";

export type CalendarMonth = { year: number; month: number };

/** How the Calendar is laid out: a month at a time, or every month in one scroll. */
export type CalendarLayout = "month" | "scroll";

export function readCalendarLayout(v: unknown): CalendarLayout {
  return v === "scroll" ? "scroll" : "month";
}

/**
 * The months of the scrolling Calendar, newest first: this month at the top, nothing after it,
 * down to January of the oldest year that holds photos, as the phone lists them.
 */
export function scrollMonths(now: CalendarMonth, oldestYear: number | null): CalendarMonth[] {
  const floor = Math.min(oldestYear ?? now.year, now.year) * 12;
  const out: CalendarMonth[] = [];
  for (let n = now.year * 12 + now.month; n >= floor; n--) out.push(stepMonth(0, 0, n));
  return out;
}

/** Where a month sits in the scrolling list, clamped to its first and last month. */
export function indexOfMonth(months: CalendarMonth[], m: CalendarMonth): number {
  if (months.length === 0) return 0;
  const top = months[0].year * 12 + months[0].month;
  return Math.min(months.length - 1, Math.max(0, top - (m.year * 12 + m.month)));
}

/** The week rows a month's grid takes. `firstDay` is 1 for Monday to 7 for Sunday. */
export function weekRows(year: number, month: number, firstDay: number): number {
  return Math.ceil(monthCells(year, month, firstDay).length / 7);
}

/** One month block, measured: its heading and weekday row, one week row with the gap after it, and the gap between rows. */
export type MonthMetrics = { head: number; pitch: number; gap: number };

export function monthHeight(rows: number, m: MonthMetrics): number {
  return m.head + rows * m.pitch - m.gap;
}

/** The top of every month and, last, the height of the whole list. */
export function monthOffsets(rows: number[], m: MonthMetrics): number[] {
  const out = [0];
  for (const r of rows) out.push(out[out.length - 1] + monthHeight(r, m));
  return out;
}

/** The month a scroll position falls in, from the offsets `monthOffsets` gives. */
export function monthIndexAt(offsets: number[], y: number): number {
  const last = offsets.length - 2;
  if (last < 0) return 0;
  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The months to draw for a view from `top` to `bottom`, with `overscan` more on each side. */
export function monthsInView(offsets: number[], top: number, bottom: number, overscan: number): [number, number] {
  const last = Math.max(0, offsets.length - 2);
  const from = Math.max(0, monthIndexAt(offsets, top) - overscan);
  const to = Math.min(last, monthIndexAt(offsets, bottom) + overscan);
  return [from, to];
}

/** Whether a month step stays between January of the oldest year with photos and the current month. */
export function canStepMonth(shown: CalendarMonth, by: number, now: CalendarMonth, oldestYear: number | null): boolean {
  const at = shown.year * 12 + shown.month;
  if (by > 0) return at < now.year * 12 + now.month;
  if (by < 0) return at > (oldestYear ?? now.year) * 12;
  return true;
}
