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

// The freeform collage: every photo placed, sized and turned by hand on a free canvas, drawn
// whole over the background. Placements are fractions of the canvas, so the preview and the
// saved file come out the same at any size.

import type { CollageCell } from "./collageLayout";

/**
 * Where one photo sits: its centre as a fraction of the canvas, its long side as a fraction of
 * the canvas width, its turn in degrees, and its draw order (higher is on top).
 */
export type FreeformPlacement = { cx: number; cy: number; scale: number; rotation: number; z: number };

export const FREEFORM_MIN_SCALE = 0.12;
export const FREEFORM_MAX_SCALE = 1.5;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * The placements for `count` photos: an existing one is kept, a missing one is scattered into a
 * loose, slightly tilted grid above everything placed so far, so no photo lands on another.
 */
export function seedFreeform(existing: (FreeformPlacement | undefined)[]): FreeformPlacement[] {
  const n = Math.max(1, existing.length);
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  const rows = Math.max(1, Math.ceil(n / cols));
  let maxZ = existing.reduce((m, p) => (p ? Math.max(m, p.z) : m), 0);
  return existing.map((cur, i) => {
    if (cur) return cur;
    const col = i % cols;
    const row = Math.floor(i / cols);
    return {
      cx: (col + 0.5) / cols,
      cy: (row + 0.5) / rows,
      scale: clamp(0.9 / cols, 0.3, 0.6),
      rotation: ((i % 3) - 1) * 6,
      z: ++maxZ,
    };
  });
}

/** The cells with every photo given a freeform placement, the ones already placed left where they are. */
export function withFreeform(cells: CollageCell[]): CollageCell[] {
  const placed = seedFreeform(cells.map((c) => c.free));
  return cells.map((c, i) => (c.free === placed[i] ? c : { ...c, free: placed[i] }));
}

/** The placement moved by a fraction of the canvas, scaled by `zoom` and turned by `rotationDelta` degrees. */
export function nudgeFreeform(
  p: FreeformPlacement,
  dx: number,
  dy: number,
  zoom: number,
  rotationDelta: number,
): FreeformPlacement {
  return {
    ...p,
    cx: clamp(p.cx + dx, 0, 1),
    cy: clamp(p.cy + dy, 0, 1),
    scale: clamp(p.scale * zoom, FREEFORM_MIN_SCALE, FREEFORM_MAX_SCALE),
    rotation: p.rotation + rotationDelta,
  };
}

/** The draw orders after photo `i` is picked: it goes above the others unless it already holds the top order. */
export function raiseFreeform(zs: number[], i: number): number[] {
  if (i < 0 || i >= zs.length) return zs;
  const top = Math.max(...zs);
  if (zs[i] === top) return zs;
  return zs.map((z, k) => (k === i ? top + 1 : z));
}

/** Indices in the order they are drawn, back to front. */
export function freeformDrawOrder(zs: number[]): number[] {
  return zs.map((z, i) => ({ z, i })).sort((a, b) => a.z - b.z || a.i - b.i).map((x) => x.i);
}

/** The photo's box on a `canvasW` x `canvasH` canvas, in pixels, before its turn: centre and size. */
export function freeformBox(
  p: FreeformPlacement,
  imgW: number,
  imgH: number,
  canvasW: number,
  canvasH: number,
): { cx: number; cy: number; w: number; h: number } {
  const aspect = imgW > 0 && imgH > 0 ? imgW / imgH : 1;
  const long = p.scale * canvasW;
  return {
    cx: p.cx * canvasW,
    cy: p.cy * canvasH,
    w: aspect >= 1 ? long : long * aspect,
    h: aspect >= 1 ? long / aspect : long,
  };
}

/** The zoom a resize handle dragged from `start` to `now` gives, measured from the photo's centre. */
export function resizeZoom(
  centre: { x: number; y: number },
  start: { x: number; y: number },
  now: { x: number; y: number },
): number {
  const from = Math.hypot(start.x - centre.x, start.y - centre.y);
  const to = Math.hypot(now.x - centre.x, now.y - centre.y);
  return from > 0 && to > 0 ? to / from : 1;
}

/** The degrees a rotate handle dragged from `start` to `now` turns the photo about its centre. */
export function rotateDelta(
  centre: { x: number; y: number },
  start: { x: number; y: number },
  now: { x: number; y: number },
): number {
  const a = Math.atan2(start.y - centre.y, start.x - centre.x);
  const b = Math.atan2(now.y - centre.y, now.x - centre.x);
  let d = ((b - a) * 180) / Math.PI;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return d;
}
