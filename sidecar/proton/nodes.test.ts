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
import { activeRevisionOf, nodeLocation, validGeo } from "./nodes.ts";

const withExtra = (extra: unknown) => ({ activeRevision: { uid: "rev-1", claimedAdditionalMetadata: extra } });

describe("where a photo was taken", () => {
  it("is read from Drive's Location attribute", () => {
    expect(nodeLocation(withExtra({ Location: { Latitude: 41.15, Longitude: -8.61 } }))).toEqual([41.15, -8.61]);
  });

  it("is nowhere without one, off the globe, or at the 0,0 a camera with no fix writes", () => {
    expect(nodeLocation(withExtra({ Media: { Width: 10 } }))).toBeNull();
    expect(nodeLocation(withExtra({ Location: { Latitude: 120, Longitude: 5 } }))).toBeNull();
    expect(nodeLocation(withExtra({ Location: { Latitude: 0, Longitude: 0 } }))).toBeNull();
    expect(nodeLocation({ activeRevision: { ok: false } })).toBeNull();
  });
});

describe("the active revision", () => {
  it("is the revision the SDK hands over", () => {
    expect(activeRevisionOf({ activeRevision: { uid: "rev-1", claimedSize: 5 } })).toEqual({ uid: "rev-1", claimedSize: 5 });
  });

  it("is unwrapped from the earlier result shape a cached node may still carry", () => {
    expect(activeRevisionOf({ activeRevision: { ok: true, value: { uid: "rev-2" } } })).toEqual({ uid: "rev-2" });
    expect(activeRevisionOf({ activeRevision: { ok: false, error: new Error("x") } })).toBeNull();
  });

  it("is nothing for a node without one", () => {
    expect(activeRevisionOf({})).toBeNull();
    expect(activeRevisionOf(null)).toBeNull();
  });
});

describe("validGeo", () => {
  it("takes a place on Earth, a zero on one axis included", () => {
    expect(validGeo(-33.86, 151.21)).toEqual([-33.86, 151.21]);
    expect(validGeo(0, 32.5)).toEqual([0, 32.5]);
  });

  it("refuses 0,0, one off the globe, and anything not a number", () => {
    expect(validGeo(0, 0)).toBeNull();
    expect(validGeo(91, 10)).toBeNull();
    expect(validGeo(10, -181)).toBeNull();
    expect(validGeo(Number.NaN, 10)).toBeNull();
    expect(validGeo("47.5", 19)).toBeNull();
    expect(validGeo(undefined, undefined)).toBeNull();
  });
});
