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

// Spreadsheets read for viewing only: the values a file keeps for its cells (a formula is shown
// as the result it was saved with), as text, sheet by sheet. Excel (.xlsx), OpenDocument (.ods)
// and comma or tab separated text.

import { attr, find, kid, kids, localName, parseXml, textOf, type XmlNode } from "./xml";
import { openZip, type SafeZip } from "./zip";

/** `truncated`: rows or columns past the per-sheet limits left out; `capped`: cut short by the workbook's cell budget or sheet cap. */
export type Sheet = { name: string; rows: string[][]; truncated: boolean; capped: boolean };
export type Workbook = { sheets: Sheet[] };

export const ROWS_MAX = 5000;
export const COLUMNS_MAX = 200;
/** The most sheets of one workbook read. */
export const SHEETS_MAX = 100;
/** The most cells of one workbook kept, all its sheets together. */
export const CELLS_MAX = 1_000_000;
/** The longest text one cell shows, Excel's own limit. */
export const CELL_TEXT_MAX = 32_767;

/** The cells a workbook may still keep, spent sheet by sheet. */
export type CellBudget = { cells: number };
export const cellBudget = (): CellBudget => ({ cells: CELLS_MAX });

const clip = (text: string) => (text.length > CELL_TEXT_MAX ? text.slice(0, CELL_TEXT_MAX) : text);

