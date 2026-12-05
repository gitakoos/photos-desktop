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

// The collage's geometry, kept free of the canvas so it can be tested: the layout
// templates for a count of photos, the spacing and corner maths, and how a photo covers
// its cell under a pan and a zoom. Preview and export both call these with their own
// canvas size, so what is on screen is what is saved.

import type { FreeformPlacement } from "./collageFreeform";

export const COLLAGE_MIN = 2;
export const COLLAGE_MAX = 9;
/** The most photos a freeform collage holds: it places them by hand, so it takes more than a grid. */
export const COLLAGE_FREEFORM_MAX = 12;

/** The long side of the saved collage, in pixels. */
export const COLLAGE_EXPORT_EDGE = 3000;

export const COLLAGE_RATIOS = {
  "1:1": 1,
  "4:5": 4 / 5,
  "3:4": 3 / 4,
  "3:2": 3 / 2,
  "16:9": 16 / 9,
  "9:16": 9 / 16,
} as const;
/** A fixed ratio, or "original": the first photo's own shape. */
export type CollageRatio = keyof typeof COLLAGE_RATIOS | "original";
export const COLLAGE_RATIO_IDS: CollageRatio[] = ["original", ...(Object.keys(COLLAGE_RATIOS) as CollageRatio[])];

/** The "original" ratio for a photo of `w` x `h`, held to 1:5 and 5:1. */
export function originalRatio(w: number, h: number): number {
  return w > 0 && h > 0 ? Math.min(5, Math.max(0.2, w / h)) : 1;
}

export const SPACING_MAX = 40;
export const CORNER_MAX = 50;
/** A cell's zoom over covering it: below 1 the photo is smaller than its cell, with the background around it. */
export const ZOOM_MIN = 0.3;
export const ZOOM_MAX = 5;

/** A cell in the unit square: left, top, right, bottom, each 0..1. */
export type UnitRect = { x0: number; y0: number; x1: number; y1: number };
/** A cell in pixels. */
export type PixelRect = { x: number; y: number; w: number; h: number };
/** A layout: fixed cells, or with `freeform` no cells and every photo placed by hand. */
export type CollageTemplate = { id: string; cells: UnitRect[]; freeform?: boolean };

/**
 * What one cell holds: the photo, and how it is panned and zoomed inside the cell. `free` is where
 * the photo sits on the freeform canvas, kept while another layout is shown.
 */
export type CollageCell = { uid: string; zoom: number; panX: number; panY: number; free?: FreeformPlacement };

/**
 * The side of the square whose pixels a photo is kept within in memory while the collage is
 * open. Nine decoded photos at the editor's full size would not fit comfortably, and a cell
 * never shows more than the canvas has pixels for.
 */
export function photoEdgeFor(count: number): number {
  return count <= 2 ? 3000 : count <= 4 ? 2600 : count <= 6 ? 2200 : 1800;
}

/** The most pixels one photo is read at for a cell of the saved collage. */
export const SAVE_PHOTO_PIXELS = 40_000_000;

/**
 * The long side a photo shaped `photoW` x `photoH` is read at so a saved cell of `cellW` x `cellH`
 * at `zoom` gets a photo pixel for every pixel it shows, within `SAVE_PHOTO_PIXELS`. The sidecar
 * never enlarges past the photo's own size, so asking for more is harmless.
 */
export function saveEdgeFor(photoW: number, photoH: number, cellW: number, cellH: number, zoom: number): number {
  if (photoW <= 0 || photoH <= 0) return 1;
  const long = Math.max(photoW, photoH);
  const need = Math.ceil(long * Math.max(cellW / photoW, cellH / photoH) * clampZoom(zoom));
  const cap = Math.floor(long * Math.sqrt(SAVE_PHOTO_PIXELS / (photoW * photoH)));
  return Math.max(1, Math.min(need, cap));
}

export function canSelectForCollage(count: number): boolean {
  return count >= COLLAGE_MIN && count <= COLLAGE_MAX;
}

/** The selection's photos a collage opens with, its videos left out, or null when that leaves too few or too many. */
export function collageSelection(uids: string[], isPhoto: (uid: string) => boolean): string[] | null {
  const photos = uids.filter(isPhoto);
  return canSelectForCollage(photos.length) ? photos : null;
}

/** The most photos the layout takes. */
export function collagePhotoCap(freeform: boolean): number {
  return freeform ? COLLAGE_FREEFORM_MAX : COLLAGE_MAX;
}

/** The canvas for a width-to-height ratio `r`, its longer side `longSide` pixels. */
export function collageSize(r: number, longSide: number): { w: number; h: number } {
  return r >= 1
    ? { w: longSide, h: Math.max(1, Math.round(longSide / r)) }
    : { w: Math.max(1, Math.round(longSide * r)), h: longSide };
}

