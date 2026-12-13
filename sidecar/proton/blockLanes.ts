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

import type { OpenedSeekable, VerifiedSeekable } from "./downloadSlots.ts";
import type { RangeRead } from "./zipListing.ts";

type Stream = OpenedSeekable["stream"];

/** Streams read blocks side by side: one block's token, download and check no longer waits on the one before. */
export const LANES = 4;
/** Blocks fetched ahead of the last one read, while reads move forward. */
const AHEAD = 4;
/** Blocks kept after they were read, besides those fetched ahead. */
const KEPT = 4;

/** Reads of a Drive file a block at a time over several streams, fetching ahead while reads go forward. */
export class BlockLanes {
  private starts: number[] = [];
  private blocks = new Map<number, Promise<Uint8Array>>();
  private idle: Stream[] = [];
  private waiting: { urgent: boolean; run: (lane: Stream) => void }[] = [];
  private made = 1;
  private last = -1;

  constructor(
    first: Stream,
    private sizes: number[],
    private another: (() => Stream) | null,
    private lanes = LANES,
  ) {
    let at = 0;
    for (const size of sizes) {
      this.starts.push(at);
      at += size;
    }
    this.idle.push(first);
  }

  /** Bytes `length` from `offset`; fewer only at the file's end. */
  read: RangeRead = async (offset, length) => {
    const parts: Uint8Array[] = [];
    let at = offset;
    const end = offset + length;
    while (at < end) {
      const index = this.blockAt(at);
      if (index < 0) break;
      const block = await this.block(index, true);
      const from = at - this.starts[index];
      const take = block.subarray(from, Math.min(block.length, from + end - at));
      if (take.length === 0) break;
      parts.push(take);
      at += take.length;
      this.readAhead(index);
    }
    return parts.length === 1 ? parts[0] : new Uint8Array(Buffer.concat(parts));
  };

  /** How many blocks are held or coming (for tests). */
  held(): number {
    return this.blocks.size;
  }

  private blockAt(offset: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    if (hi < 0 || offset >= this.starts[hi] + this.sizes[hi]) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private block(index: number, urgent: boolean): Promise<Uint8Array> {
    const have = this.blocks.get(index);
    if (have) {
      this.blocks.delete(index);
      this.blocks.set(index, have);
      return have;
    }
    const fetched = this.onLane(urgent, (lane) => this.fetch(lane, index));
    fetched.catch(() => this.blocks.get(index) === fetched && this.blocks.delete(index));
    this.blocks.set(index, fetched);
    this.trim();
    return fetched;
  }

  private readAhead(index: number): void {
    if (index !== this.last) {
      const forward = index === this.last + 1;
      this.last = index;
      if (!forward && index !== 0) return;
    }
    for (let next = index + 1; next <= index + AHEAD && next < this.sizes.length; next++) {
      if (!this.blocks.has(next)) void this.block(next, false).catch(() => {});
    }
  }

  /** Lets the oldest blocks go past the most held, never one still coming in. */
  private trim(): void {
    for (const [index] of this.blocks) {
      if (this.blocks.size <= KEPT + AHEAD) return;
      if (index > this.last && index <= this.last + AHEAD) continue;
      this.blocks.delete(index);
    }
  }

  private async fetch(lane: Stream, index: number): Promise<Uint8Array> {
    const want = this.sizes[index];
    await lane.seek(this.starts[index]);
    const parts: Uint8Array[] = [];
    let got = 0;
    while (got < want) {
      const { value, done } = await lane.read(want - got);
      if (value?.byteLength) {
        parts.push(value);
        got += value.byteLength;
      }
      if (done || !value?.byteLength) break;
    }
    return parts.length === 1 ? parts[0] : new Uint8Array(Buffer.concat(parts));
  }

  private onLane<T>(urgent: boolean, work: (lane: Stream) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = (lane: Stream) => {
        work(lane)
          .then(resolve, reject)
          .finally(() => this.release(lane));
      };
      const lane = this.idle.pop() ?? this.newLane();
      if (lane) run(lane);
      else if (urgent) this.waiting.unshift({ urgent, run });
      else this.waiting.push({ urgent, run });
    });
  }

  private newLane(): Stream | null {
    if (!this.another || this.made >= this.lanes) return null;
    try {
      const lane = this.another();
      this.made++;
      return lane;
    } catch {
      this.another = null;
      return null;
    }
  }

  private release(lane: Stream): void {
    const next = this.waiting.shift();
    if (next) next.run(lane);
    else this.idle.push(lane);
  }
}

/** Reads of a verified file over streams side by side, or null when it does not name its blocks. */
export function laneRead(opened: Pick<VerifiedSeekable, "stream" | "size" | "blockSizes" | "another">): RangeRead | null {
  const sizes = opened.blockSizes;
  const whole = sizes?.reduce((sum, size) => sum + size, 0);
  if (!sizes || sizes.length === 0 || whole !== opened.size) return null;
  return new BlockLanes(opened.stream, sizes, opened.another ?? null).read;
}
