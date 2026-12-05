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
import {
  COLLAGE_RATIOS,
  blurSmallSize,
  blurWorkingSide,
  canSelectForCollage,
  cellAt,
  clampZoom,
  collageCells,
  collageFileName,
  collageFileStem,
  collageSelection,
  collageLayouts,
  collagePhotoCap,
  collageSize,
  collageTemplates,
  cornerRadiusPx,
  coverPlacement,
  freshCell,
  keptLayoutId,
  originalRatio,
  panAfterDrag,
  photoEdgeFor,
  replaceCell,
  saveEdgeFor,
  spacingPx,
  swapCells,
  zoomAfterWheel,
  type UnitRect,
} from "./collageLayout";

const area = (r: UnitRect) => (r.x1 - r.x0) * (r.y1 - r.y0);
const sameRect = (a: UnitRect, b: UnitRect) =>
  Math.abs(a.x0 - b.x0) < 0.001 && Math.abs(a.y0 - b.y0) < 0.001 && Math.abs(a.x1 - b.x1) < 0.001 && Math.abs(a.y1 - b.y1) < 0.001;
const sameLayout = (a: UnitRect[], b: UnitRect[]) => a.length === b.length && a.every((r) => b.some((q) => sameRect(r, q)));

describe("the templates", () => {
  it("offer the same number of layouts as the phone for every count from 2 to 9, none outside it", () => {
    expect([2, 3, 4, 5, 6, 7, 8, 9].map((n) => collageTemplates(n).length)).toEqual([7, 9, 8, 6, 7, 6, 6, 6]);
    expect(collageTemplates(1)).toEqual([]);
    expect(collageTemplates(10)).toEqual([]);
  });

  it("add none of the phone's layouts that the list already holds", () => {
    const desktopCount = [5, 7, 7, 6, 7, 6, 6, 6];
    for (let n = 2; n <= 9; n++) {
      const list = collageTemplates(n);
      for (let j = desktopCount[n - 2]; j < list.length; j++) {
        for (let i = 0; i < j; i++) expect(sameLayout(list[i].cells, list[j].cells)).toBe(false);
      }
    }
  });

  it("list the phone's own layouts after the desktop ones, in the phone's order", () => {
    expect(collageTemplates(2).slice(5).map((t) => t.id)).toEqual(["cols2_62", "rows2_62"]);
    expect(collageTemplates(3).slice(7).map((t) => t.id)).toEqual(["bigLeft2Right", "bigRight2Left"]);
    expect(collageTemplates(4).slice(7).map((t) => t.id)).toEqual(["3top1bottom"]);
    expect(collageTemplates(6).slice(6).map((t) => t.id)).toEqual(["1bigTop5"]);
  });

  it("keep the phone's cell order, so the first photo fills the same cell", () => {
    const t = collageTemplates(6).find((x) => x.id === "1bigTop5")!;
    expect(t.cells[0]).toEqual({ x0: 0, y0: 0, x1: 1, y1: 0.55 });
    expect(t.cells[5]).toEqual({ x0: 0.8, y0: 0.55, x1: 1, y1: 1 });
  });

  it("hold exactly one cell per photo, with unique ids", () => {
    for (let n = 2; n <= 9; n++) {
      const list = collageTemplates(n);
      for (const t of list) expect(t.cells).toHaveLength(n);
      expect(new Set(list.map((t) => t.id)).size).toBe(list.length);
    }
  });

  it("tile the whole canvas without gaps or overlaps", () => {
    for (let n = 2; n <= 9; n++) {
      for (const t of collageTemplates(n)) {
        const total = t.cells.reduce((s, c) => s + area(c), 0);
        expect(total).toBeCloseTo(1, 9);
        for (const c of t.cells) {
          expect(c.x0).toBeGreaterThanOrEqual(0);
          expect(c.y0).toBeGreaterThanOrEqual(0);
          expect(c.x1).toBeLessThanOrEqual(1 + 1e-9);
          expect(c.y1).toBeLessThanOrEqual(1 + 1e-9);
          expect(area(c)).toBeGreaterThan(0.02);
        }
        for (let i = 0; i < n; i++) {
          for (let j = i + 1; j < n; j++) {
            const a = t.cells[i];
            const b = t.cells[j];
            const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
            const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
            expect(ox > 1e-9 && oy > 1e-9).toBe(false);
          }
        }
      }
    }
  });

  it("make the hero layout's first cell the large one", () => {
    const hero = collageTemplates(4).find((t) => t.id === "hero-left");
    expect(hero?.cells[0].x1).toBeCloseTo(0.6);
    expect(hero?.cells.slice(1).every((c) => c.x0 >= 0.6 - 1e-9)).toBe(true);
  });

  it("split a long stack into two columns", () => {
    const hero = collageTemplates(9).find((t) => t.id === "hero-left");
    expect(hero?.cells).toHaveLength(9);
    const widths = hero!.cells.slice(1).map((c) => c.x1 - c.x0);
    expect(Math.min(...widths)).toBeGreaterThan(0.15);
  });
});

