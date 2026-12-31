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

import { mapConcurrent } from "./concurrent.ts";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("bounded concurrent work", () => {
  it("keeps input order and no more than the requested calls at once", async () => {
    let active = 0;
    let most = 0;
    const out = await mapConcurrent([7, 2, 9, 1, 4, 8], 3, async (n) => {
      active++;
      most = Math.max(most, active);
      await pause(10 - n);
      active--;
      return n * n;
    });

    expect(out).toEqual([49, 4, 81, 1, 16, 64]);
    expect(most).toBe(3);
  });

  it("does not start more work after one call fails", async () => {
    const started: number[] = [];
    let active = 0;
    const work = mapConcurrent([0, 1, 2, 3, 4, 5], 2, async (n) => {
      started.push(n);
      active++;
      try {
        await pause(n === 0 ? 1 : 10);
        if (n === 0) throw new Error("failed");
        return n;
      } finally {
        active--;
      }
    });

    await expect(work).rejects.toThrow("failed");
    await pause(20);
    expect(started).toEqual([0, 1]);
    expect(active).toBe(0);
  });

  it("has nothing to do for an empty list", async () => {
    await expect(
      mapConcurrent([], 4, async () => {
        throw new Error("must not run");
      }),
    ).resolves.toEqual([]);
  });
});
