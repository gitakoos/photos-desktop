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
import { countUploading, NO_SPEED, queuesFraction, sampleSpeed, speedOf, uploadFraction, type SpeedRow } from "./uploadProgress";

const MB = 1024 * 1024;

describe("uploadFraction", () => {
  it("counts the bytes of the one file going up", () => {
    expect(uploadFraction(0, 1, [{ status: "uploading", size: 4500 * MB, sent: 2160 * MB }])).toBe(0.48);
  });

  it("adds the share in flight to the finished files", () => {
    expect(
      uploadFraction(2, 4, [
        { status: "done" },
        { status: "done" },
        { status: "uploading", size: 100, sent: 50 },
        { status: "pending" },
      ]),
    ).toBe(0.625);
  });

  it("gives nothing for a file still being compressed", () => {
    expect(uploadFraction(0, 2, [{ status: "uploading", compressing: 0.7, size: 100, sent: 0 }])).toBe(0);
  });

  it("gives nothing for a file before its first block", () => {
    expect(uploadFraction(0, 1, [{ status: "uploading" }])).toBe(0);
  });

  it("is zero for an empty queue", () => {
    expect(uploadFraction(0, 0, [])).toBe(0);
  });

  it("never passes the whole", () => {
    expect(uploadFraction(1, 1, [{ status: "uploading", size: 100, sent: 100 }])).toBe(1);
  });

  it("takes a file's share over every step when it has one, also while it is compressed", () => {
    expect(uploadFraction(0, 2, [{ status: "uploading", compressing: 0.7, size: 100, sent: 0, share: 0.32 }])).toBe(0.16);
  });

  it("takes a file's share before its first block is sent", () => {
    expect(uploadFraction(0, 1, [{ status: "uploading", size: 100, sent: 0, share: 0.2 }])).toBe(0.2);
  });

  it("gives nothing for a share on a file not going up", () => {
    expect(uploadFraction(0, 1, [{ status: "pending", share: 0.5 }])).toBe(0);
  });
});

describe("queuesFraction", () => {
  const GB = 1024 * MB;

  it("weighs a big file by its weight when every queue knows it", () => {
    expect(
      queuesFraction([{ files: 3, settled: 1, weightTotal: 4 * GB, weightDone: 1 * GB, moving: [] }]),
    ).toBe(0.25);
  });

  it("sums the weight of both queues", () => {
    expect(
      queuesFraction([
        { files: 1, settled: 0, weightTotal: 300, weightDone: 100, moving: [] },
        { files: 1, settled: 0, weightTotal: 100, weightDone: 100, moving: [] },
      ]),
    ).toBe(0.5);
  });

  it("falls back to files when a queue with files does not know its weight", () => {
    expect(
      queuesFraction([
        { files: 2, settled: 1, weightTotal: 0, weightDone: 0, moving: [{ status: "uploading", size: 100, sent: 50 }] },
        { files: 0, settled: 0, weightTotal: 0, weightDone: 0, moving: [] },
      ]),
    ).toBe(0.75);
  });

  it("is zero with nothing queued", () => {
    expect(queuesFraction([])).toBe(0);
  });
});

describe("countUploading", () => {
  it("counts only the files going up now", () => {
    expect(countUploading([{ status: "uploading" }, { status: "pending" }, { status: "done" }, { status: "uploading" }])).toBe(2);
  });
});

const up = (id: string, sent: number, size = 1000 * MB): SpeedRow => ({ id, status: "uploading", size, sent });

describe("upload speed", () => {
  it("has no reading before a second has passed", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 0)], 0);
    const next = sampleSpeed(first, [up("a", 5 * MB)], 500);

    expect(speedOf(next)).toBeNull();
  });

  it("reads the bytes sent over the time between readings", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 100 * MB)], 0);
    const next = sampleSpeed(first, [up("a", 124 * MB)], 2000);

    expect(speedOf(next)).toBe(12 * MB);
  });

  it("does not count what a file had sent before the page first saw it", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 2000 * MB, 4000 * MB)], 0);
    const next = sampleSpeed(first, [up("a", 2010 * MB, 4000 * MB)], 1000);

    expect(speedOf(next)).toBe(10 * MB);
  });

  it("counts the rest of a file that finished between readings and the start of the next", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 90 * MB, 100 * MB)], 0);
    const next = sampleSpeed(first, [{ id: "a", status: "done" }, up("b", 10 * MB)], 1000);

    expect(speedOf(next)).toBe(20 * MB);
  });

  it("does not count the rest of a file that failed", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 10 * MB, 100 * MB), up("b", 0)], 0);
    const next = sampleSpeed(first, [{ id: "a", status: "failed" }, up("b", 5 * MB)], 1000);

    expect(speedOf(next)).toBe(5 * MB);
  });

  it("counts nothing for a file that starts over", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 50 * MB)], 0);
    const next = sampleSpeed(first, [up("a", 0)], 1000);

    expect(speedOf(next)).toBe(0);
  });

  it("forgets readings older than the window", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 0)], 0);
    const mid = sampleSpeed(first, [up("a", 100 * MB)], 1000);
    const late = sampleSpeed(mid, [up("a", 102 * MB)], 7000);
    const last = sampleSpeed(late, [up("a", 104 * MB)], 8000);

    expect(speedOf(last)).toBe(2 * MB);
  });

  it("starts again once nothing is going up", () => {
    const first = sampleSpeed(NO_SPEED, [up("a", 0)], 0);
    const next = sampleSpeed(first, [up("a", 50 * MB)], 1000);

    expect(sampleSpeed(next, [{ id: "a", status: "done" }], 2000)).toBe(NO_SPEED);
  });
});
