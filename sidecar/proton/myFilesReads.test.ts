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

import { ReadJobs } from "./myFilesReads.ts";

/** A read the test finishes by hand, with the progress it was handed. */
function manual<T>() {
  let finish!: (value: T) => void;
  let fail!: (error: Error) => void;
  const calls = { started: 0, signal: null as AbortSignal | null, progress: null as ((d: number, t: number) => void) | null };
  const run = (signal: AbortSignal, progress: (d: number, t: number) => void) => {
    calls.started++;
    calls.signal = signal;
    calls.progress = progress;
    return new Promise<T>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
  };
  return { run, calls, finish: (v: T) => finish(v), fail: (e: Error) => fail(e) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("a read the viewer polls", () => {
  it("starts once and reports the bytes in while it runs", () => {
    const jobs = new ReadJobs<string>();
    const read = manual<string>();
    expect(jobs.poll("a", read.run)).toEqual({ state: "loading", done: 0, total: 0 });
    read.calls.progress!(10, 40);
    expect(jobs.poll("a", read.run)).toEqual({ state: "loading", done: 10, total: 40 });
    expect(read.calls.started).toBe(1);
  });

  it("hands its result over once, then starts afresh", async () => {
    const jobs = new ReadJobs<string>();
    const read = manual<string>();
    jobs.poll("a", read.run);
    read.finish("bytes");
    await settle();
    expect(jobs.poll("a", read.run)).toEqual({ state: "ready", value: "bytes" });
    expect(jobs.poll("a", read.run).state).toBe("loading");
    expect(read.calls.started).toBe(2);
  });

  it("throws what the read failed with", async () => {
    const jobs = new ReadJobs<string>();
    const read = manual<string>();
    jobs.poll("a", read.run);
    read.fail(new Error("FILE_TOO_LARGE"));
    await settle();
    expect(() => jobs.poll("a", read.run)).toThrow("FILE_TOO_LARGE");
  });

  it("stops a read when it is cancelled", () => {
    const jobs = new ReadJobs<string>();
    const read = manual<string>();
    jobs.poll("a", read.run);
    jobs.cancel("a");
    expect(read.calls.signal!.aborted).toBe(true);
  });

  it("stops the read asked after least recently once too many run", () => {
    let now = 0;
    const jobs = new ReadJobs<string>(2, 60_000, () => now);
    const first = manual<string>();
    const second = manual<string>();
    jobs.poll("a", first.run);
    now = 1;
    jobs.poll("b", second.run);
    now = 2;
    jobs.poll("c", manual<string>().run);
    expect(first.calls.signal!.aborted).toBe(true);
    expect(second.calls.signal!.aborted).toBe(false);
  });

  it("drops a read nobody asked after for a minute", () => {
    let now = 0;
    const jobs = new ReadJobs<string>(4, 60_000, () => now);
    const left = manual<string>();
    jobs.poll("a", left.run);
    now = 60_001;
    jobs.poll("b", manual<string>().run);
    expect(left.calls.signal!.aborted).toBe(true);
  });
});
