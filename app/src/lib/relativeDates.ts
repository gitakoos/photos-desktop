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

// A date typed in words relative to today ("yesterday", "2 weeks ago"), read by the phone's rules.

import { foldText } from "../../../sidecar/proton/searchFold.ts";
import type { CalendarDay, DateQuery } from "./dateQuery";

export type RelativeDate =
  | "today"
  | "yesterday"
  | "thisWeek"
  | "lastWeek"
  | "thisMonth"
  | "lastMonth"
  | "thisYear"
  | "lastYear";

export type RelativeUnit = "day" | "week" | "month" | "year";

/** The locale key of each relative date's phrases, its variants separated by a bar. */
export const RELATIVE_KEYS: Record<RelativeDate, string> = {
  today: "search.relToday",
  yesterday: "search.relYesterday",
  thisWeek: "search.relThisWeek",
  lastWeek: "search.relLastWeek",
  thisMonth: "search.relThisMonth",
  lastMonth: "search.relLastMonth",
  thisYear: "search.relThisYear",
  lastYear: "search.relLastYear",
};

/** The locale key of each counted unit's phrasings, `#` standing for the number. */
export const COUNTED_KEYS: Record<RelativeUnit, string> = {
  day: "search.agoDays",
  week: "search.agoWeeks",
  month: "search.agoMonths",
  year: "search.agoYears",
};

export type CountedPattern = { unit: RelativeUnit; regex: RegExp };

export type DatePhrases = {
  relative: [RelativeDate, Set<string>][];
  counted: CountedPattern[];
};

const MAX_PHRASE_WORDS = 4;
const MAX_COUNTED_WORDS = 5;
const MAX_COUNT = 999;
const COUNT_MARK = "#";

/** A word or phrase as it is compared: folded, apostrophes dropped and hyphens read as spaces. */
export const phraseKey = (text: string): string =>
  foldText(text)
    .replace(/[’'`´]/g, "")
    .replace(/-/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.trim() !== "")
    .join(" ");

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The phrases of every relative date and counted unit, read through each of `texts` (a language's strings). */
export function datePhrases(texts: readonly ((key: string) => string)[]): DatePhrases {
  const variants = (key: string): Set<string> =>
    new Set(texts.flatMap((text) => text(key).split("|")).map(phraseKey).filter((p) => p !== ""));
  return {
    relative: (Object.keys(RELATIVE_KEYS) as RelativeDate[]).map((date) => [date, variants(RELATIVE_KEYS[date])]),
    counted: (Object.keys(COUNTED_KEYS) as RelativeUnit[]).flatMap((unit) =>
      [...variants(COUNTED_KEYS[unit])].map((phrase) => ({
        unit,
        regex: new RegExp(`^${phrase.split(COUNT_MARK).map(escapeRegex).join("(\\d{1,3})")}$`),
      })),
    ),
  };
}

const keysOf = (query: string): string[] => query.trim().split(/\s+/).filter(Boolean).map(phraseKey);

/** The relative date the end of `query` spells in full, with how many of its words spell it. */
export function relativeAtEnd(query: string, phrases: DatePhrases): { date: RelativeDate; words: number } | null {
  const keys = keysOf(query);
  for (let count = Math.min(MAX_PHRASE_WORDS, keys.length); count >= 1; count--) {
    const tail = keys.slice(-count).join(" ");
    const hit = phrases.relative.find(([, set]) => set.has(tail));
    if (hit) return { date: hit[0], words: count };
  }
  return null;
}

/** The counted date the end of `query` spells in full ("3 days ago"); a count of zero is none. */
export function countedAtEnd(
  query: string,
  phrases: DatePhrases,
): { unit: RelativeUnit; count: number; words: number } | null {
  const keys = keysOf(query);
  for (let words = Math.min(MAX_COUNTED_WORDS, keys.length); words >= 1; words--) {
    const tail = keys.slice(-words).join(" ");
    for (const pattern of phrases.counted) {
      const match = pattern.regex.exec(tail);
      if (!match) continue;
      const count = match[1] === undefined ? 1 : Number(match[1]);
      if (count >= 1 && count <= MAX_COUNT) return { unit: pattern.unit, count, words };
    }
  }
  return null;
}

const dayOf = (d: Date): CalendarDay => ({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });

/** The first and last day of the week `day` falls in, a week starting on `firstDay` (1 Monday to 7 Sunday). */
function weekOf(day: Date, firstDay: number): { from: CalendarDay; to: CalendarDay } {
  const back = ((day.getDay() || 7) - firstDay + 7) % 7;
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate() - back);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return { from: dayOf(start), to: dayOf(end) };
}

/** The date `count` `unit`s before `today`: that day, the week, month or year it falls in. */
export function resolveCounted(unit: RelativeUnit, count: number, today: Date, firstDay: number): Omit<DateQuery, "rest"> {
  const y = today.getFullYear();
  const m = today.getMonth();
  const d = today.getDate();
  switch (unit) {
    case "day": {
      const at = dayOf(new Date(y, m, d - count));
      return { year: at.year, month: at.month, day: at.day };
    }
    case "week":
      return { year: null, month: null, ...weekOf(new Date(y, m, d - 7 * count), firstDay) };
    case "month": {
      const at = new Date(y, m - count, 1);
      return { year: at.getFullYear(), month: at.getMonth() + 1 };
    }
    case "year":
      return { year: y - count, month: null };
  }
}

/** The date a relative phrase means on `today`: a day, a week, a month or a whole year. */
export function resolveRelative(date: RelativeDate, today: Date, firstDay: number): Omit<DateQuery, "rest"> {
  switch (date) {
    case "today":
      return resolveCounted("day", 0, today, firstDay);
    case "yesterday":
      return resolveCounted("day", 1, today, firstDay);
    case "thisWeek":
      return resolveCounted("week", 0, today, firstDay);
    case "lastWeek":
      return resolveCounted("week", 1, today, firstDay);
    case "thisMonth":
      return resolveCounted("month", 0, today, firstDay);
    case "lastMonth":
      return resolveCounted("month", 1, today, firstDay);
    case "thisYear":
      return resolveCounted("year", 0, today, firstDay);
    case "lastYear":
      return resolveCounted("year", 1, today, firstDay);
  }
}

/** The relative or counted date `query` ends with, the one of more words winning, `rest` the words before it. */
export function relativeDateAtEnd(query: string, phrases: DatePhrases, today: Date, firstDay: number): DateQuery | null {
  const relative = relativeAtEnd(query, phrases);
  const counted = countedAtEnd(query, phrases);
  const useCounted = counted !== null && (relative === null || counted.words > relative.words);
  const words = useCounted ? counted.words : relative?.words;
  if (words === undefined) return null;
  const date = useCounted ? resolveCounted(counted.unit, counted.count, today, firstDay) : resolveRelative(relative!.date, today, firstDay);
  const all = query.trim().split(/\s+/).filter(Boolean);
  return { ...date, rest: all.slice(0, all.length - words).join(" ") };
}
