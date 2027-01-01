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

import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  created: 0,
  active: 0,
  most: 0,
  terminated: 0,
  timers: new Set<ReturnType<typeof setTimeout>>(),
  workers: [] as { emit: (event: string, error: Error) => boolean }[],
}));

vi.mock("node:worker_threads", async () => {
  const { EventEmitter } = await import("node:events");

  class Worker extends EventEmitter {
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor() {
      super();
      fake.created++;
      fake.workers.push(this);
    }

    ref() {
      return this;
    }

    unref() {
      return this;
    }

    postMessage(message: { id: number; path: string }) {
      fake.active++;
      fake.most = Math.max(fake.most, fake.active);
      this.timer = setTimeout(() => {
        if (this.timer) fake.timers.delete(this.timer);
        fake.active--;
        this.emit("message", { id: message.id, ok: true, digest: `digest:${message.path}` });
      }, 10);
      fake.timers.add(this.timer);
    }

    terminate() {
      fake.terminated++;
      if (this.timer) {
        clearTimeout(this.timer);
        fake.timers.delete(this.timer);
        this.timer = undefined;
        fake.active = Math.max(0, fake.active - 1);
      }
      return Promise.resolve(0);
    }
  }

  return { Worker };
});

import { FileHashPool } from "./hashPool.ts";

beforeEach(() => {
  for (const timer of fake.timers) clearTimeout(timer);
  fake.timers.clear();
  fake.created = 0;
  fake.active = 0;
  fake.most = 0;
  fake.terminated = 0;
  fake.workers = [];
});

describe("the export hash worker pool", () => {
  it("reuses three workers for many files without exceeding the bound", async () => {
    const pool = new FileHashPool(3);
    const paths = Array.from({ length: 15 }, (_, i) => `photo-${i}.jpg`);

    const digests = await Promise.all(paths.map((path) => pool.hash(path)));

    expect(digests).toEqual(paths.map((path) => `digest:${path}`));
    expect(fake.created).toBe(3);
    expect(fake.most).toBe(3);
    await pool.close();
    expect(fake.terminated).toBe(3);
  });

  it("rejects active and queued work when the review closes", async () => {
    const pool = new FileHashPool(2);
    const work = Array.from({ length: 5 }, (_, i) => pool.hash(`photo-${i}.jpg`));

    const closed = pool.close();
    const outcomes = await Promise.allSettled(work);

    expect(outcomes.every((outcome) => outcome.status === "rejected")).toBe(true);
    await closed;
    expect(fake.terminated).toBe(2);
    await expect(pool.hash("late.jpg")).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects later work when every worker has failed", async () => {
    const pool = new FileHashPool(2);
    const work = [pool.hash("a.jpg"), pool.hash("b.jpg"), pool.hash("c.jpg")];

    for (const worker of fake.workers) worker.emit("error", new Error("worker failed"));
    const outcomes = await Promise.allSettled(work);

    expect(outcomes.every((outcome) => outcome.status === "rejected")).toBe(true);
    await expect(pool.hash("late.jpg")).rejects.toThrow("no hash workers remain");
    await pool.close();
  });
});
