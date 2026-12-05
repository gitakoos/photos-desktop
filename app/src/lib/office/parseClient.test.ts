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

import { afterEach, describe, expect, it, vi } from "vitest";
import { PARSE_ABORTED, PARSE_FAILED, PARSE_TIMED_OUT, makeParse, type WorkerLike } from "./parseClient";
import { replyTo } from "./parseJobs";

/** A worker that answers each job with `answer`, or never when it gives undefined. */
class FakeWorker implements WorkerLike {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  onmessageerror: ((e: MessageEvent) => void) | null = null;
  terminated = false;
  constructor(private readonly answer: (job: unknown) => Promise<unknown> | undefined) {}
  postMessage(job: unknown) {
    void this.answer(job)?.then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate() {
    this.terminated = true;
  }
}

const workers: FakeWorker[] = [];
const spawnWith = (answer: (job: unknown) => Promise<unknown> | undefined) => () => {
  const worker = new FakeWorker(answer);
  workers.push(worker);
  return worker;
};

afterEach(() => {
  workers.length = 0;
  vi.useRealTimers();
});

describe("reading a file in a worker", () => {
  it("gives the worker's result and ends the worker", async () => {
    const parse = makeParse(spawnWith((job) => replyTo(job as never)));

    await expect(parse({ kind: "markdown", source: "*hi*" })).resolves.toBe("<p><em>hi</em></p>\n");
    expect(workers[0].terminated).toBe(true);
  });

  it("passes on the error the reading ended with", async () => {
    const parse = makeParse(spawnWith((job) => replyTo(job as never)));

    await expect(parse({ kind: "odt", bytes: new Uint8Array([1, 2, 3]) })).rejects.toThrow("ZIP_REFUSED");
    expect(workers[0].terminated).toBe(true);
  });

  it("ends a worker that runs past the time limit", async () => {
    vi.useFakeTimers();
    const parse = makeParse(spawnWith(() => undefined), 5000);
    const reading = expect(parse({ kind: "markdown", source: "x" })).rejects.toThrow(PARSE_TIMED_OUT);

    await vi.advanceTimersByTimeAsync(5000);

    await reading;
    expect(workers[0].terminated).toBe(true);
  });

  it("ends the worker when the view no longer needs it", async () => {
    const parse = makeParse(spawnWith(() => undefined));
    const stop = new AbortController();
    const reading = expect(parse({ kind: "markdown", source: "x" }, stop.signal)).rejects.toThrow(PARSE_ABORTED);

    stop.abort();

    await reading;
    expect(workers[0].terminated).toBe(true);
  });

  it("starts no worker for a reading already called off", async () => {
    const stop = new AbortController();
    stop.abort();

    await expect(makeParse(spawnWith(() => undefined))({ kind: "markdown", source: "x" }, stop.signal)).rejects.toThrow(PARSE_ABORTED);
    expect(workers).toHaveLength(0);
  });

  it("fails when the worker itself fails or cannot start", async () => {
    const broken = makeParse(() => {
      const worker = new FakeWorker(() => undefined);
      workers.push(worker);
      queueMicrotask(() => worker.onerror?.({} as ErrorEvent));
      return worker;
    });
    await expect(broken({ kind: "markdown", source: "x" })).rejects.toThrow(PARSE_FAILED);
    expect(workers[0].terminated).toBe(true);

    const missing = makeParse(() => {
      throw new Error("no workers here");
    });
    await expect(missing({ kind: "markdown", source: "x" })).rejects.toThrow(PARSE_FAILED);
  });

  it("fails on a reply that is not one", async () => {
    const parse = makeParse(spawnWith(() => Promise.resolve(null)));

    await expect(parse({ kind: "markdown", source: "x" })).rejects.toThrow(PARSE_FAILED);
  });
});
