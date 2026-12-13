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

// The words of a search, by the Android app's rules: a comma separates alternatives, a space
// separates words that must all match, and a quoted span is one term matched exactly as typed.
// `name:` at the start of a word outside quotes, in any case, makes the rest of that word, or a
// quoted span right after it, a term only the file name answers; inside quotes it is plain text,
// and alone it is no term.

import { parseDateQuery, type DateQuery } from "./dateQuery";
import { relativeDateAtEnd, type DatePhrases } from "./relativeDates";
import { foldText } from "../../../sidecar/proton/searchFold.ts";

export { foldText };

const MARKS = "\"“”„«»";
const NAME_PREFIX = "name:";

/** Joins the fields of a photo's text: no typed term holds it, so a phrase never spans two fields. */
export const FIELD = "\u0000";

export const isMark = (c: string): boolean => MARKS.includes(c);

export const hasQuote = (q: string): boolean => [...q].some(isMark);

/**
 * The search results' title: the query in the language's quote marks, or as typed when it holds
 * quote marks of its own, so they show once and never inside another pair.
 */
export const resultsTitle = (query: string, quoted: (query: string) => string): string =>
  hasQuote(query) ? query : quoted(query);

/** `q` with the quote marks removed. */
export const stripped = (q: string): string => [...q].filter((c) => !isMark(c)).join("");

/**
 * One term of a query, folded: `quoted` when it was typed inside quote marks, `nameOnly` when
 * `name:` limits it to the file name.
 */
export type SearchTerm = { text: string; quoted: boolean; nameOnly?: boolean };

/** A piece of the typed query from `from` to `to` (marks and prefix included), `text` its raw term. */
type Span = {
  from: number;
  to: number;
  text: string;
  kind: "word" | "quoted" | "comma";
  nameOnly: boolean;
  closed: boolean;
};

const isSpace = (c: string): boolean => /\s/.test(c);

const nameAt = (q: string, i: number): boolean =>
  (i === 0 || isSpace(q[i - 1]) || q[i - 1] === ",") &&
  q.slice(i, i + NAME_PREFIX.length).toLowerCase() === NAME_PREFIX;

function scan(q: string): Span[] {
  const out: Span[] = [];
  let i = 0;
  while (i < q.length) {
    const c = q[i];
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (c === ",") {
      out.push({ from: i, to: i + 1, text: "", kind: "comma", nameOnly: false, closed: true });
      i++;
      continue;
    }
    const from = i;
    const nameOnly = nameAt(q, i);
    if (nameOnly) i += NAME_PREFIX.length;
    if (i < q.length && isMark(q[i])) {
      let close = i + 1;
      while (close < q.length && !isMark(q[close])) close++;
      const closed = close < q.length;
      const to = closed ? close + 1 : q.length;
      out.push({ from, to, text: q.slice(i + 1, close).trim(), kind: "quoted", nameOnly, closed });
      i = to;
    } else {
      const start = i;
      while (i < q.length && !isSpace(q[i]) && q[i] !== "," && !isMark(q[i])) i++;
      out.push({ from, to: i, text: q.slice(start, i), kind: "word", nameOnly, closed: true });
    }
  }
  return out;
}

/**
 * The query's alternatives, each the folded terms that must all match: commas outside quotes
 * separate alternatives, spaces outside quotes separate words, and a quoted span is one term.
 */
export function alternatives(q: string): SearchTerm[][] {
  const out: SearchTerm[][] = [];
  let terms: SearchTerm[] = [];
  for (const span of scan(q)) {
    if (span.kind === "comma") {
      if (terms.length > 0) out.push(terms);
      terms = [];
    } else if (span.text.trim()) {
      const term: SearchTerm = { text: foldText(span.text), quoted: span.kind === "quoted" };
      if (span.nameOnly) term.nameOnly = true;
      terms.push(term);
    }
  }
  if (terms.length > 0) out.push(terms);
  return out;
}

/** Whether `q` asks for exact text only, by a quote mark or the `name:` prefix: content search stays off. */
export const isExact = (q: string): boolean => hasQuote(q) || scan(q).some((s) => s.nameOnly);

/**
 * `q` without its `name:` terms, prefix included, single-spaced: the text the album row matches,
 * since a file name is no album's name.
 */
export function withoutNameTerms(q: string): string {
  const spans = scan(q).filter((s) => s.nameOnly);
  if (spans.length === 0) return q;
  let out = "";
  let at = 0;
  for (const span of spans) {
    out += q.slice(at, span.from);
    at = span.to;
  }
  out += q.slice(at);
  return out.replace(/ {2,}/g, " ").replace(/^[ ,]+|[ ,]+$/g, "");
}

/**
 * The `name:` term the query ends with, ready to become a pill: `text` as typed without the prefix
 * and quotes, `rest` the query before it as typed, `spaced` when a space already follows it. None
 * for an empty term or an open quote.
 */
export function nameTermAtEnd(q: string): { text: string; rest: string; spaced: boolean } | null {
  const last = scan(q).pop();
  if (!last || !last.nameOnly || !last.closed || !last.text.trim()) return null;
  return { text: last.text, rest: q.slice(0, last.from), spaced: last.to < q.length };
}

