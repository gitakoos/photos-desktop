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

/** The room docx-preview's wrapper keeps on each side of a page. */
export const PAGE_GUTTER = 30;

const PX_PER: Record<string, number> = { px: 1, pt: 96 / 72, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pc: 16 };

/** A CSS length in pixels, or null for one with no fixed size (a percentage, auto, nothing). */
export function lengthPx(value: string | null | undefined): number | null {
  const match = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*(px|pt|in|cm|mm|pc)\s*$/i.exec(value ?? "");
  if (!match) return null;
  return Number(match[1]) * PX_PER[match[2].toLowerCase()];
}

/** The width of the widest page among the given page widths, in pixels; null when none has a fixed width. */
export function widestPage(widths: readonly (string | null | undefined)[]): number | null {
  let widest: number | null = null;
  for (const width of widths) {
    const px = lengthPx(width);
    if (px !== null && px > (widest ?? 0)) widest = px;
  }
  return widest;
}

/** How far a page is shrunk so it fits the width it is shown in, with its gutters; 1 when it fits as it is. */
export function pageFit(boxWidth: number, pageWidth: number | null): number {
  if (!pageWidth || boxWidth <= 0) return 1;
  return Math.min(1, boxWidth / (pageWidth + 2 * PAGE_GUTTER));
}