describe("the layouts with freeform", () => {
  it("add freeform after the grids up to nine photos", () => {
    const list = collageLayouts(4);
    expect(list).toHaveLength(9);
    expect(list[8].freeform).toBe(true);
    expect(list[8].cells).toEqual([]);
  });

  it("offer only freeform from ten to twelve photos, nothing past it", () => {
    expect(collageLayouts(10).map((t) => t.id)).toEqual(["freeform"]);
    expect(collageLayouts(12).map((t) => t.id)).toEqual(["freeform"]);
    expect(collageLayouts(13)).toEqual([]);
    expect(collageLayouts(1)).toEqual([]);
  });

  it("take nine photos in a grid and twelve in freeform", () => {
    expect(collagePhotoCap(false)).toBe(9);
    expect(collagePhotoCap(true)).toBe(12);
  });

  it("keep the layout when the new count still offers it, else take the first", () => {
    expect(keptLayoutId("hero-left", collageLayouts(5))).toBe("hero-left");
    expect(keptLayoutId("freeform", collageLayouts(11))).toBe("freeform");
    expect(keptLayoutId("rows-3-3-3", collageLayouts(4))).toBe("rows-2-2");
    expect(keptLayoutId("hero-left", collageLayouts(10))).toBe("freeform");
  });
});

describe("the canvas size", () => {
  it("puts the long side on the export edge for every ratio", () => {
    for (const r of Object.values(COLLAGE_RATIOS)) {
      const s = collageSize(r, 3000);
      expect(Math.max(s.w, s.h)).toBe(3000);
    }
    expect(collageSize(1, 3000)).toEqual({ w: 3000, h: 3000 });
    expect(collageSize(4 / 5, 3000)).toEqual({ w: 2400, h: 3000 });
    expect(collageSize(3 / 2, 3000)).toEqual({ w: 3000, h: 2000 });
    expect(collageSize(16 / 9, 3000)).toEqual({ w: 3000, h: 1688 });
    expect(collageSize(9 / 16, 3000)).toEqual({ w: 1688, h: 3000 });
  });
});

describe("the original ratio", () => {
  it("follows the photo's own shape", () => {
    expect(originalRatio(4000, 3000)).toBeCloseTo(4 / 3);
    expect(originalRatio(3000, 4000)).toBe(0.75);
  });

  it("is held to 1:5 and 5:1", () => {
    expect(originalRatio(10000, 1000)).toBe(5);
    expect(originalRatio(500, 10000)).toBe(0.2);
  });

  it("is square for a photo with no size", () => {
    expect(originalRatio(0, 0)).toBe(1);
  });
});

