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
  freeformBox,
  freeformDrawOrder,
  nudgeFreeform,
  raiseFreeform,
  resizeZoom,
  rotateDelta,
  seedFreeform,
  withFreeform,
} from "./collageFreeform";
import { freshCell } from "./collageLayout";

const placed = { cx: 0.4, cy: 0.6, scale: 0.5, rotation: 10, z: 7 };

describe("placing photos on the freeform canvas", () => {
  it("scatters four photos into a two by two grid, tilted in turn", () => {
    expect(seedFreeform([undefined, undefined, undefined, undefined])).toEqual([
      { cx: 0.25, cy: 0.25, scale: 0.45, rotation: -6, z: 1 },
      { cx: 0.75, cy: 0.25, scale: 0.45, rotation: 0, z: 2 },
      { cx: 0.25, cy: 0.75, scale: 0.45, rotation: 6, z: 3 },
      { cx: 0.75, cy: 0.75, scale: 0.45, rotation: -6, z: 4 },
    ]);
  });

  it("keeps a photo's size between 0.3 and 0.6 of the canvas width", () => {
    expect(seedFreeform([undefined, undefined])[0].scale).toBe(0.45);
    expect(seedFreeform(Array.from({ length: 12 }, () => undefined))[0].scale).toBe(0.3);
    expect(seedFreeform([undefined])[0].scale).toBe(0.6);
  });

  it("leaves a placed photo where it is and puts a new one above it", () => {
    const out = seedFreeform([placed, undefined]);
    expect(out[0]).toBe(placed);
    expect(out[1]).toEqual({ cx: 0.75, cy: 0.5, scale: 0.45, rotation: 0, z: 8 });
  });

  it("gives every cell a placement and keeps the ones it had", () => {
    const cells = [{ ...freshCell("a"), free: placed }, freshCell("b")];
    const out = withFreeform(cells);
    expect(out[0]).toBe(cells[0]);
    expect(out[1].free?.z).toBe(8);
  });
});

describe("moving, sizing and turning a photo", () => {
  it("moves the centre by a fraction of the canvas", () => {
    const out = nudgeFreeform(placed, 0.1, -0.2, 1, 0);
    expect(out.cx).toBeCloseTo(0.5);
    expect(out.cy).toBeCloseTo(0.4);
  });

  it("keeps the centre on the canvas", () => {
    const out = nudgeFreeform(placed, 5, -5, 1, 0);
    expect(out.cx).toBe(1);
    expect(out.cy).toBe(0);
  });

  it("holds the size between 0.12 and 1.5", () => {
    expect(nudgeFreeform(placed, 0, 0, 0.01, 0).scale).toBe(0.12);
    expect(nudgeFreeform(placed, 0, 0, 99, 0).scale).toBe(1.5);
    expect(nudgeFreeform(placed, 0, 0, 2, 0).scale).toBe(1);
  });

  it("adds the turn to the photo's own", () => {
    expect(nudgeFreeform(placed, 0, 0, 1, -25).rotation).toBe(-15);
  });

  it("keeps the draw order", () => {
    expect(nudgeFreeform(placed, 0.1, 0.1, 2, 5).z).toBe(7);
  });
});

describe("the draw order", () => {
  it("brings a picked photo to the front", () => {
    expect(raiseFreeform([1, 3, 2], 0)).toEqual([4, 3, 2]);
  });

  it("leaves the order alone when the photo is already on top", () => {
    const zs = [1, 3, 2];
    expect(raiseFreeform(zs, 1)).toBe(zs);
  });

  it("draws back to front, the earlier photo first on a tie", () => {
    expect(freeformDrawOrder([5, 1, 3, 1])).toEqual([1, 3, 2, 0]);
  });
});

describe("a photo's box", () => {
  it("puts a wide photo's long side across its share of the canvas width", () => {
    expect(freeformBox(placed, 4000, 2000, 1000, 800)).toEqual({ cx: 400, cy: 480, w: 500, h: 250 });
  });

  it("puts a tall photo's long side down, at the same share of the width", () => {
    expect(freeformBox(placed, 2000, 4000, 1000, 800)).toEqual({ cx: 400, cy: 480, w: 250, h: 500 });
  });

  it("draws a photo not loaded yet as a square", () => {
    expect(freeformBox(placed, 0, 0, 1000, 800)).toEqual({ cx: 400, cy: 480, w: 500, h: 500 });
  });
});

describe("the handles", () => {
  const centre = { x: 100, y: 100 };

  it("sizes by how far the handle moves from the centre", () => {
    expect(resizeZoom(centre, { x: 150, y: 100 }, { x: 200, y: 100 })).toBe(2);
    expect(resizeZoom(centre, { x: 100, y: 140 }, { x: 100, y: 120 })).toBe(0.5);
  });

  it("does not size from a handle on the centre", () => {
    expect(resizeZoom(centre, centre, { x: 200, y: 100 })).toBe(1);
  });

  it("turns by the angle the handle sweeps around the centre", () => {
    expect(rotateDelta(centre, { x: 100, y: 50 }, { x: 150, y: 100 })).toBeCloseTo(90);
    expect(rotateDelta(centre, { x: 150, y: 100 }, { x: 100, y: 50 })).toBeCloseTo(-90);
  });

  it("takes the short way across the half turn", () => {
    expect(rotateDelta(centre, { x: 0, y: 99 }, { x: 0, y: 101 })).toBeCloseTo(-1.146, 2);
  });
});
