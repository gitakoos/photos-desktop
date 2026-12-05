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
import { lengthPx, pageFit, widestPage } from "./docxFit";

describe("the size of a Word page", () => {
  it("reads the units docx-preview writes", () => {
    expect(lengthPx("612pt")).toBe(816);
    expect(lengthPx("8.5in")).toBe(816);
    expect(lengthPx("300px")).toBe(300);
    expect(lengthPx("2.54cm")).toBeCloseTo(96);
  });

  it("has no size for a relative or missing width", () => {
    expect(lengthPx("100%")).toBeNull();
    expect(lengthPx("auto")).toBeNull();
    expect(lengthPx("")).toBeNull();
    expect(lengthPx(undefined)).toBeNull();
  });

  it("takes the widest page of a file with portrait and landscape sections", () => {
    expect(widestPage(["612pt", "792pt", ""])).toBe(1056);
  });

  it("has no widest page when no page has a fixed width", () => {
    expect(widestPage(["", "auto"])).toBeNull();
  });
});

describe("fitting a Word page to the pane", () => {
  it("shrinks a page wider than the pane, gutters included", () => {
    expect(pageFit(558, 1056)).toBe(0.5);
  });

  it("leaves a page that fits as it is", () => {
    expect(pageFit(2000, 816)).toBe(1);
  });

  it("leaves the page as it is before the pane is measured or without a page width", () => {
    expect(pageFit(0, 816)).toBe(1);
    expect(pageFit(500, null)).toBe(1);
  });
});
