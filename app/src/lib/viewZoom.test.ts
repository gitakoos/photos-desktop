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
import { boundedPan, FIT, VIDEO_MAX_SCALE, wheelZoomFactor, zoomAbout, zoomTo } from "./viewZoom";

describe("the viewer's zoom", () => {
  it("zooms a video at most six times its fit, as the phone does", () => {
    expect(VIDEO_MAX_SCALE).toBe(6);
    expect(zoomTo(FIT, 9, VIDEO_MAX_SCALE).scale).toBe(6);
    expect(zoomAbout({ scale: 5, x: 0, y: 0 }, 2, 0, 0, VIDEO_MAX_SCALE).scale).toBe(6);
  });

  it("keeps the point under the pointer where it is while zooming", () => {
    const v = zoomAbout(FIT, 2, 100, -50, VIDEO_MAX_SCALE);
    expect(v).toEqual({ scale: 2, x: -100, y: 50 });
  });

  it("goes back to the centred fit when zoomed all the way out", () => {
    expect(zoomAbout({ scale: 1.2, x: 40, y: -30 }, 0.5, 10, 10, VIDEO_MAX_SCALE)).toBe(FIT);
    expect(zoomTo({ scale: 3, x: 40, y: -30 }, 0.5, VIDEO_MAX_SCALE)).toBe(FIT);
  });

  it("leaves the view as it is when the zoom is already at its limit", () => {
    const top = { scale: 6, x: 12, y: 8 };
    expect(zoomAbout(top, 1.5, 0, 0, VIDEO_MAX_SCALE)).toBe(top);
  });

  it("zooms about the middle from the bar, scaling the pan with it", () => {
    expect(zoomTo({ scale: 2, x: 30, y: -10 }, 4, VIDEO_MAX_SCALE)).toEqual({ scale: 4, x: 60, y: -20 });
  });

  it("holds the pan within how far the zoom grows a picture that fills the stage past its edges", () => {
    const full = { w: 800, h: 600 };
    expect(boundedPan({ scale: 2, x: 900, y: -900 }, full, full)).toEqual({ scale: 2, x: 400, y: -300 });
    expect(boundedPan({ scale: 1, x: 20, y: 20 }, full, full)).toEqual({ scale: 1, x: 0, y: 0 });
    const inside = { scale: 3, x: 100, y: -100 };
    expect(boundedPan(inside, full, full)).toBe(inside);
  });

  it("never pans a portrait video in a landscape stage off the screen", () => {
    const shown = { w: 300, h: 600 };
    const stage = { w: 800, h: 600 };
    expect(boundedPan({ scale: 2, x: 700, y: -700 }, shown, stage)).toEqual({ scale: 2, x: 0, y: -300 });
    expect(boundedPan({ scale: 6, x: -2000, y: 2000 }, shown, stage)).toEqual({ scale: 6, x: -500, y: 1500 });
  });

  it("turns a wheel notch into a bounded step, up zooming in", () => {
    expect(wheelZoomFactor(-100)).toBeCloseTo(Math.exp(0.22));
    expect(wheelZoomFactor(100)).toBeCloseTo(Math.exp(-0.22));
    expect(wheelZoomFactor(-5000)).toBeCloseTo(1.6);
    expect(wheelZoomFactor(5000)).toBeCloseTo(1 / 1.6);
  });
});