// ---- Templates ------------------------------------------------------------

const FULL: UnitRect = { x0: 0, y0: 0, x1: 1, y1: 1 };
const HERO_SHARE = 0.6;

/** `weights` cut `lo..hi` into consecutive spans in that proportion. */
function spans(lo: number, hi: number, weights: number[]): [number, number][] {
  const total = weights.reduce((a, b) => a + b, 0);
  let at = lo;
  return weights.map((w, i) => {
    const start = at;
    at = i === weights.length - 1 ? hi : at + ((hi - lo) * w) / total;
    return [start, at];
  });
}

const ones = (n: number) => Array.from({ length: n }, () => 1);

/** Rows stacked top to bottom, `counts[i]` equal cells in row i; `heights` weights the rows. */
function rowsIn(area: UnitRect, counts: number[], heights: number[] = ones(counts.length)): UnitRect[] {
  const out: UnitRect[] = [];
  spans(area.y0, area.y1, heights).forEach(([y0, y1], r) => {
    for (const [x0, x1] of spans(area.x0, area.x1, ones(counts[r]))) out.push({ x0, y0, x1, y1 });
  });
  return out;
}

/** Columns side by side, `counts[i]` equal cells in column i; `widths` weights the columns. */
function colsIn(area: UnitRect, counts: number[], widths: number[] = ones(counts.length)): UnitRect[] {
  const out: UnitRect[] = [];
  spans(area.x0, area.x1, widths).forEach(([x0, x1], c) => {
    for (const [y0, y1] of spans(area.y0, area.y1, ones(counts[c]))) out.push({ x0, y0, x1, y1 });
  });
  return out;
}

/** `n` cells split over at most two rows, the first row the longer. */
function twoRows(n: number): number[] {
  return n <= 4 ? [n] : [Math.ceil(n / 2), Math.floor(n / 2)];
}

/** One large photo on a side, the rest beside or under it. */
function hero(n: number, side: "left" | "right" | "top"): UnitRect[] {
  const k = n - 1;
  if (side === "top") {
    const big = { x0: 0, y0: 0, x1: 1, y1: HERO_SHARE };
    return [big, ...rowsIn({ x0: 0, y0: HERO_SHARE, x1: 1, y1: 1 }, twoRows(k))];
  }
  // A tall stack of more than four would be slivers, so it takes two columns.
  const counts = k <= 4 ? ones(k) : Array.from({ length: Math.ceil(k / 2) }, (_, i) => (i * 2 + 1 < k ? 2 : 1));
  if (side === "left") {
    const big = { x0: 0, y0: 0, x1: HERO_SHARE, y1: 1 };
    return [big, ...rowsIn({ x0: HERO_SHARE, y0: 0, x1: 1, y1: 1 }, counts)];
  }
  const big = { x0: 1 - HERO_SHARE, y0: 0, x1: 1, y1: 1 };
  return [big, ...rowsIn({ x0: 0, y0: 0, x1: 1 - HERO_SHARE, y1: 1 }, counts)];
}

const rows = (id: string, counts: number[], heights?: number[]): CollageTemplate => ({
  id,
  cells: rowsIn(FULL, counts, heights),
});
const cols = (id: string, counts: number[], widths?: number[]): CollageTemplate => ({
  id,
  cells: colsIn(FULL, counts, widths),
});
const heroT = (n: number, side: "left" | "right" | "top"): CollageTemplate => ({
  id: `hero-${side}`,
  cells: hero(n, side),
});
const fixed = (id: string, cells: [number, number, number, number][]): CollageTemplate => ({
  id,
  cells: cells.map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 })),
});
const T = 1 / 3;

export const FREEFORM_TEMPLATE: CollageTemplate = { id: "freeform", cells: [], freeform: true };

/**
 * The grid layouts offered for `count` photos (2 to 9), the same list in the phone app: these
 * first, then the phone's own layouts that are not one of them, under the phone's ids.
 */
