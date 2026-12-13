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
import { applyDate, dateLabel, inDate } from "./dateQuery";
import { en } from "./locales/en";
import { hu } from "./locales/hu";
import { de } from "./locales/de";
import { cs } from "./locales/cs";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { it as itLocale } from "./locales/it";
import { nl } from "./locales/nl";
import { pl } from "./locales/pl";
import { sk } from "./locales/sk";
import { sl } from "./locales/sl";
import { datePhrases, phraseKey, relativeDateAtEnd } from "./relativeDates";
import { dateAtEnd } from "./searchQuery";

const MONDAY = 1;
const SUNDAY = 7;
// Saturday 12 December 2026.
const TODAY = new Date(2026, 11, 12, 15, 30);

const tableOf = (dict: Record<string, string>) => datePhrases([(key) => dict[key] ?? "", (key) => en[key] ?? ""]);
const read = (query: string, dict: Record<string, string> = en, today = TODAY, firstDay = MONDAY) =>
  relativeDateAtEnd(query, tableOf(dict), today, firstDay);

describe("a date typed in words relative to today", () => {
  it("reads today and yesterday as that day", () => {
    expect(read("today")).toEqual({ year: 2026, month: 12, day: 12, rest: "" });
    expect(read("yesterday")).toEqual({ year: 2026, month: 12, day: 11, rest: "" });
  });

  it("reads this week and last week as the days from the week's first day", () => {
    expect(read("this week")).toEqual({
      year: null,
      month: null,
      from: { year: 2026, month: 12, day: 7 },
      to: { year: 2026, month: 12, day: 13 },
      rest: "",
    });
    expect(read("last week")).toEqual({
      year: null,
      month: null,
      from: { year: 2026, month: 11, day: 30 },
      to: { year: 2026, month: 12, day: 6 },
      rest: "",
    });
  });

  it("starts the week on Sunday where the locale does", () => {
    expect(read("this week", en, TODAY, SUNDAY)).toMatchObject({
      from: { year: 2026, month: 12, day: 6 },
      to: { year: 2026, month: 12, day: 12 },
    });
  });

  it("reads this and last month, this and last year", () => {
    expect(read("this month")).toEqual({ year: 2026, month: 12, rest: "" });
    expect(read("last month")).toEqual({ year: 2026, month: 11, rest: "" });
    expect(read("this year")).toEqual({ year: 2026, month: null, rest: "" });
    expect(read("last year")).toEqual({ year: 2025, month: null, rest: "" });
  });

  it("reads every variant of a phrase", () => {
    expect(read("previous month")).toEqual({ year: 2026, month: 11, rest: "" });
    expect(read("past year")).toEqual({ year: 2025, month: null, rest: "" });
    expect(read("previous week")).toMatchObject({ from: { year: 2026, month: 11, day: 30 } });
  });

  it("reads counted days, weeks, months and years ago", () => {
    expect(read("3 days ago")).toEqual({ year: 2026, month: 12, day: 9, rest: "" });
    expect(read("a day ago")).toEqual({ year: 2026, month: 12, day: 11, rest: "" });
    expect(read("2 weeks ago")).toMatchObject({ from: { year: 2026, month: 11, day: 23 }, to: { year: 2026, month: 11, day: 29 } });
    expect(read("1 month ago")).toEqual({ year: 2026, month: 11, rest: "" });
    expect(read("14 months ago")).toEqual({ year: 2025, month: 10, rest: "" });
    expect(read("2 years ago")).toEqual({ year: 2024, month: null, rest: "" });
  });

  it("is no date for a count of zero or of four digits", () => {
    expect(read("0 days ago")).toBeNull();
    expect(read("1000 days ago")).toBeNull();
  });

  it("keeps the words before the phrase for the text search", () => {
    expect(read("beach last week")).toMatchObject({ rest: "beach" });
    expect(read("dog 3 days ago")).toMatchObject({ year: 2026, month: 12, day: 9, rest: "dog" });
  });

  it("is only text for half a phrase or a phrase not at the end", () => {
    expect(read("last")).toBeNull();
    expect(read("month")).toBeNull();
    expect(read("yesterday beach")).toBeNull();
    expect(read("days ago")).toBeNull();
  });

  it("matches regardless of case and accents", () => {
    expect(read("Yesterday")).toMatchObject({ day: 11 });
    expect(read("TEGNAP", hu)).toMatchObject({ day: 11 });
    expect(read("mult honap", hu)).toEqual({ year: 2026, month: 11, rest: "" });
    expect(read("MÚLT HÓNAP", hu)).toEqual({ year: 2026, month: 11, rest: "" });
    expect(read("l’annee derniere", fr)).toEqual({ year: 2025, month: null, rest: "" });
    expect(read("ce mois-ci", fr)).toEqual({ year: 2026, month: 12, rest: "" });
    expect(phraseKey("Aujourd'hui")).toBe("aujourdhui");
  });

  it("reads English in every language, and a language's phrase only in that language", () => {
    expect(read("yesterday", hu)).toMatchObject({ day: 11 });
    expect(read("tegnap", en)).toBeNull();
  });

  it("reads a sample phrase of each language", () => {
    expect(read("tegnap", hu)).toMatchObject({ day: 11 });
    expect(read("tavaly", hu)).toEqual({ year: 2025, month: null, rest: "" });
    expect(read("3 napja", hu)).toMatchObject({ day: 9 });
    expect(read("2 héttel ezelőtt", hu)).toMatchObject({ from: { year: 2026, month: 11, day: 23 } });
    expect(read("gestern", de)).toMatchObject({ day: 11 });
    expect(read("vor 2 Monaten", de)).toEqual({ year: 2026, month: 10, rest: "" });
    expect(read("včera", cs)).toMatchObject({ day: 11 });
    expect(read("loni", cs)).toEqual({ year: 2025, month: null, rest: "" });
    expect(read("el mes pasado", es)).toEqual({ year: 2026, month: 11, rest: "" });
    expect(read("hace 3 días", es)).toMatchObject({ day: 9 });
    expect(read("il y a 2 ans", fr)).toEqual({ year: 2024, month: null, rest: "" });
    expect(read("ieri", itLocale)).toMatchObject({ day: 11 });
    expect(read("3 giorni fa", itLocale)).toMatchObject({ day: 9 });
    expect(read("vorige maand", nl)).toEqual({ year: 2026, month: 11, rest: "" });
    expect(read("dziś", pl)).toMatchObject({ day: 12 });
    expect(read("w zeszłym roku", pl)).toEqual({ year: 2025, month: null, rest: "" });
    expect(read("minulý týždeň", sk)).toMatchObject({ from: { year: 2026, month: 11, day: 30 } });
    expect(read("pred 2 tednoma", sl)).toMatchObject({ from: { year: 2026, month: 11, day: 23 } });
  });

  it("takes the longer of a relative and a counted phrase", () => {
    expect(read("rok temu", pl)).toEqual({ year: 2025, month: null, rest: "" });
    expect(read("2 rok temu", pl)).toEqual({ year: 2024, month: null, rest: "" });
  });
});

