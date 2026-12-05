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

// A Rich Text file read for viewing only: its paragraphs with bold, italic and underline. Tables,
// pictures, objects and field codes are left out, a field's shown result is kept. Garbage never
// throws: the reader returns what it understood up to the caps.

export type RtfRun = { text: string; bold?: boolean; italic?: boolean; underline?: boolean };
export type RtfParagraph = { runs: RtfRun[] };
export type RtfDocument = { paragraphs: RtfParagraph[] };

export const RTF_MAX_BYTES = 16 * 1024 * 1024;
export const RTF_MAX_DEPTH = 200;
export const RTF_MAX_CHARS = 2 * 1024 * 1024;

type Group = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  uc: number;
  skip: boolean;
  fontTable: boolean;
  font: number;
};

const SKIPPED = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "objdata", "objclass", "objname", "objalias", "objsect", "fldinst",
  "header", "headerl", "headerr", "headerf", "footer", "footerl", "footerr", "footerf", "footnote", "annotation", "atnid",
  "atnauthor", "xmlnstbl", "listtable", "listoverridetable", "rsidtbl", "generator", "themedata", "colorschememapping",
  "latentstyles", "datastore", "filetbl", "revtbl", "pgdsctbl", "bkmkstart", "bkmkend", "nonshppict", "shpinst", "sp",
  "mmathPr", "userprops", "docvar", "template", "pntext", "pntxta", "pntxtb", "listtext", "fchars", "lchars",
]);

const SYMBOLS: Record<string, string> = {
  emdash: "\u2014", endash: "\u2013", bullet: "\u2022", lquote: "\u2018", rquote: "\u2019",
  ldblquote: "\u201C", rdblquote: "\u201D", emspace: "\u2003", enspace: "\u2002", qmspace: "\u2005",
  tab: "\t", cell: "\t", line: "\n", zwj: "\u200D", zwnj: "\u200C", ltrmark: "\u200E", rtlmark: "\u200F",
};

const BREAKS = new Set(["par", "sect", "page", "row"]);

const CHARSET_PAGES: Record<number, string> = {
  0: "windows-1252", 77: "macintosh", 128: "shift_jis", 129: "euc-kr", 134: "gbk", 136: "big5", 161: "windows-1253",
  162: "windows-1254", 163: "windows-1258", 177: "windows-1255", 178: "windows-1256", 186: "windows-1257",
  204: "windows-1251", 222: "windows-874", 238: "windows-1250",
};

function codePageName(page: number): string {
  if (page === 932) return "shift_jis";
  if (page === 936) return "gbk";
  if (page === 949) return "euc-kr";
  if (page === 950) return "big5";
  if (page === 10000) return "macintosh";
  if (page === 65001) return "utf-8";
  if (page === 874 || (page >= 1250 && page <= 1258)) return `windows-${page}`;
  return "windows-1252";
}

const decoders = new Map<string, TextDecoder>();

function decode(bytes: number[], label: string): string {
  let decoder = decoders.get(label);
  if (!decoder) {
    try {
      decoder = new TextDecoder(label);
    } catch {
      decoder = new TextDecoder("windows-1252");
    }
    decoders.set(label, decoder);
  }
  return decoder.decode(new Uint8Array(bytes));
}

function latin1(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return text;
}

const isLetter = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
const isDigit = (c: number) => c >= 48 && c <= 57;
const hexValue = (c: number) => (isDigit(c) ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1);

