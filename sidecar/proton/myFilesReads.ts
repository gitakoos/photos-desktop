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

/** Where a read for the viewer stands: still coming in, or its result, handed over once. */
export type ReadStatus<T> = { state: "loading"; done: number; total: number } | { state: "ready"; value: T };

type Job<T> = {
  done: number;
  total: number;
  value?: T;
  error?: unknown;
  settled: boolean;
  abort: AbortController;
  /** When the window last asked after it. */
  asked: number;
};

/**
 * The viewer's reads of whole files, run here while the window polls them, so a long
 * download never holds the channel the window's other calls go through. A read nobody
 * asks after for `forgetMs` is stopped and dropped; past `max` the one asked after least
 * recently goes.
 */
export class ReadJobs<T> {
  private jobs = new Map<string, Job<T>>();

  constructor(
    private readonly max = 4,
    private readonly forgetMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Starts `key` with `run` unless it already runs, and answers where it stands; throws what it failed with. */
  poll(key: string, run: (signal: AbortSignal, progress: (done: number, total: number) => void) => Promise<T>): ReadStatus<T> {
    this.sweep();
    let job = this.jobs.get(key);
    if (!job) {
      this.makeRoom();
      const started: Job<T> = { done: 0, total: 0, settled: false, abort: new AbortController(), asked: this.now() };
      job = started;
      this.jobs.set(key, started);
      run(started.abort.signal, (done, total) => {
        started.done = done;
        started.total = total;
      }).then(
        (value) => {
          started.value = value;
          started.settled = true;
        },
        (error) => {
          started.error = error;
          started.settled = true;
        },
      );
    }
    job.asked = this.now();
    if (!job.settled) return { state: "loading", done: job.done, total: job.total };
    this.jobs.delete(key);
    if (job.error !== undefined) throw job.error;
    return { state: "ready", value: job.value as T };
  }

  /** Stops a read the window no longer wants. */
  cancel(key: string): void {
    this.jobs.get(key)?.abort.abort();
    this.jobs.delete(key);
  }

  /** Stops every read. */
  stop(): void {
    for (const job of this.jobs.values()) job.abort.abort();
    this.jobs.clear();
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, job] of this.jobs) {
      if (now - job.asked > this.forgetMs) this.cancel(key);
    }
  }

  private makeRoom(): void {
    while (this.jobs.size >= this.max) {
      let oldest: string | null = null;
      let at = Infinity;
      for (const [key, job] of this.jobs) {
        if (job.asked < at) {
          at = job.asked;
          oldest = key;
        }
      }
      if (oldest === null) return;
      this.cancel(oldest);
    }
  }
}
