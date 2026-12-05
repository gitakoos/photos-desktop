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
import { en } from "./locales/en";

// Every source file of the window as text, tests and the locale files left out.
const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!./locales/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Names in a dictionary's namespace that are stored settings, not texts. */
const NOT_TEXT = new Set(["viewer.clipSound", "viewer.placeMap"]);
/** Files that hold settings ids, which share their names with the dictionary's namespaces. */
const STORAGE_FILES = ["/settingsSyncMap.ts"];
const FILE_NAME = /\.(ts|tsx|css|js|json)$/;

describe("the texts the window asks for", () => {
  // A key with no English text shows on screen as the key itself, as a "loading" line did.
  it("all have an English text", () => {
    const known = new Set(Object.keys(en));
    const spaces = new Set([...known].map((key) => key.split(".")[0]));
    const has = (key: string) => known.has(key) || known.has(`${key}.other`);
    const missing = new Set<string>();
    for (const [file, text] of Object.entries(sources)) {
      // Every key a t() or tn() call names, whatever its namespace.
      for (const m of text.matchAll(/\btn?\(\s*["'`]([A-Za-z][A-Za-z0-9]*\.[A-Za-z0-9_.]+)["'`]/g)) {
        if (!has(m[1])) missing.add(`${m[1]} (${file})`);
      }
      if (STORAGE_FILES.some((name) => file.endsWith(name))) continue;
      // And any quoted name in a dictionary's namespace, so a key picked in a ternary or kept in a table counts too.
      for (const m of text.matchAll(/["'`]([A-Za-z][A-Za-z0-9]*)\.([A-Za-z0-9_.]+)["'`]/g)) {
        const key = `${m[1]}.${m[2]}`;
        if (spaces.has(m[1]) && !FILE_NAME.test(key) && !NOT_TEXT.has(key) && !has(key)) missing.add(`${key} (${file})`);
      }
    }
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect([...missing]).toEqual([]);
  });
});
