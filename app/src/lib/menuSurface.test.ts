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

/** One rule's declarations from a stylesheet, as property to value. */
function ruleOf(css: string, selector: string): Record<string, string> {
  const block = css.split("}").find((b) => b.slice(0, b.indexOf("{")).trim().split("\n").pop()?.trim() === selector) ?? "";
  const body = block.slice(block.indexOf("{") + 1);
  return Object.fromEntries(
    body
      .split(";")
      .map((d) => d.split(":").map((p) => p.trim()))
      .filter((d) => d.length === 2 && d[0]),
  );
}

/** A source file's own text, read from the disk: the test runner does not load CSS. */
function source(path: string): string {
  const fs = (globalThis as unknown as { process: { getBuiltinModule: (m: string) => { readFileSync: (p: URL, e: string) => string } } }).process.getBuiltinModule("node:fs");
  return fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const SURFACE = ["background", "border", "box-shadow", "border-radius", "animation", "transform-origin"];

describe("the filter panel's surface", () => {
  it("takes the menu's surface and opening rather than setting its own", () => {
    const panel = ruleOf(source("styles/FilterPanel.css"), ".cm.fp");
    expect(panel.width).toBe("320px");
    expect(SURFACE.filter((prop) => prop in panel)).toEqual([]);
  });

  it("opens with the menu's own animation", () => {
    expect(ruleOf(source("styles/ContextMenu.css"), ".cm").animation).toBe("cm-in 0.13s cubic-bezier(0.2, 0.9, 0.3, 1)");
  });

  it("is drawn as a menu in the library and in the album picker's labels", () => {
    expect(source("components/FilterPanel.tsx")).toContain("className: `cm fp${");
    expect(source("components/AlbumAddPhotos.tsx")).toContain("className={`cm fp ap-labels${");
  });
});
