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

import { markedFor } from "./editor.ts";
import { linkOf, replacedLinkOf, withoutReplacesMarker, withReplacesMarker } from "./replacesMarker.ts";

describe("the mark of a replaced photo", () => {
  it("names the replaced photo by its link id beside the rest of the metadata", () => {
    expect(withReplacesMarker({ Location: { Latitude: 1, Longitude: 2 } }, "vol~link-a")).toEqual({
      Location: { Latitude: 1, Longitude: 2 },
      PhotosForProton: { Replaces: "link-a" },
    });
  });

  it("takes the place of a mark the metadata already carried", () => {
    expect(withReplacesMarker({ PhotosForProton: { Replaces: "older" } }, "vol~newer")).toEqual({ PhotosForProton: { Replaces: "newer" } });
  });

  it("is dropped from metadata carried over to another photo", () => {
    expect(withoutReplacesMarker({ Camera: { Model: "x" }, PhotosForProton: { Replaces: "a" } })).toEqual({ Camera: { Model: "x" } });
    expect(withoutReplacesMarker(undefined)).toEqual({});
  });

  it("reads back as the link id, and as nothing when absent or malformed", () => {
    expect(replacedLinkOf({ PhotosForProton: { Replaces: "link-a" } })).toBe("link-a");
    expect(replacedLinkOf({ PhotosForProton: { Replaces: "" } })).toBeNull();
    expect(replacedLinkOf({ PhotosForProton: "link-a" })).toBeNull();
    expect(replacedLinkOf({})).toBeNull();
    expect(replacedLinkOf(null)).toBeNull();
  });

  it("takes the link id after the volume, and a bare id as it is", () => {
    expect(linkOf("vol~link-a")).toBe("link-a");
    expect(linkOf("link-a")).toBe("link-a");
  });

  it("is added to an editor upload only when it replaces a photo", () => {
    expect(markedFor({ Media: { Width: 4, Height: 3 } }, "vol~a")).toEqual({ Media: { Width: 4, Height: 3 }, PhotosForProton: { Replaces: "a" } });
    expect(markedFor(undefined, "vol~a")).toEqual({ PhotosForProton: { Replaces: "a" } });
    expect(markedFor({ Media: { Width: 4, Height: 3 } }, undefined)).toEqual({ Media: { Width: 4, Height: 3 } });
    expect(markedFor(undefined, undefined)).toBeUndefined();
  });
});
