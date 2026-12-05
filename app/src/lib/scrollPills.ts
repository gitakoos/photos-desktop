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

import { locale } from "./format";

/** How long the month pill stays after the scroll stops, as the phone's timeline keeps its date. */
export const MONTH_PILL_LINGER_MS = 900;

/** How far below the top of the view the month being looked at is read. */
export const PILL_READ_LINE = 60;

/** Whether the month pill shows: from the last scroll until it has rested for `MONTH_PILL_LINGER_MS`. */
export function monthPillShown(lastScrollAt: number | null, now: number): boolean {
  return lastScrollAt !== null && now - lastScrollAt < MONTH_PILL_LINGER_MS;
}

/** Whether the way back to the top shows: once the list is half a view or more away from it. */
export function backToTopShown(scrollTop: number, viewHeight: number): boolean {
  return viewHeight > 0 && scrollTop >= viewHeight / 2;
}

/** A month of a year in the reader's language, in the order and form that language writes it. */
export function monthYearOf(year: number, month: number, lang: string = locale): string {
  return new Date(year, month, 1).toLocaleDateString(lang, { month: "long", year: "numeric" });
}

/** A photo's month and year, as the timeline's month headers write it. */
export function monthYearLabel(ts: number): string {
  const at = new Date(ts);
  return monthYearOf(at.getFullYear(), at.getMonth());
}

/**
 * The photo at height `y` of a list of sections laid out in rows: which section, and the index
 * of the first photo of the row there. A section's header reads as its first row; past the end
 * reads as the last photo.
 */
export function itemAtLine(
  tops: number[],
  counts: number[],
  headerHeight: number,
  columns: number,
  pitch: number,
  y: number,
): { section: number; index: number } | null {
  if (tops.length === 0) return null;
  let lo = 0;
  let hi = tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  const row = pitch > 0 ? Math.max(0, Math.floor((y - tops[lo] - headerHeight) / pitch)) : 0;
  return { section: lo, index: Math.min(row * Math.max(1, columns), Math.max(0, counts[lo] - 1)) };
}

/**
 * A date-ordered list cut into its months, in the list's own order, each keyed by its month and
 * year as `monthYearLabel` writes it.
 */
export function monthSections<T>(items: T[], timeOf: (item: T) => number): { key: string; items: T[] }[] {
  const out: { key: string; items: T[] }[] = [];
  for (const item of items) {
    const key = monthYearLabel(timeOf(item));
    const last = out[out.length - 1];
    if (last && last.key === key) last.items.push(item);
    else out.push({ key, items: [item] });
  }
  return out;
}
