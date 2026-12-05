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
import { finished, nextProgress } from "./progress";

describe("a download's bar", () => {
  it("never goes back when a report brings fewer bytes", () => {
    expect(nextProgress({ done: 600, total: 1000 }, { done: 400, total: 1000 })).toEqual({ done: 600, total: 1000 });
  });

  it("keeps the whole it first knew", () => {
    expect(nextProgress({ done: 100, total: 1000 }, { done: 300, total: 1200 })).toEqual({ done: 300, total: 1000 });
  });

  it("takes the whole from the first report that has one", () => {
    expect(nextProgress({ done: 0, total: 0 }, { done: 50, total: 800 })).toEqual({ done: 50, total: 800 });
  });

  it("never runs past the end", () => {
    expect(nextProgress({ done: 900, total: 1000 }, { done: 1100, total: 1000 })).toEqual({ done: 1000, total: 1000 });
  });

  it("counts on without a whole", () => {
    expect(nextProgress({ done: 10, total: 0 }, { done: 30, total: 0 })).toEqual({ done: 30, total: 0 });
  });

  it("ends full", () => {
    expect(finished({ done: 700, total: 1000 })).toEqual({ done: 1000, total: 1000 });
  });
});
