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

// A fixed set of worker threads for the import review's file hashes. The pool is
// reused for every reviewed file, so only one file's bytes or digest cross a thread.

import { Worker } from "node:worker_threads";

type Job = {
  id: number;
  path: string;
  resolve: (digest: string) => void;
  reject: (error: Error) => void;
};

type Slot = {
  worker: Worker;
  job: Job | null;
  alive: boolean;
};

type Answer =
  | { id: number; ok: true; digest: string }
  | { id: number; ok: false; error: { name: string; message: string; code?: string } };

/** Bundled, the worker sits beside server.mjs; from the sources, beside this file. */
function workerUrl(): URL {
  const self = import.meta.url;
  return new URL(self.endsWith(".ts") ? "./hashWorker.ts" : "./hashWorker.mjs", self);
}

function closed(): Error {
  const error = new Error("hash pool closed");
  error.name = "AbortError";
  return error;
}

export class FileHashPool {
  private readonly slots: Slot[] = [];
  private readonly idle: Slot[] = [];
  private readonly queue: Job[] = [];
  private nextId = 1;
  private closing: Promise<void> | null = null;
  private failure: Error | null = null;

  constructor(size: number) {
    if (!Number.isInteger(size) || size < 1) throw new Error("a hash pool needs at least one worker");
    for (let i = 0; i < size; i++) {
      const slot = { worker: new Worker(workerUrl()), job: null, alive: true } satisfies Slot;
      slot.worker.on("message", (answer: Answer) => this.answer(slot, answer));
      slot.worker.on("error", (error) => this.lost(slot, error instanceof Error ? error : new Error(String(error))));
      slot.worker.on("exit", (code) => {
        if (!this.closing) this.lost(slot, new Error(`hash worker exited (${code})`));
      });
      slot.worker.unref();
      this.slots.push(slot);
      this.idle.push(slot);
    }
  }

  hash(path: string): Promise<string> {
    if (this.closing) return Promise.reject(closed());
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, path, resolve, reject });
      this.pump();
    });
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    const error = closed();
    for (const job of this.queue.splice(0)) job.reject(error);
    for (const slot of this.slots) {
      slot.alive = false;
      const job = slot.job;
      slot.job = null;
      job?.reject(error);
    }
    this.closing = Promise.all(this.slots.map((slot) => slot.worker.terminate().catch(() => 0))).then(
      () => undefined,
    );
    return this.closing;
  }

  private pump(): void {
    while (this.queue.length > 0 && this.idle.length > 0) {
      const slot = this.idle.pop()!;
      if (!slot.alive) continue;
      const job = this.queue.shift()!;
      slot.job = job;
      slot.worker.ref();
      try {
        slot.worker.postMessage({ id: job.id, path: job.path });
      } catch (e) {
        slot.job = null;
        slot.worker.unref();
        this.lost(slot, e instanceof Error ? e : new Error(String(e)));
      }
    }
  }

  private answer(slot: Slot, answer: Answer): void {
    const job = slot.job;
    if (!slot.alive || !job || answer.id !== job.id) return;
    slot.job = null;
    slot.worker.unref();
    if (answer.ok) {
      job.resolve(answer.digest);
    } else {
      const error = new Error(answer.error.message);
      error.name = answer.error.name;
      (error as NodeJS.ErrnoException).code = answer.error.code;
      job.reject(error);
    }
    this.idle.push(slot);
    this.pump();
  }

  private lost(slot: Slot, reason: Error): void {
    if (!slot.alive) return;
    slot.alive = false;
    const at = this.idle.indexOf(slot);
    if (at >= 0) this.idle.splice(at, 1);
    const job = slot.job;
    slot.job = null;
    job?.reject(reason);
    if (this.slots.some((s) => s.alive)) {
      this.pump();
      return;
    }
    const stopped = new Error("no hash workers remain");
    this.failure = stopped;
    for (const queued of this.queue.splice(0)) queued.reject(stopped);
  }
}
