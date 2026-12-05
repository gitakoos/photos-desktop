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

// The viewer's zoom over the fit, one rule for photos and videos.

/** A zoom over the fit and how far the picture is moved from the middle, in screen pixels. */
export type View = { scale: number; x: number; y: number };
export const FIT: View = { scale: 1, x: 0, y: 0 };

export const MIN_SCALE = 1; // scale 1 is "fit the whole picture on screen"
/** The furthest a video zooms over its fit, as on the phone. */
export const VIDEO_MAX_SCALE = 6;
/** How far one notch of a mouse wheel zooms, and the most one event may. */
const WHEEL_RATE = 0.0022;
const WHEEL_MAX = 1.6;

/** Where the picture stands: its zoom over the fit, its pixels, and how big the fit draws them. */
export type ZoomState = {
  scale: number;
  /** The furthest this picture zooms in. */
  maxScale: number;
  natural: { w: number; h: number } | null;
  /** Screen pixels per picture pixel at the fit, so the shown percent is the picture's own. */
  fitRatio: number;
};

/** The zoom controls the viewer's status bar drives. */
export type ZoomApi = {
  zoomBy: (factor: number) => void;
  setScale: (scale: number) => void;
  fit: () => void;
  /** One picture pixel to one screen pixel, or the fit when that is larger. */
  actual: () => void;
};

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The zoom factor of one wheel event: a trackpad's small steps zoom smoothly, a mouse notch about a quarter. */
export function wheelZoomFactor(deltaY: number): number {
  return clamp(Math.exp(-deltaY * WHEEL_RATE), 1 / WHEEL_MAX, WHEEL_MAX);
}

/** `v` zoomed by `factor`, the point `cx`, `cy` from the middle kept where it is. */
export function zoomAbout(v: View, factor: number, cx: number, cy: number, max: number): View {
  const next = clamp(v.scale * factor, MIN_SCALE, max);
  if (next === v.scale) return v;
  if (next === MIN_SCALE) return FIT;
  const k = next / v.scale;
  return { scale: next, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
}

/** `v` zoomed to `scale` about the middle, the fit when that is all the way out. */
export function zoomTo(v: View, scale: number, max: number): View {
  const next = clamp(scale, MIN_SCALE, max);
  if (next === MIN_SCALE) return FIT;
  const k = next / v.scale;
  return { scale: next, x: v.x * k, y: v.y * k };
}

/**
 * `v` moved no further than the zoomed picture reaches past the stage, so it never leaves a gap
 * it could fill, as the phone holds a video. `shown` is the picture's unzoomed size, centred in `stage`.
 */
export function boundedPan(v: View, shown: { w: number; h: number }, stage: { w: number; h: number }): View {
  const mx = Math.max(0, (shown.w * v.scale - stage.w) / 2);
  const my = Math.max(0, (shown.h * v.scale - stage.h) / 2);
  const x = clamp(v.x, -mx, mx);
  const y = clamp(v.y, -my, my);
  return x === v.x && y === v.y ? v : { ...v, x, y };
}