describe("relative dates at the year's and month's edges", () => {
  it("goes back to December of last year from January", () => {
    expect(read("last month", en, new Date(2027, 0, 1))).toEqual({ year: 2026, month: 12, rest: "" });
  });

  it("goes back to December 31 from January 1", () => {
    expect(read("yesterday", en, new Date(2027, 0, 1))).toEqual({ year: 2026, month: 12, day: 31, rest: "" });
  });

  it("goes back to the month's last day from the 1st", () => {
    expect(read("yesterday", en, new Date(2026, 2, 1))).toEqual({ year: 2026, month: 2, day: 28, rest: "" });
  });

  it("keeps a week across the year's end whole", () => {
    expect(read("this week", en, new Date(2027, 0, 2))).toMatchObject({
      from: { year: 2026, month: 12, day: 28 },
      to: { year: 2027, month: 1, day: 3 },
    });
  });

  it("keeps a month back from the 31st on the month before", () => {
    expect(read("last month", en, new Date(2026, 2, 31))).toEqual({ year: 2026, month: 2, rest: "" });
  });
});

describe("a relative date in the search and its pill", () => {
  const relative = { phrases: tableOf(en), today: TODAY, firstDay: MONDAY };

  it("is read before a month or year and not inside quotes", () => {
    expect(dateAtEnd("cat yesterday", "en", relative)).toEqual({ year: 2026, month: 12, day: 11, rest: "cat" });
    expect(dateAtEnd('"yesterday"', "en", relative)).toBeNull();
    expect(dateAtEnd("june", "en", relative)).toEqual({ year: null, month: 6, rest: "" });
  });

  it("matches only the photos of its day or its run of days", () => {
    const day = { year: 2026, month: 12, day: 11, rest: "" };
    expect(inDate(new Date(2026, 11, 11, 0, 0).getTime(), day)).toBe(true);
    expect(inDate(new Date(2026, 11, 11, 23, 59).getTime(), day)).toBe(true);
    expect(inDate(new Date(2026, 11, 12, 0, 0).getTime(), day)).toBe(false);
    const week = { year: null, month: null, from: { year: 2026, month: 12, day: 28 }, to: { year: 2027, month: 1, day: 3 }, rest: "" };
    expect(inDate(new Date(2026, 11, 27, 23, 59).getTime(), week)).toBe(false);
    expect(inDate(new Date(2026, 11, 28, 0, 0).getTime(), week)).toBe(true);
    expect(inDate(new Date(2027, 0, 3, 23, 59).getTime(), week)).toBe(true);
    expect(inDate(new Date(2027, 0, 4, 0, 0).getTime(), week)).toBe(false);
  });

  it("fills in a pinned date's year when only a month is typed, and replaces it with a run of days", () => {
    const pinned = { year: 2024, month: null, rest: "" };
    expect(applyDate({ year: null, month: 6, rest: "" }, pinned)).toEqual({ year: 2024, month: 6, rest: "" });
    const week = { year: null, month: null, from: { year: 2026, month: 12, day: 7 }, to: { year: 2026, month: 12, day: 13 }, rest: "" };
    expect(applyDate(week, pinned)).toEqual(week);
    expect(applyDate({ year: 2026, month: 12, day: 11, rest: "" }, week)).toEqual({ year: 2026, month: 12, day: 11, rest: "" });
  });

  it("reads as a day or as the run's two ends", () => {
    expect(dateLabel({ year: 2026, month: 12, day: 11, rest: "" }, "en")).toBe("December 11, 2026");
    expect(dateLabel({ year: 2026, month: 12, day: 11, rest: "" }, "hu")).toBe("2026. december 11.");
    expect(dateLabel({ year: null, month: 6, rest: "" }, "hu")).toBe("június");
    expect(dateLabel({ year: 2026, month: 11, rest: "" }, "hu")).toBe("2026. november");
    expect(
      dateLabel({ year: null, month: null, from: { year: 2026, month: 12, day: 7 }, to: { year: 2026, month: 12, day: 13 }, rest: "" }, "en"),
    ).toBe("Dec 7, 2026 - Dec 13, 2026");
  });
});
