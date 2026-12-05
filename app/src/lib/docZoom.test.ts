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
import { DOC_ZOOM_MAX, DOC_ZOOM_MIN, docZoomKey, docZoomStep } from "./docZoom";

describe("zooming a document", () => {
  it("steps in and out by a fifth", () => {
    expect(docZoomStep(1, 1)).toBe(1.2);
    expect(docZoomStep(1.2, -1)).toBe(1);
  });

  it("stops at the nearest and the furthest zoom", () => {
    expect(docZoomStep(DOC_ZOOM_MAX, 1)).toBe(DOC_ZOOM_MAX);
    expect(docZoomStep(DOC_ZOOM_MIN, -1)).toBe(DOC_ZOOM_MIN);
  });

  it("lands on 100% when a step passes it", () => {
    expect(docZoomStep(0.9, 1)).toBe(1);
    expect(docZoomStep(1.1, -1)).toBe(1);
  });
});

describe("the zoom keys", () => {
  const key = (k: string, ctrl = true, alt = false) => docZoomKey({ key: k, ctrlKey: ctrl, metaKey: false, altKey: alt });

  it("reads Ctrl and plus, minus and zero", () => {
    expect(key("+")).toBe(1);
    expect(key("=")).toBe(1);
    expect(key("-")).toBe(-1);
    expect(key("0")).toBe(0);
  });

  it("leaves keys without Ctrl, and AltGr combinations, alone", () => {
    expect(key("+", false)).toBeNull();
    expect(key("+", true, true)).toBeNull();
    expect(key("s")).toBeNull();
  });
});
