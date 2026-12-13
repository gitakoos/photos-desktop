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
import { BlockLanes } from "./blockLanes.ts";

const FILE = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
const SIZES = Array.from({ length: 10 }, () => 10);

/** A stream over FILE that counts the reads under way at once, as the SDK's stream reads a block per pull. */
function streams(log: { open: number; most: number; fetched: number[]; fail?: number }) {
  return () => {
    let at = 0;
    return {
      seek(position: number) {
        at = position;
      },
      async read(count: number) {
        log.open++;
        log.most = Math.max(log.most, log.open);
        log.fetched.push(at);
        await new Promise((r) => setTimeout(r, 5));
        log.open--;
        if (log.fail === at) {
          log.fail = undefined;
          throw new Error("network");
        }
        const value = FILE.subarray(at, at + count);
        at += value.length;
        return { value, done: value.length === 0 };
      },
    };
  };
}

describe("a Drive file read a block at a time over several streams", () => {
  it("gives a range that crosses blocks", async () => {
    const make = streams({ open: 0, most: 0, fetched: [] });
    const lanes = new BlockLanes(make(), SIZES, make);

    expect(Buffer.from(await lanes.read(7, 25))).toEqual(FILE.subarray(7, 32));
  });

  it("gives fewer bytes only at the end", async () => {
    const make = streams({ open: 0, most: 0, fetched: [] });
    const lanes = new BlockLanes(make(), SIZES, make);

    expect(Buffer.from(await lanes.read(95, 20))).toEqual(FILE.subarray(95));
    expect((await lanes.read(100, 5)).length).toBe(0);
  });

  it("fetches the next blocks side by side while reads go forward", async () => {
    const log = { open: 0, most: 0, fetched: [] as number[] };
    const make = streams(log);
    const lanes = new BlockLanes(make(), SIZES, make, 4);

    await lanes.read(0, 10);
    await lanes.read(10, 10);
    await new Promise((r) => setTimeout(r, 30));

    expect(log.most).toBe(4);
    expect(log.fetched.slice(0, 6).sort((a, b) => a - b)).toEqual([0, 10, 20, 30, 40, 50]);
  });

  it("holds no more than the blocks kept and those fetched ahead", async () => {
    const make = streams({ open: 0, most: 0, fetched: [] });
    const lanes = new BlockLanes(make(), SIZES, make);

    for (let at = 0; at < 100; at += 10) await lanes.read(at, 10);

    expect(lanes.held()).toBeLessThanOrEqual(8);
  });

  it("fetches nothing ahead after a jump until reads go on from it", async () => {
    const log = { open: 0, most: 0, fetched: [] as number[] };
    const make = streams(log);
    const lanes = new BlockLanes(make(), SIZES, make);

    await lanes.read(60, 5);
    await new Promise((r) => setTimeout(r, 30));

    expect(log.fetched).toEqual([60]);
  });

  it("reads a block again after its fetch failed", async () => {
    const log = { open: 0, most: 0, fetched: [] as number[], fail: 30 };
    const make = streams(log);
    const lanes = new BlockLanes(make(), SIZES, make);

    await expect(lanes.read(30, 5)).rejects.toThrow("network");
    expect(Buffer.from(await lanes.read(30, 5))).toEqual(FILE.subarray(30, 35));
  });

  it("reads on its one stream when no other can be had", async () => {
    const log = { open: 0, most: 0, fetched: [] as number[] };
    const make = streams(log);
    const lanes = new BlockLanes(make(), SIZES, null);

    await lanes.read(0, 10);
    await lanes.read(10, 30);

    expect(log.most).toBe(1);
  });
});