/** The paragraphs of an RTF file, from its bytes or its text. */
export function parseRtf(input: Uint8Array | string): RtfDocument {
  const src = typeof input === "string" ? input.slice(0, RTF_MAX_BYTES) : latin1(input.subarray(0, RTF_MAX_BYTES));
  const paragraphs: RtfParagraph[] = [];
  let runs: RtfRun[] = [];
  let written = 0;
  let group: Group = { bold: false, italic: false, underline: false, uc: 1, skip: false, fontTable: false, font: -1 };
  const stack: Group[] = [];
  let depth = 0;
  let ansiPage = "windows-1252";
  const fontPages = new Map<number, string>();
  let tableFont = -1;
  let pending: number[] = [];
  let pendingLook: Group = group;
  let fallback = 0;

  const add = (text: string, look: Group) => {
    if (!text || look.skip || look.fontTable || written >= RTF_MAX_CHARS) return;
    const room = RTF_MAX_CHARS - written;
    const piece = text.length > room ? text.slice(0, room) : text;
    written += piece.length;
    const last = runs[runs.length - 1];
    if (last && !!last.bold === look.bold && !!last.italic === look.italic && !!last.underline === look.underline) {
      last.text += piece;
      return;
    }
    const run: RtfRun = { text: piece };
    if (look.bold) run.bold = true;
    if (look.italic) run.italic = true;
    if (look.underline) run.underline = true;
    runs.push(run);
  };
  const flush = () => {
    if (!pending.length) return;
    add(decode(pending, fontPages.get(pendingLook.font) ?? ansiPage), pendingLook);
    pending = [];
  };
  const paragraph = () => {
    flush();
    if (group.skip || group.fontTable) return;
    paragraphs.push({ runs });
    runs = [];
  };

  const control = (word: string, param: number | null) => {
    if (fallback > 0) {
      fallback--;
      return;
    }
    if (group.fontTable) {
      if (word === "f" && param !== null) tableFont = param;
      else if (word === "fcharset" && param !== null && tableFont >= 0 && CHARSET_PAGES[param]) fontPages.set(tableFont, CHARSET_PAGES[param]);
      else if (word === "cpg" && param !== null && tableFont >= 0) fontPages.set(tableFont, codePageName(param));
      return;
    }
    if (word === "fonttbl") {
      group.fontTable = true;
      return;
    }
    if (SKIPPED.has(word)) {
      group.skip = true;
      return;
    }
    if (group.skip) return;
    const on = param === null || param !== 0;
    switch (word) {
      case "b":
        group.bold = on;
        return;
      case "i":
        group.italic = on;
        return;
      case "ul":
      case "uld":
      case "uldb":
      case "uldash":
      case "uldashd":
      case "uldashdd":
      case "ulw":
      case "ulwave":
      case "ulth":
      case "ulhwave":
      case "ululdbwave":
        group.underline = on;
        return;
      case "ulnone":
        group.underline = false;
        return;
      case "plain":
        group.bold = group.italic = group.underline = false;
        return;
      case "f":
        if (param !== null) group.font = param;
        return;
      case "uc":
        if (param !== null) group.uc = Math.max(0, Math.min(param, 10));
        return;
      case "ansicpg":
        if (param !== null) ansiPage = codePageName(param);
        return;
      case "mac":
        ansiPage = "macintosh";
        return;
      case "u":
        if (param === null) return;
        add(String.fromCharCode(param < 0 ? param + 65536 : param & 0xffff), group);
        fallback = group.uc;
        return;
    }
    if (BREAKS.has(word)) paragraph();
    else if (SYMBOLS[word]) add(SYMBOLS[word], group);
  };

  try {
    const n = src.length;
    let i = 0;
    while (i < n && written < RTF_MAX_CHARS) {
      const c = src.charCodeAt(i);
      if (c === 123) {
        flush();
        fallback = 0;
        stack.push(group);
        group = { ...group };
        if (++depth > RTF_MAX_DEPTH) group.skip = true;
        i++;
        continue;
      }
      if (c === 125) {
        flush();
        fallback = 0;
        const outer = stack.pop();
        if (outer) {
          group = outer;
          depth--;
        }
        i++;
        continue;
      }
      if (c === 13 || c === 10) {
        i++;
        continue;
      }
      if (c !== 92) {
        if (fallback > 0) fallback--;
        else {
          flush();
          let end = i + 1;
          while (end < n) {
            const d = src.charCodeAt(end);
            if (d === 123 || d === 125 || d === 92 || d === 13 || d === 10) break;
            end++;
          }
          add(src.slice(i, end), group);
          i = end;
          continue;
        }
        i++;
        continue;
      }
      const next = src.charCodeAt(i + 1);
      if (Number.isNaN(next)) break;
      if (isLetter(next)) {
        let end = i + 1;
        while (end < n && end - i <= 32 && isLetter(src.charCodeAt(end))) end++;
        const word = src.slice(i + 1, end);
        let param: number | null = null;
        let numEnd = end;
        if (src.charCodeAt(numEnd) === 45) numEnd++;
        const digitsFrom = numEnd;
        while (numEnd < n && numEnd - digitsFrom < 10 && isDigit(src.charCodeAt(numEnd))) numEnd++;
        if (numEnd > digitsFrom) {
          param = Number(src.slice(end, numEnd));
          end = numEnd;
        }
        if (src.charCodeAt(end) === 32) end++;
        if (word === "bin" && param !== null && param > 0) {
          i = Math.min(n, end + param);
          continue;
        }
        flush();
        control(word, param);
        i = end;
        continue;
      }
      if (next === 39) {
        const hi = hexValue(src.charCodeAt(i + 2));
        const lo = hexValue(src.charCodeAt(i + 3));
        i += hi >= 0 && lo >= 0 ? 4 : 2;
        if (hi < 0 || lo < 0) continue;
        if (fallback > 0) {
          fallback--;
          continue;
        }
        if (group.skip || group.fontTable) continue;
        if (pending.length && pendingLook !== group) flush();
        pendingLook = group;
        pending.push(hi * 16 + lo);
        continue;
      }
      i += 2;
      if (fallback > 0) {
        fallback--;
        continue;
      }
      flush();
      if (next === 42) group.skip = true;
      else if (next === 92 || next === 123 || next === 125) add(String.fromCharCode(next), group);
      else if (next === 126) add("\u00A0", group);
      else if (next === 95) add("\u2011", group);
      else if (next === 13 || next === 10) paragraph();
    }
    flush();
  } catch {
    // a reader bug on hostile input keeps what was read so far
  }
  if (runs.length) paragraphs.push({ runs });
  return { paragraphs };
}
