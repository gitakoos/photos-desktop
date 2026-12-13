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

import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { feed, pipeOrder, spawnHidden, type Spawn } from "./videoConvert.ts";
import type { VideoSource } from "./videoStream.ts";

/** ffmpeg's arguments for subtitle stream `n` of the video on its input pipe, written as WebVTT a cue at a time. */
export function subtitleArgs(n: number): string[] {
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-i",
    "pipe:0",
    "-map",
    `0:s:${n}`,
    "-c:s",
    "webvtt",
    "-flush_packets",
    "1",
    "-f",
    "webvtt",
    "pipe:1",
  ];
}

/** Writes subtitle stream `n` of `source` to `write` as WebVTT; true at the end or once `write` answers false. */
export function extractSubtitle(
  ffmpeg: string,
  source: VideoSource,
  n: number,
  write: (text: string) => boolean,
  gone: AbortSignal,
  run: Spawn = spawnHidden,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (gone.aborted) return resolve(false);
    let child: ChildProcess;
    try {
      child = run(ffmpeg, subtitleArgs(n));
    } catch {
      return resolve(false);
    }
    const stop = () => child.kill("SIGKILL");
    gone.addEventListener("abort", stop, { once: true });
    const text = new StringDecoder("utf8");
    let full = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (!full && !write(text.write(chunk))) {
        full = true;
        stop();
      }
    });
    let broke = false;
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(broke ? null : code));
    let finished = false;
    function finish(code: number | null) {
      if (finished) return;
      finished = true;
      gone.removeEventListener("abort", stop);
      if (code === 0 && !full) write(text.end());
      resolve(full || (code === 0 && !gone.aborted));
    }
    void feed(child, pipeOrder(source, gone), gone).then((fed) => {
      if (fed) return;
      broke = true;
      stop();
    });
  });
}

/** What a text job has written past `from`, and whether it has ended, well or not. */
export type TextRead = { text: string; next: number; done: boolean; failed: boolean };

type TextJob = { text: string; done: boolean; failed: boolean; used: number; stop: AbortController };

/** The most text one job keeps: a film's subtitles are a few hundred kilobytes. */
const TEXT_MAX = 16 * 1024 * 1024;
const JOBS_KEPT = 4;
const IDLE_MS = 2 * 60_000;

export const PENDING = "pending";

/** What a probe of one video reads: under `key` (its size or revision), by `probe`, giving back what it opened with `done`. */
export type ProbeRead<T> = { key: string; probe: () => Promise<T>; done: () => void };

/** Probes run in the background and polled, each answer kept by its key so the same video is probed once. */
export class ProbeJobs<T> {
  private readonly running = new Set<string>();
  private readonly answers = new Map<string, T>();
  private readonly kept = new Map<string, T>();

  constructor(
    private readonly failed: T,
    private readonly keepMax = 64,
  ) {}

  /** The answer for `id`, PENDING while its probe runs; the first ask starts it with `open`. */
  ask(id: string, open: () => Promise<ProbeRead<T> | null>): T | typeof PENDING {
    if (this.running.has(id)) return PENDING;
    if (this.answers.has(id)) {
      const answer = this.answers.get(id) as T;
      this.answers.delete(id);
      return answer;
    }
    this.running.add(id);
    void this.run(open).then((answer) => {
      this.running.delete(id);
      this.remember(this.answers, id, answer);
    });
    return PENDING;
  }

  private async run(open: () => Promise<ProbeRead<T> | null>): Promise<T> {
    const read = await open().catch(() => null);
    if (!read) return this.failed;
    try {
      if (this.kept.has(read.key)) return this.kept.get(read.key) as T;
      const answer = await read.probe();
      if (answer !== this.failed) this.remember(this.kept, read.key, answer);
      return answer;
    } catch {
      return this.failed;
    } finally {
      read.done();
    }
  }

  private remember(map: Map<string, T>, key: string, value: T): void {
    map.delete(key);
    map.set(key, value);
    if (map.size > this.keepMax) map.delete(map.keys().next().value as string);
  }
}

/** Text made in the background and polled; a fifth job stops the oldest, and an unread one stops after IDLE_MS. */
export class TextJobs {
  private jobs = new Map<string, TextJob>();
  private sweep: ReturnType<typeof setInterval> | null = null;

  constructor(
    private now: () => number = Date.now,
    private idleMs = IDLE_MS,
    private textMax = TEXT_MAX,
  ) {}

  start(run: (write: (text: string) => boolean, gone: AbortSignal) => Promise<boolean>): string {
    const id = randomBytes(12).toString("base64url");
    const job: TextJob = { text: "", done: false, failed: false, used: this.now(), stop: new AbortController() };
    this.jobs.set(id, job);
    while (this.jobs.size > JOBS_KEPT) this.stop(this.jobs.keys().next().value!);
    const write = (text: string) => {
      if (job.text.length + text.length > this.textMax) return false;
      job.text += text;
      return true;
    };
    void run(write, job.stop.signal).then(
      (ok) => this.end(job, ok),
      () => this.end(job, false),
    );
    this.startSweep();
    return id;
  }

  read(id: string, from: number): TextRead | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    job.used = this.now();
    const at = Number.isInteger(from) && from >= 0 ? Math.min(from, job.text.length) : 0;
    return { text: job.text.slice(at), next: job.text.length, done: job.done, failed: job.failed };
  }

  stop(id: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id);
    job.stop.abort();
    if (this.jobs.size === 0) this.stopSweep();
  }

  clear(): void {
    for (const id of [...this.jobs.keys()]) this.stop(id);
  }

  /** Stops the jobs left unread. Called on a timer; public for tests. */
  closeIdle(): void {
    const now = this.now();
    for (const [id, job] of [...this.jobs]) if (now - job.used >= this.idleMs) this.stop(id);
  }

  private end(job: TextJob, ok: boolean): void {
    job.done = true;
    job.failed = !ok && !job.stop.signal.aborted;
  }

  private startSweep(): void {
    if (this.sweep) return;
    this.sweep = setInterval(() => this.closeIdle(), Math.max(1000, Math.floor(this.idleMs / 4)));
    this.sweep.unref?.();
  }

  private stopSweep(): void {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
  }
}
