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

/** How far a document in the viewer is zoomed, and the way it is told to change. */
export type DocZoom = { scale: number; set: (scale: number) => void };

export const DOC_ZOOM_MIN = 0.25;
export const DOC_ZOOM_MAX = 4;
/** One press of a zoom button or key; a wheel notch zooms by the same. */
export const DOC_ZOOM_STEP = 1.2;

/** The zoom one step in (`1`) or out (`-1`) from `scale`, within the limits, landing on 100% when it passes it. */
export function docZoomStep(scale: number, direction: 1 | -1): number {
  const next = direction > 0 ? scale * DOC_ZOOM_STEP : scale / DOC_ZOOM_STEP;
  if ((scale < 1 && next > 1) || (scale > 1 && next < 1)) return 1;
  return Math.min(DOC_ZOOM_MAX, Math.max(DOC_ZOOM_MIN, Math.round(next * 1000) / 1000));
}

/** What a key press asks of the zoom: a step, back to 100%, or nothing. */
export function docZoomKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): 1 | -1 | 0 | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.key === "+" || e.key === "=") return 1;
  if (e.key === "-" || e.key === "_") return -1;
  if (e.key === "0") return 0;
  return null;
}