/** The column number of a letter name such as "B" or "AA", from 0. */
export function columnIndex(letters: string): number {
  let n = 0;
  for (const c of letters.toUpperCase()) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

/** The letter name of a column number from 0. */
export function columnName(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** A grid with its empty rows and columns at the end cut away, as many rows as `budget` has cells for. */
function trimmed(rows: string[][], budget: CellBudget): { rows: string[][]; cut: boolean } {
  let last = rows.length - 1;
  while (last >= 0 && rows[last].every((v) => !v)) last--;
  const filled = (r: string[]) => {
    let end = r.length;
    while (end > 0 && !r[end - 1]) end--;
    return end;
  };
  let width = 0;
  for (let i = 0; i <= last; i++) width = Math.max(width, filled(rows[i]));
  const fits = Math.max(0, Math.min(last + 1, Math.floor(budget.cells / Math.max(1, width))));
  budget.cells -= fits * Math.max(1, width);
  const kept = rows.slice(0, fits).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  return { rows: kept, cut: fits < last + 1 };
}

/** Whether another sheet is read: under the sheet cap and with cells left. The last one read is marked capped when not. */
function roomFor(sheets: Sheet[], budget: CellBudget): boolean {
  if (sheets.length < SHEETS_MAX && budget.cells > 0) return true;
  if (sheets.length > 0) sheets[sheets.length - 1].capped = true;
  return false;
}

// ---- Numbers as Excel shows them ----

const BUILT_IN_DATES = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58]);
const BUILT_IN_TIMES = new Set([18, 19, 20, 21, 32, 33, 45, 46, 47, 55, 56]);
const BUILT_IN_CODES: Record<number, string> = { 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00" };

/** What a number format draws: a date, a time, a percentage, a fixed number of decimals or the plain number. */
export type NumberLook = { kind: "date" | "time" | "dateTime" | "percent" | "fixed" | "general"; decimals: number; grouped: boolean };

export function numberLook(id: number, code: string | undefined): NumberLook {
  if (BUILT_IN_DATES.has(id)) return { kind: id === 22 ? "dateTime" : "date", decimals: 0, grouped: false };
  if (BUILT_IN_TIMES.has(id)) return { kind: "time", decimals: 0, grouped: false };
  const format = code ?? BUILT_IN_CODES[id];
  if (!format || /^general$/i.test(format)) return { kind: "general", decimals: 0, grouped: false };
  const bare = format.split(";")[0].replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  const hasDay = /[dy]/i.test(bare);
  const hasTime = /[hs]/i.test(bare);
  if (hasDay) return { kind: hasTime ? "dateTime" : "date", decimals: 0, grouped: false };
  if (hasTime) return { kind: "time", decimals: 0, grouped: false };
  if (/m/i.test(bare) && !/[0#?]/.test(bare)) return { kind: "date", decimals: 0, grouped: false };
  const point = bare.indexOf(".");
  const decimals = point < 0 ? 0 : (bare.slice(point + 1).match(/^[0#?]+/)?.[0].length ?? 0);
  if (bare.includes("%")) return { kind: "percent", decimals, grouped: false };
  if (/[0#?]/.test(bare)) return { kind: "fixed", decimals, grouped: bare.includes(",") };
  return { kind: "general", decimals: 0, grouped: false };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The day and time an Excel serial number stands for, in the 1900 or the 1904 system. */
function serialDate(serial: number, from1904: boolean): Date {
  const base = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return new Date(base + Math.round(serial * 86400) * 1000);
}

function grouped(text: string): string {
  const [whole, part] = text.split(".");
  const sign = whole.startsWith("-") ? "-" : "";
  const digits = sign ? whole.slice(1) : whole;
  const withCommas = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return sign + withCommas + (part !== undefined ? `.${part}` : "");
}

/** A number as its format shows it. */
export function formatNumber(value: number, look: NumberLook, from1904 = false): string {
  if (!Number.isFinite(value)) return String(value);
  switch (look.kind) {
    case "date":
    case "dateTime":
    case "time": {
      const d = serialDate(value, from1904);
      const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
      const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
      if (look.kind === "date") return day;
      if (look.kind === "time") return time;
      return `${day} ${time.slice(0, 5)}`;
    }
    case "percent":
      return `${(value * 100).toFixed(look.decimals)}%`;
    case "fixed": {
      const text = value.toFixed(look.decimals);
      return look.grouped ? grouped(text) : text;
    }
    default:
      return Number.isInteger(value) ? String(value) : String(parseFloat(value.toPrecision(11)));
  }
}

// ---- Excel ----

function relsOf(xml: XmlNode): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of kids(xml, "Relationship")) {
    const id = attr(rel, "Id");
    const target = attr(rel, "Target");
    if (id && target && attr(rel, "TargetMode") !== "External") out.set(id, target);
  }
  return out;
}

/** A part named relative to `xl/`, as the workbook's links name them. */
function xlPath(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = `xl/${target}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
}

/** The shared strings of a workbook: a string's runs are joined, its phonetic hints left out. */
export function sharedStrings(xml: XmlNode): string[] {
  return kids(xml, "si").map(stringOf);
}

/** One string of a workbook, its runs joined. */
function stringOf(si: XmlNode | undefined): string {
  const plain = kid(si, "t");
  if (plain) return textOf(plain);
  return kids(si, "r")
    .map((r) => textOf(kid(r, "t")))
    .join("");
}

/** One worksheet's cells as text, with `strings` shared across the workbook and `looks` by style index. */
export function excelSheet(name: string, xml: XmlNode, strings: string[], looks: NumberLook[], from1904: boolean, budget = cellBudget()): Sheet {
  const rows: string[][] = [];
  let truncated = false;
  let nextRow = 0;
  for (const row of kids(kid(xml, "sheetData"), "row")) {
    const r = Number(attr(row, "r") ?? 0) - 1;
    const rowAt = r >= 0 ? r : nextRow;
    nextRow = rowAt + 1;
    if (rowAt >= ROWS_MAX) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    let nextColumn = 0;
    for (const c of kids(row, "c")) {
      const ref = attr(c, "r")?.match(/^([A-Za-z]+)/)?.[1];
      const column = ref ? columnIndex(ref) : nextColumn;
      nextColumn = column + 1;
      if (column >= COLUMNS_MAX) {
        truncated = true;
        continue;
      }
      const type = attr(c, "t") ?? "n";
      const raw = textOf(kid(c, "v"));
      let shown = "";
      if (type === "s") shown = strings[Number(raw)] ?? "";
      else if (type === "inlineStr") shown = stringOf(kid(c, "is"));
      else if (type === "b") shown = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
      else if (type === "str" || type === "e" || type === "d") shown = raw;
      else if (raw !== "") {
        const value = Number(raw);
        const look = looks[Number(attr(c, "s") ?? 0)] ?? { kind: "general", decimals: 0, grouped: false };
        shown = Number.isNaN(value) ? raw : formatNumber(value, look, from1904);
      }
      cells[column] = clip(shown);
    }
    rows[rowAt] = Array.from(cells, (v) => v ?? "");
  }
  const grid = trimmed(Array.from(rows, (r) => r ?? []), budget);
  return { name, rows: grid.rows, truncated, capped: grid.cut };
}

/** The number look of each cell style of a workbook, by style index. */
export function cellLooks(styles: XmlNode | undefined): NumberLook[] {
  const codes = new Map<number, string>();
  for (const f of kids(kid(styles, "numFmts"), "numFmt")) codes.set(Number(attr(f, "numFmtId")), attr(f, "formatCode") ?? "");
  return kids(kid(styles, "cellXfs"), "xf").map((xf) => {
    const id = Number(attr(xf, "numFmtId") ?? 0);
    return numberLook(id, codes.get(id));
  });
}

async function readExcel(zip: SafeZip): Promise<Workbook> {
  const workbook = parseXml(await zip.text("xl/workbook.xml"));
  const rels = relsOf(parseXml(await zip.text("xl/_rels/workbook.xml.rels")));
  const strings = zip.has("xl/sharedStrings.xml") ? sharedStrings(parseXml(await zip.text("xl/sharedStrings.xml"))) : [];
  const looks = zip.has("xl/styles.xml") ? cellLooks(parseXml(await zip.text("xl/styles.xml"))) : [];
  const props = kid(workbook, "workbookPr");
  const from1904 = attr(props, "date1904") === "1" || attr(props, "date1904") === "true";
  const sheets: Sheet[] = [];
  const budget = cellBudget();
  for (const sheet of kids(kid(workbook, "sheets"), "sheet")) {
    if (!roomFor(sheets, budget)) break;
    const target = rels.get(attr(sheet, "id") ?? "");
    if (!target) continue;
    const path = xlPath(target);
    if (!zip.has(path)) continue;
    sheets.push(excelSheet(attr(sheet, "name") ?? `Sheet${sheets.length + 1}`, parseXml(await zip.text(path)), strings, looks, from1904, budget));
  }
  return { sheets };
}

// ---- OpenDocument ----

/** A table of an OpenDocument spreadsheet: each cell shows the text the file keeps for it. */
export function odsSheet(table: XmlNode, budget = cellBudget()): Sheet {
  const rows: string[][] = [];
  let truncated = false;
  const rowNodes: XmlNode[] = [];
  const collect = (node: XmlNode) => {
    for (const child of node.children) {
      if (typeof child === "string") continue;
      const name = localName(child.name);
      if (name === "table-row") rowNodes.push(child);
      else if (name === "table-rows" || name === "table-row-group" || name === "table-header-rows") collect(child);
    }
  };
  collect(table);
  for (const row of rowNodes) {
    const cells: string[] = [];
    for (const cell of row.children) {
      if (typeof cell === "string") continue;
      const name = localName(cell.name);
      if (name !== "table-cell" && name !== "covered-table-cell") continue;
      const repeat = Math.max(1, Number(attr(cell, "number-columns-repeated") ?? 1) || 1);
      const text = name === "covered-table-cell" ? "" : clip(kids(cell, "p").map(textOf).join("\n"));
      const times = Math.min(repeat, COLUMNS_MAX - cells.length);
      if (repeat > times && text) truncated = true;
      for (let i = 0; i < times; i++) cells.push(text);
    }
    const repeat = Math.max(1, Number(attr(row, "number-rows-repeated") ?? 1) || 1);
    const empty = cells.every((v) => !v);
    const times = Math.min(repeat, ROWS_MAX - rows.length);
    for (let i = 0; i < times; i++) rows.push(empty ? [] : cells);
    if (rows.length >= ROWS_MAX) {
      truncated = truncated || !empty;
      break;
    }
  }
  const grid = trimmed(rows, budget);
  return { name: attr(table, "name") ?? "", rows: grid.rows, truncated, capped: grid.cut };
}

async function readOds(zip: SafeZip): Promise<Workbook> {
  const content = parseXml(await zip.text("content.xml"));
  const spreadsheet = find(content, "spreadsheet");
  const sheets: Sheet[] = [];
  const budget = cellBudget();
  for (const table of kids(spreadsheet, "table")) {
    if (!roomFor(sheets, budget)) break;
    sheets.push(odsSheet(table, budget));
  }
  return { sheets };
}

// ---- Separated text ----

/** Rows of comma, semicolon or tab separated text, quoted fields included; `tab` forces tabs. */
export function separatedRows(text: string, tab: boolean): Sheet {
  const firstLine = text.slice(0, text.indexOf("\n") < 0 ? text.length : text.indexOf("\n"));
  const count = (c: string) => firstLine.split(c).length - 1;
  const separator = tab ? "\t" : [",", ";", "\t"].reduce((best, c) => (count(c) > count(best) ? c : best), ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let truncated = false;
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.length > COLUMNS_MAX) {
      truncated = true;
      row = row.slice(0, COLUMNS_MAX);
    }
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else if (field.length < CELL_TEXT_MAX) field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === separator) {
      if (row.length <= COLUMNS_MAX) row.push(field);
      else truncated = true;
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
      if (rows.length >= ROWS_MAX) {
        truncated = i < text.length - 1;
        break;
      }
    } else if (field.length < CELL_TEXT_MAX) field += c;
  }
  if (rows.length < ROWS_MAX && (field !== "" || row.length > 0)) endRow();
  const grid = trimmed(rows, cellBudget());
  return { name: "", rows: grid.rows, truncated, capped: grid.cut };
}

// ---- Any of them ----

export type SheetFormat = "xlsx" | "ods" | "csv" | "tsv";

export async function readWorkbook(format: SheetFormat, bytes: Uint8Array, text?: string): Promise<Workbook> {
  if (format === "csv" || format === "tsv") return { sheets: [separatedRows(text ?? "", format === "tsv")] };
  const zip = await openZip(bytes);
  return format === "ods" ? readOds(zip) : readExcel(zip);
}

// ---- Drawing a large sheet ----

/** The span of items `first`..`last` (inclusive) to draw. */
export type Span = { first: number; last: number };

/** The rows of height `rowHeight` in view between `top` and `top + height`, with `overscan` more either side. */
export function rowWindow(top: number, height: number, rowHeight: number, total: number, overscan = 20): Span {
  if (total <= 0 || rowHeight <= 0) return { first: 0, last: -1 };
  const first = Math.max(0, Math.floor(top / rowHeight) - overscan);
  const last = Math.min(total - 1, Math.ceil((top + Math.max(0, height)) / rowHeight) + overscan);
  return { first: Math.min(first, total - 1), last };
}

/** The columns in view between `left` and `left + width`, given each column's left `edges` and the right edge last; `margin` more pixels either side. */
export function columnWindow(edges: number[], left: number, width: number, margin = 400): Span {
  const total = edges.length - 1;
  if (total <= 0) return { first: 0, last: -1 };
  const from = left - margin;
  const to = left + Math.max(0, width) + margin;
  let first = 0;
  while (first < total - 1 && edges[first + 1] <= from) first++;
  let last = first;
  while (last < total - 1 && edges[last + 1] < to) last++;
  return { first, last };
}

/** A width in pixels for each column, from the longest line it holds, between `min` and `max`. */
export function columnWidths(rows: string[][], width: number, charPx = 7.5, min = 48, max = 440): number[] {
  const longest = new Array<number>(width).fill(0);
  for (const row of rows) {
    for (let c = 0; c < width; c++) {
      const text = row[c];
      if (!text || text.length <= longest[c]) continue;
      let line = 0;
      let run = 0;
      for (let i = 0; i < text.length && line * charPx < max; i++) {
        if (text.charCodeAt(i) === 10) run = 0;
        else line = Math.max(line, ++run);
      }
      longest[c] = Math.max(longest[c], line);
    }
  }
  return longest.map((chars, c) => Math.round(Math.min(max, Math.max(min, chars * charPx + 21, columnName(c).length * charPx + 21))));
}