export function collageTemplates(count: number): CollageTemplate[] {
  switch (count) {
    case 2:
      return [
        cols("cols-1-1", [1, 1]),
        rows("rows-1-1", [1, 1]),
        cols("cols-2to1", [1, 1], [2, 1]),
        cols("cols-1to2", [1, 1], [1, 2]),
        rows("rows-2to1", [1, 1], [2, 1]),
        fixed("cols2_62", [[0, 0, 0.62, 1], [0.62, 0, 1, 1]]),
        fixed("rows2_62", [[0, 0, 1, 0.62], [0, 0.62, 1, 1]]),
      ];
    case 3:
      return [
        rows("rows-1-1-1", [1, 1, 1]),
        cols("cols-1-1-1", [1, 1, 1]),
        heroT(3, "left"),
        heroT(3, "right"),
        heroT(3, "top"),
        rows("rows-1-2", [1, 2]),
        rows("rows-2-1", [2, 1]),
        fixed("bigLeft2Right", [[0, 0, 0.5, 1], [0.5, 0, 1, 0.5], [0.5, 0.5, 1, 1]]),
        fixed("bigRight2Left", [[0, 0, 0.5, 0.5], [0, 0.5, 0.5, 1], [0.5, 0, 1, 1]]),
      ];
    case 4:
      return [
        rows("rows-2-2", [2, 2]),
        rows("rows-1-1-1-1", [1, 1, 1, 1]),
        cols("cols-1-1-1-1", [1, 1, 1, 1]),
        heroT(4, "left"),
        heroT(4, "top"),
        rows("rows-1-3", [1, 3]),
        cols("cols-1-3", [1, 3]),
        fixed("3top1bottom", [[0, 0, T, 0.5], [T, 0, 2 * T, 0.5], [2 * T, 0, 1, 0.5], [0, 0.5, 1, 1]]),
      ];
    case 5:
      return [
        rows("rows-2-3", [2, 3]),
        rows("rows-3-2", [3, 2]),
        cols("cols-2-3", [2, 3]),
        heroT(5, "left"),
        heroT(5, "top"),
        rows("rows-1-2-2", [1, 2, 2]),
      ];
    case 6:
      return [
        rows("rows-3-3", [3, 3]),
        rows("rows-2-2-2", [2, 2, 2]),
        rows("rows-2-4", [2, 4]),
        heroT(6, "left"),
        heroT(6, "top"),
        rows("rows-1-2-3", [1, 2, 3]),
        fixed("1bigTop5", [
          [0, 0, 1, 0.55],
          [0, 0.55, 0.2, 1],
          [0.2, 0.55, 0.4, 1],
          [0.4, 0.55, 0.6, 1],
          [0.6, 0.55, 0.8, 1],
          [0.8, 0.55, 1, 1],
        ]),
      ];
    case 7:
      return [
        rows("rows-3-4", [3, 4]),
        rows("rows-2-3-2", [2, 3, 2]),
        rows("rows-1-3-3", [1, 3, 3]),
        cols("cols-3-4", [3, 4]),
        heroT(7, "left"),
        heroT(7, "top"),
      ];
    case 8:
      return [
        rows("rows-4-4", [4, 4]),
        rows("rows-2-2-2-2", [2, 2, 2, 2]),
        rows("rows-3-2-3", [3, 2, 3]),
        rows("rows-1-3-4", [1, 3, 4]),
        heroT(8, "left"),
        heroT(8, "top"),
      ];
    case 9:
      return [
        rows("rows-3-3-3", [3, 3, 3]),
        rows("rows-4-5", [4, 5]),
        rows("rows-2-3-4", [2, 3, 4]),
        rows("rows-2-2-2-3", [2, 2, 2, 3]),
        heroT(9, "left"),
        heroT(9, "top"),
      ];
    default:
      return [];
  }
}

/** Every layout for `count` photos: the grids up to `COLLAGE_MAX`, then freeform up to its own cap. */
export function collageLayouts(count: number): CollageTemplate[] {
  if (count < COLLAGE_MIN || count > COLLAGE_FREEFORM_MAX) return [];
  return [...collageTemplates(count), FREEFORM_TEMPLATE];
}

/** The layout kept when the count changes: the same one if it is still offered, else the first. */
export function keptLayoutId(id: string, layouts: CollageTemplate[]): string {
  return layouts.some((l) => l.id === id) ? id : (layouts[0]?.id ?? "");
}

// ---- Spacing and corners --------------------------------------------------

/** The gap in pixels for a slider level: thousandths of the canvas's short side. */
export function spacingPx(level: number, w: number, h: number): number {
  const l = Math.min(SPACING_MAX, Math.max(0, level));
  return (l / 1000) * Math.min(w, h);
}

/** The corner radius for a slider level, at most half of the cell's short side. */
export function cornerRadiusPx(level: number, w: number, h: number, cellW: number, cellH: number): number {
  const l = Math.min(CORNER_MAX, Math.max(0, level));
  return Math.min((l / 400) * Math.min(w, h), Math.min(cellW, cellH) / 2);
}

const EDGE = 1e-6;

/**
 * The template's cells in pixels on a `w` x `h` canvas. The outer margin is the whole
 * `gap` and the space between two cells is the whole `gap`, so each inner edge gives
 * back half of it.
 */