describe("the blurred background", () => {
  it("works from a tenth of the canvas's long side", () => {
    expect(blurWorkingSide(2048)).toBeCloseTo(204.8);
  });

  it("holds the working side to 96 and 320", () => {
    expect(blurWorkingSide(600)).toBe(96);
    expect(blurWorkingSide(3000)).toBe(300);
    expect(blurWorkingSide(5000)).toBe(320);
  });

  it("shrinks the photo to the working side, keeping its shape", () => {
    expect(blurSmallSize(4000, 3000, 300)).toEqual({ w: 300, h: 225 });
    expect(blurSmallSize(3000, 4000, 300)).toEqual({ w: 225, h: 300 });
  });

  it("never enlarges a photo smaller than the working side", () => {
    expect(blurSmallSize(200, 100, 300)).toEqual({ w: 200, h: 100 });
  });

  it("keeps at least two pixels a side", () => {
    expect(blurSmallSize(10000, 10, 300)).toEqual({ w: 300, h: 2 });
  });
});

describe("spacing and corners", () => {
  it("scale with the canvas, so preview and export agree", () => {
    expect(spacingPx(0, 1000, 800)).toBe(0);
    expect(spacingPx(20, 1000, 800)).toBeCloseTo(16);
    expect(spacingPx(20, 3000, 2400) / 3000).toBeCloseTo(spacingPx(20, 1000, 800) / 1000);
    expect(spacingPx(999, 1000, 1000)).toBe(40);
  });

  it("keep the corner radius within half the cell", () => {
    expect(cornerRadiusPx(0, 1000, 1000, 400, 400)).toBe(0);
    expect(cornerRadiusPx(40, 1000, 1000, 400, 400)).toBeCloseTo(100);
    expect(cornerRadiusPx(50, 1000, 1000, 60, 400)).toBe(30);
  });

  it("leave the whole gap outside and between the cells", () => {
    const t = collageTemplates(2).find((x) => x.id === "cols-1-1")!;
    const [a, b] = collageCells(t.cells, 1000, 500, 20);
    expect(a.x).toBe(20);
    expect(a.y).toBe(20);
    expect(a.h).toBe(460);
    expect(b.x - (a.x + a.w)).toBeCloseTo(20);
    expect(b.x + b.w).toBeCloseTo(980);
  });

  it("fill the canvas edge to edge with no gap", () => {
    const t = collageTemplates(4).find((x) => x.id === "rows-2-2")!;
    const cells = collageCells(t.cells, 800, 600, 0);
    expect(cells[0]).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    expect(cells[3]).toEqual({ x: 400, y: 300, w: 400, h: 300 });
  });

  it("never return an empty cell", () => {
    const t = collageTemplates(9)[0];
    for (const c of collageCells(t.cells, 90, 90, 40)) {
      expect(c.w).toBeGreaterThanOrEqual(1);
      expect(c.h).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("a photo in its cell", () => {
  it("covers the cell, centred, at zoom 1", () => {
    const p = coverPlacement(4000, 3000, 300, 300, 1, 0, 0);
    expect(p.h).toBeCloseTo(300);
    expect(p.w).toBeCloseTo(400);
    expect(p.x).toBeCloseTo(-50);
    expect(p.y).toBeCloseTo(0);
  });

  it("shows either end of the overflow at a full pan", () => {
    const left = coverPlacement(4000, 3000, 300, 300, 1, 1, 0);
    expect(left.x).toBeCloseTo(0);
    const right = coverPlacement(4000, 3000, 300, 300, 1, -1, 0);
    expect(right.x + right.w).toBeCloseTo(300);
  });

  it("never leaves the cell uncovered, whatever the zoom and pan", () => {
    for (const zoom of [1, 1.7, 5, 99]) {
      for (const pan of [-3, -1, 0, 0.4, 1, 3]) {
        const p = coverPlacement(1200, 4000, 500, 300, zoom, pan, pan);
        expect(p.x).toBeLessThanOrEqual(1e-9);
        expect(p.y).toBeLessThanOrEqual(1e-9);
        expect(p.x + p.w).toBeGreaterThanOrEqual(500 - 1e-9);
        expect(p.y + p.h).toBeGreaterThanOrEqual(300 - 1e-9);
      }
    }
  });

  it("zooms larger and clamps to its range", () => {
    expect(coverPlacement(1000, 1000, 100, 100, 2, 0, 0).w).toBeCloseTo(200);
    expect(clampZoom(0.2)).toBe(0.3);
    expect(clampZoom(40)).toBe(5);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("draws a zoomed-out photo smaller than its cell, centred whatever the pan", () => {
    const p = coverPlacement(1000, 1000, 300, 300, 0.5, 1, -1);
    expect(p).toEqual({ x: 75, y: 75, w: 150, h: 150 });
  });

  it("still pans a zoomed-out wide photo along the side it overflows, as the phone does", () => {
    const p = coverPlacement(2000, 1000, 300, 300, 0.8, 1, 1);
    expect(p.w).toBeCloseTo(480);
    expect(p.h).toBeCloseTo(240);
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(30);
    expect(panAfterDrag(0.5, 10, 300 * 0.8 - 300)).toBe(0);
  });

  it("drags the photo with the pointer, one cell pixel for one pixel", () => {
    const before = coverPlacement(4000, 3000, 300, 300, 1, 0, 0);
    const overflow = before.w - 300;
    const pan = panAfterDrag(0, 20, overflow);
    const after = coverPlacement(4000, 3000, 300, 300, 1, pan, 0);
    expect(after.x - before.x).toBeCloseTo(20);
  });

  it("stops a drag at the edge and ignores one with nothing to move", () => {
    expect(panAfterDrag(0.9, 500, 100)).toBe(1);
    expect(panAfterDrag(-0.9, -500, 100)).toBe(-1);
    expect(panAfterDrag(0.5, 30, 0)).toBe(0);
  });

  it("zooms in on a wheel push up and out on one down", () => {
    expect(zoomAfterWheel(1, -100)).toBeGreaterThan(1);
    expect(zoomAfterWheel(2, 100)).toBeLessThan(2);
    expect(zoomAfterWheel(1, 500)).toBeLessThan(1);
    expect(zoomAfterWheel(0.4, 2000)).toBe(0.3);
    expect(zoomAfterWheel(4.9, -2000)).toBe(5);
  });
});

describe("the cells", () => {
  const cells = [
    { uid: "a", zoom: 2, panX: 0.5, panY: 0 },
    { uid: "b", zoom: 1, panX: 0, panY: -1 },
    freshCell("c"),
  ];

  it("swaps two photos with their framing and leaves the input alone", () => {
    const out = swapCells(cells, 0, 2);
    expect(out.map((c) => c.uid)).toEqual(["c", "b", "a"]);
    expect(out[2].zoom).toBe(2);
    expect(cells.map((c) => c.uid)).toEqual(["a", "b", "c"]);
  });

  it("ignores a swap with itself or outside the list", () => {
    expect(swapCells(cells, 1, 1)).toBe(cells);
    expect(swapCells(cells, 0, 7)).toBe(cells);
  });

  it("replaces a photo and frames the new one fresh", () => {
    const out = replaceCell(cells, 0, "z");
    expect(out[0]).toEqual({ uid: "z", zoom: 1, panX: 0, panY: 0 });
    expect(out[1]).toBe(cells[1]);
    expect(replaceCell(cells, 5, "z")).toBe(cells);
  });

  it("puts a replacing photo where the old one sat on the freeform canvas", () => {
    const free = { cx: 0.2, cy: 0.7, scale: 0.4, rotation: 6, z: 3 };
    const out = replaceCell([{ ...freshCell("a"), zoom: 2, free }, freshCell("b")], 0, "z");
    expect(out[0]).toEqual({ uid: "z", zoom: 1, panX: 0, panY: 0, free });
  });

  it("finds the cell under a point", () => {
    const rects = [
      { x: 0, y: 0, w: 50, h: 100 },
      { x: 50, y: 0, w: 50, h: 100 },
    ];
    expect(cellAt(rects, 10, 10)).toBe(0);
    expect(cellAt(rects, 75, 99)).toBe(1);
    expect(cellAt(rects, 120, 10)).toBe(-1);
  });
});

describe("the selection size", () => {
  it("accepts 2 to 9 photos", () => {
    expect([1, 2, 5, 9, 10].map(canSelectForCollage)).toEqual([false, true, true, true, false]);
  });
});

describe("the selection a collage opens with", () => {
  const isPhoto = (uid: string) => !uid.startsWith("v");

  it("takes every photo of an all-photo selection", () => {
    expect(collageSelection(["a", "b", "c"], isPhoto)).toEqual(["a", "b", "c"]);
  });

  it("leaves the videos out of a mixed selection", () => {
    expect(collageSelection(["a", "v1", "b", "v2"], isPhoto)).toEqual(["a", "b"]);
  });

  it("offers nothing when fewer than two photos are left", () => {
    expect(collageSelection(["a", "v1", "v2"], isPhoto)).toBeNull();
  });

  it("offers nothing past nine photos, however many videos", () => {
    expect(collageSelection(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "v1"], isPhoto)).toBeNull();
    expect(collageSelection(["a", "b", "c", "d", "e", "f", "g", "h", "i", "v1", "v2"], isPhoto)).toHaveLength(9);
  });
});

describe("the file name", () => {
  it("is the collage's name with .jpg", () => {
    expect(collageFileName("Summer 2026")).toBe("Summer 2026.jpg");
  });

  it("keeps a name that already ends in .jpg or .jpeg", () => {
    expect(collageFileName("beach.JPG")).toBe("beach.JPG");
    expect(collageFileName("beach.jpeg")).toBe("beach.jpeg");
  });

  it("falls back to Collage for a blank name and trims the rest", () => {
    expect(collageFileName("   ")).toBe("Collage.jpg");
    expect(collageFileName("  trip ")).toBe("trip.jpg");
  });

  it("turns path and reserved characters into underscores", () => {
    expect(collageFileName('a/b\\c:d*e?f"g<h>i|j')).toBe("a_b_c_d_e_f_g_h_i_j.jpg");
  });

  it("gives Drive the name with no .jpg ending", () => {
    expect(collageFileStem("beach.jpg")).toBe("beach");
    expect(collageFileStem("a/b")).toBe("a_b");
    expect(collageFileStem("")).toBe("Collage");
    expect(collageFileStem(".jpg")).toBe("Collage");
  });
});

describe("the in-memory photo size", () => {
  it("shrinks as the collage holds more photos, never below a usable size", () => {
    const edges = [2, 3, 4, 5, 6, 7, 8, 9].map(photoEdgeFor);
    for (let i = 1; i < edges.length; i++) expect(edges[i]).toBeLessThanOrEqual(edges[i - 1]);
    expect(Math.min(...edges)).toBeGreaterThanOrEqual(1500);
  });
});

describe("the size a photo is read at for the saved collage", () => {
  it("reads a wide photo at the height its cell needs", () => {
    expect(saveEdgeFor(3000, 500, 1500, 1000, 1)).toBe(6000);
  });

  it("reads a zoomed-in photo larger, within the pixel limit", () => {
    expect(saveEdgeFor(3000, 500, 1500, 1000, 5)).toBe(15491);
  });

  it("needs no more than the cell shows for a small cell", () => {
    expect(saveEdgeFor(4000, 3000, 300, 300, 1)).toBe(400);
  });

  it("asks for one pixel when the photo has no size", () => {
    expect(saveEdgeFor(0, 0, 300, 300, 1)).toBe(1);
  });
});