/** Whether the folded file `name` holds every folded name pill; never while the name is not known. */
export const matchesNamePills = (name: string | undefined, pills: readonly string[]): boolean =>
  pills.length === 0 || (name !== undefined && pills.every((p) => name.includes(p)));

/** What else a quoted term may be found in: more folded fields, and the words read in the photo. */
export type QuotedMatch = {
  fields?: readonly (string | undefined)[];
  inText?: (phrase: string) => boolean;
};

const within = (fields: readonly (string | undefined)[], term: string) =>
  fields.some((f) => f !== undefined && f.includes(term));

/**
 * Whether every term of one of `alts` is found, each within one of the folded `fields`; a quoted
 * term is also found in `quoted`'s fields or in the photo's own words. A `name:` term is found
 * only in the folded file `name`, and never while the photo has none yet.
 */
export function matchesAlternatives(
  alts: SearchTerm[][],
  fields: readonly (string | undefined)[],
  quoted?: QuotedMatch,
  name?: string,
): boolean {
  return alts.some((terms) =>
    terms.every((term) =>
      term.nameOnly
        ? name !== undefined && name.includes(term.text)
        : within(fields, term.text) ||
          (term.quoted && quoted !== undefined && (within(quoted.fields ?? [], term.text) || !!quoted.inText?.(term.text))),
    ),
  );
}

/** The quoted terms of `alts` the words read in a photo may answer, each once: not a `name:` one. */
export const quotedPhrases = (alts: SearchTerm[][]): string[] => [
  ...new Set(alts.flatMap((terms) => terms.filter((t) => t.quoted && !t.nameOnly).map((t) => t.text))),
];

/**
 * The fields a quoted term also reaches, as on the phone: the year and month the photo was taken,
 * "photo" or "video", and the names of the categories it is filed under. `months` are the twelve
 * month names of the language.
 */
export function describedText(
  captureTime: number,
  video: boolean,
  categories: readonly string[],
  months: readonly string[],
): string {
  const at = new Date(captureTime);
  return [String(at.getFullYear()), months[at.getMonth()] ?? "", video ? "video" : "photo", ...categories]
    .map(foldText)
    .join(FIELD);
}

/** The twelve month names of `lang`, as a quoted term is matched against them. */
export function monthNames(lang: string): string[] {
  const format = new Intl.DateTimeFormat(lang, { month: "long" });
  return Array.from({ length: 12 }, (_, m) => format.format(new Date(2024, m, 1)));
}

/** A photo's file name and media type folded into one field-joined text, as the search matches it. */
export const metaText = (name: string, mediaType: string | null | undefined): string =>
  `${foldText(name)}${FIELD}${foldText(mediaType ?? "")}`;

/** The folded file name a `metaText` starts with, what a `name:` term is matched against. */
export const nameOfMetaText = (text: string): string => text.slice(0, text.indexOf(FIELD));

/**
 * The part of `q` a date or category pill may read: all of it without quotes or `name:`, the words
 * after the last closing mark or `name:` term (less a word glued to it), and nothing while a quote
 * is still open. Always a suffix of `q`.
 */
export function pillText(q: string): string {
  const spans = scan(q);
  if (spans.some((s) => s.kind === "quoted" && !s.closed)) return "";
  const last = spans.filter((s) => s.kind === "quoted" || s.nameOnly).pop();
  if (!last) return q;
  const tail = q.slice(last.to);
  return tail === "" || /^\s/.test(tail) ? tail : tail.replace(/^\S*/, "");
}

/** `q` without its last `count` words, read from the end so a quoted span before them stays as typed. */
export function dropTrailingWords(q: string, count: number): string {
  let end = q.trimEnd().length;
  for (let n = 0; n < count; n++) {
    while (end > 0 && !/\s/.test(q[end - 1])) end--;
    while (end > 0 && /\s/.test(q[end - 1])) end--;
  }
  return q.slice(0, end);
}

const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/**
 * What is left of `q` once a pill takes the end of its readable part `readable`: the pill's own
 * `readableRest` when the whole of `q` is readable, else `q` less as many words as the pill took,
 * so a quoted span or `name:` term before it stays as typed.
 */
export function restAfterPill(q: string, readable: string, readableRest: string): string {
  if (readable === q) return readableRest;
  return dropTrailingWords(q, wordCount(readable) - wordCount(readableRest));
}

/** What a relative date ("yesterday", "2 weeks ago") is read with: the phrases, today, and the week's first day. */
export type RelativeContext = { phrases: DatePhrases; today: Date; firstDay: number };

/** The date at the end of `q` outside quotes (a relative phrase first, then a month or year), `rest` without its words. */
export function dateAtEnd(q: string, lang: string, relative?: RelativeContext): DateQuery | null {
  const readable = pillText(q);
  const date =
    (relative && relativeDateAtEnd(readable, relative.phrases, relative.today, relative.firstDay)) ??
    parseDateQuery(readable, lang);
  return date ? { ...date, rest: restAfterPill(q, readable, date.rest) } : null;
}