export function collageCells(cells: UnitRect[], w: number, h: number, gap: number): PixelRect[] {
  return cells.map((c) => {
    const left = c.x0 < EDGE ? gap : c.x0 * w + gap / 2;
    const top = c.y0 < EDGE ? gap : c.y0 * h + gap / 2;
    const right = c.x1 > 1 - EDGE ? w - gap : c.x1 * w - gap / 2;
    const bottom = c.y1 > 1 - EDGE ? h - gap : c.y1 * h - gap / 2;
    return { x: left, y: top, w: Math.max(1, right - left), h: Math.max(1, bottom - top) };
  });
}

// ---- Photo inside its cell ------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export const clampZoom = (zoom: number) => clamp(Number.isFinite(zoom) ? zoom : 1, ZOOM_MIN, ZOOM_MAX);
export const clampPan = (pan: number) => clamp(Number.isFinite(pan) ? pan : 0, -1, 1);

/**
 * Where the photo is drawn inside its cell, in the cell's own pixels: scaled to cover
 * the cell, times `zoom`. A pan of 0 centres the photo; 1 and -1 push it to the edge
 * of what overflows, showing the photo's left (or top) and right (or bottom) end. Along
 * a side where the zoomed-out photo is smaller than the cell it stays centred.
 */
export function coverPlacement(
  imgW: number,
  imgH: number,
  cellW: number,
  cellH: number,
  zoom: number,
  panX: number,
  panY: number,
): PixelRect {
  const k = Math.max(cellW / imgW, cellH / imgH) * clampZoom(zoom);
  const w = imgW * k;
  const h = imgH * k;
  const along = (cell: number, size: number, pan: number) =>
    size > cell ? ((cell - size) / 2) * (1 - clampPan(pan)) : (cell - size) / 2;
  return { x: along(cellW, w, panX), y: along(cellH, h, panY), w, h };
}

/** The pan after the photo is dragged `deltaPx` along one axis, where `overflowPx` spills over the cell. */
export function panAfterDrag(pan: number, deltaPx: number, overflowPx: number): number {
  if (overflowPx <= 0) return 0;
  return clampPan(pan + (2 * deltaPx) / overflowPx);
}

/** The zoom after a wheel notch (`deltaY` as the wheel event reports it; up zooms in). */
export function zoomAfterWheel(zoom: number, deltaY: number): number {
  return clampZoom(zoom * Math.exp(-deltaY * 0.0015));
}

// ---- Cells ----------------------------------------------------------------

export function freshCell(uid: string): CollageCell {
  return { uid, zoom: 1, panX: 0, panY: 0 };
}

/** The cell under a point, or -1. The last of overlapping cells wins. */
export function cellAt(rects: PixelRect[], x: number, y: number): number {
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return i;
  }
  return -1;
}

/** Two cells traded: each photo keeps its own pan and zoom. */
export function swapCells(cells: CollageCell[], a: number, b: number): CollageCell[] {
  if (a === b || a < 0 || b < 0 || a >= cells.length || b >= cells.length) return cells;
  const next = cells.slice();
  next[a] = cells[b];
  next[b] = cells[a];
  return next;
}

/** One cell given another photo, framed from scratch; on the freeform canvas it takes the old one's place. */
export function replaceCell(cells: CollageCell[], index: number, uid: string): CollageCell[] {
  if (index < 0 || index >= cells.length) return cells;
  const next = cells.slice();
  const free = cells[index].free;
  next[index] = free ? { ...freshCell(uid), free } : freshCell(uid);
  return next;
}

export const COLLAGE_DEFAULT_NAME = "Collage";

/** The collage's name made safe for a file: trimmed, blank as the default, path characters as `_`. */
function safeName(name: string): string {
  return (name.trim() || COLLAGE_DEFAULT_NAME).replace(/[\\/:*?"<>|]/g, "_");
}

/** The saved file's name: the collage's name with `.jpg`, unless it already ends in `.jpg` or `.jpeg`. */
export function collageFileName(name: string): string {
  const base = safeName(name);
  return /\.jpe?g$/i.test(base) ? base : `${base}.jpg`;
}

/** The collage's name with no `.jpg` or `.jpeg` ending, for a Drive copy that adds its own. */
export function collageFileStem(name: string): string {
  return safeName(name).replace(/\.jpe?g$/i, "") || COLLAGE_DEFAULT_NAME;
}

// ---- Blurred background ---------------------------------------------------

/** The long side of the small copy a blurred background is made from: a tenth of the canvas's long side, 96 to 320. */
export function blurWorkingSide(longSide: number): number {
  return Math.min(320, Math.max(96, longSide / 10));
}

/** The small copy's size for a photo of `imgW` x `imgH`: never larger than the photo, at least 2 pixels a side. */
export function blurSmallSize(imgW: number, imgH: number, side: number): { w: number; h: number } {
  const k = Math.min(1, side / Math.max(imgW, imgH));
  return { w: Math.max(2, Math.round(imgW * k)), h: Math.max(2, Math.round(imgH * k)) };
}
