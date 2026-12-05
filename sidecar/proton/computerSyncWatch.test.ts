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

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { Debouncer, FolderWatchers, LONGEST_WAIT_MS, OWN_WRITE_MS, QUIET_MS, SCAN_ENTRIES, SCAN_MS, WakeWatch, watchFolder, type Timers, type WatchFolder } from "./computerSyncWatch.ts";

/** Timers that run only when the test moves the clock. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set: (fn, ms) => {
      const id = next++;
      due.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (h) => due.delete(h as number),
    now: () => now,
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const first = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!first || first[1].at > end) break;
      due.delete(first[0]);
      now = first[1].at;
      first[1].fn();
    }
    now = end;
  };
  return { timers, advance };
}

describe("Debouncer", () => {
  it("fires once after the changes go quiet", () => {
    const { timers, advance } = fakeTimers();
    let fired = 0;
    const d = new Debouncer(() => fired++, 2000, 15_000, timers);
    d.poke();
    advance(1500);
    d.poke();
    advance(1500);
    expect(fired).toBe(0);
    advance(600);
    expect(fired).toBe(1);
  });

  it("fires at the longest wait while changes keep coming", () => {
    const { timers, advance } = fakeTimers();
    let fired = 0;
    const d = new Debouncer(() => fired++, 2000, 15_000, timers);
    for (let i = 0; i < 20; i++) {
      d.poke();
      advance(1000);
    }
    expect(fired).toBe(1);
  });

  it("does not fire once cancelled", () => {
    const { timers, advance } = fakeTimers();
    let fired = 0;
    const d = new Debouncer(() => fired++, 2000, 15_000, timers);
    d.poke();
    d.cancel();
    advance(20_000);
    expect(fired).toBe(0);
  });
});

function fakeWatch() {
  const listeners = new Map<string, { onEvent: (rel: string | null) => void; onError: (e: unknown) => void; closed: boolean }>();
  const watchOne: WatchFolder = (path, onEvent, onError) => {
    const entry = { onEvent, onError, closed: false };
    listeners.set(path, entry);
    return { close: () => void (entry.closed = true) };
  };
  return { watchOne, listeners };
}

describe("FolderWatchers", () => {
  it("tells the folder's id once its changes settle", () => {
    const { timers, advance } = fakeTimers();
    const { watchOne, listeners } = fakeWatch();
    const told: string[] = [];
    const w = new FolderWatchers((id) => told.push(id), watchOne, timers);
    w.set([{ id: "a", path: "/a" }]);
    listeners.get("/a")!.onEvent("x.txt");
    listeners.get("/a")!.onEvent("y.txt");
    advance(QUIET_MS);
    expect(told).toEqual(["a"]);
  });

  it("does not run for a file this app just wrote, nor for temporary files", () => {
    const { timers, advance } = fakeTimers();
    const { watchOne, listeners } = fakeWatch();
    const told: string[] = [];
    const w = new FolderWatchers((id) => told.push(id), watchOne, timers);
    w.set([{ id: "a", path: "/a" }]);
    w.ownWrite("a", "Docs/x.txt");
    listeners.get("/a")!.onEvent("Docs/x.txt");
    listeners.get("/a")!.onEvent("Docs/~$x.docx");
    listeners.get("/a")!.onEvent("Docs/download.crdownload");
    advance(LONGEST_WAIT_MS);
    expect(told).toEqual([]);
    advance(OWN_WRITE_MS);
    listeners.get("/a")!.onEvent("Docs/x.txt");
    advance(QUIET_MS);
    expect(told).toEqual(["a"]);
  });

  it("stops watching a folder no longer synced, and runs a folder whose watcher failed", () => {
    const { timers, advance } = fakeTimers();
    const { watchOne, listeners } = fakeWatch();
    const told: string[] = [];
    const w = new FolderWatchers((id) => told.push(id), watchOne, timers);
    w.set([
      { id: "a", path: "/a" },
      { id: "b", path: "/b" },
    ]);
    w.set([{ id: "b", path: "/b" }]);
    expect(listeners.get("/a")!.closed).toBe(true);
    listeners.get("/b")!.onError(new Error("gone"));
    expect(w.watching("b")).toBe(false);
    advance(QUIET_MS);
    expect(told).toEqual(["b"]);
    w.set([{ id: "b", path: "/b" }]);
    expect(w.watching("b")).toBe(true);
  });
});

describe("FolderWatchers: a folder looked over on a timer", () => {
  /** Lets the looks that are underway answer. */
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const found = (text: string, entries = 1) => ({ text, entries });

  it("runs the folder when what is in it changed between two looks", async () => {
    const { timers, advance } = fakeTimers();
    const { watchOne } = fakeWatch();
    let now = "one";
    const told: string[] = [];
    const w = new FolderWatchers((id) => told.push(id), watchOne, timers, undefined, async () => found(now));
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    await settle();
    now = "two";
    advance(SCAN_MS);
    await settle();
    advance(QUIET_MS);
    expect(told).toEqual(["a"]);
  });

  it("does not run the folder while nothing in it changed", async () => {
    const { timers, advance } = fakeTimers();
    const { watchOne } = fakeWatch();
    const told: string[] = [];
    const w = new FolderWatchers((id) => told.push(id), watchOne, timers, undefined, async () => found("same"));
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    for (let i = 0; i < 4; i++) {
      await settle();
      advance(SCAN_MS);
    }
    await settle();
    advance(QUIET_MS);
    expect(told).toEqual([]);
  });

  it("does not look over a folder whose changes the watcher hears", async () => {
    const { timers, advance } = fakeTimers();
    const { watchOne } = fakeWatch();
    let looks = 0;
    const w = new FolderWatchers(() => {}, watchOne, timers, undefined, async () => found(String(looks++)));
    w.set([{ id: "a", path: "/a" }]);
    await settle();
    advance(SCAN_MS * 3);
    expect(looks).toBe(0);
    expect(w.plan("a")).toEqual({ path: "/a", scan: false });
  });

  it("stops looking once the folder is no longer synced", async () => {
    const { timers, advance } = fakeTimers();
    const { watchOne } = fakeWatch();
    let looks = 0;
    const w = new FolderWatchers(() => {}, watchOne, timers, undefined, async () => found(String(looks++)));
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    await settle();
    w.set([]);
    advance(SCAN_MS * 3);
    await settle();
    expect(looks).toBe(1);
  });

  it("moves to the real folder when it becomes reachable", () => {
    const { timers } = fakeTimers();
    const { watchOne, listeners } = fakeWatch();
    const w = new FolderWatchers(() => {}, watchOne, timers, undefined, async () => found("x"));
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    w.set([{ id: "a", path: "/root/a" }]);
    expect(listeners.get("/doc/a")!.closed).toBe(true);
    expect(w.plan("a")).toEqual({ path: "/root/a", scan: false });
  });

  it("looks again SCAN_MS later however long the look took", async () => {
    const { timers, advance } = fakeTimers();
    const { watchOne } = fakeWatch();
    let looks = 0;
    const w = new FolderWatchers(() => {}, watchOne, timers, undefined, async () => {
      looks++;
      advance(10_000);
      return found("same", 8);
    });
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    await settle();
    advance(SCAN_MS);
    await settle();

    expect(looks).toBe(2);
  });

  it("looks over a folder of many entries less often, by how many it holds", async () => {
    const { timers, advance } = fakeTimers();
    const { watchOne } = fakeWatch();
    let looks = 0;
    const w = new FolderWatchers(() => {}, watchOne, timers, undefined, async () => {
      looks++;
      return found("same", SCAN_ENTRIES * 3);
    });
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    await settle();
    advance(SCAN_MS * 3 - 1);
    await settle();
    expect(looks).toBe(1);
    advance(1);
    await settle();

    expect(looks).toBe(2);
  });

  it("keeps what the last look found when a watcher that failed starts again", async () => {
    const { timers, advance } = fakeTimers();
    const { watchOne, listeners } = fakeWatch();
    let now = "one";
    const told: string[] = [];
    const w = new FolderWatchers((id) => told.push(id), watchOne, timers, undefined, async () => found(now));
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    await settle();
    listeners.get("/doc/a")!.onError(new Error("gone"));
    advance(QUIET_MS);
    told.length = 0;
    now = "two";
    w.set([{ id: "a", path: "/doc/a", scan: true }]);
    await settle();
    advance(SCAN_MS);
    await settle();
    advance(QUIET_MS);

    expect(told).toEqual(["a"]);
    expect(w.watching("a")).toBe(true);
  });
});

describe("WakeWatch", () => {
  it("tells a wake when its timer fires far later than set", () => {
    let now = 0;
    let pending: (() => void) | null = null;
    const timers: Timers = {
      set: (fn) => {
        pending = fn;
        return 1;
      },
      clear: () => {
        pending = null;
      },
      now: () => now,
    };
    let woke = 0;
    const w = new WakeWatch(() => woke++, 30_000, timers);
    w.start();
    now = 30_000;
    pending!();
    expect(woke).toBe(0);
    now = 30_000 + 10 * 60_000;
    pending!();
    expect(woke).toBe(1);
    w.stop();
  });
});

describe("watchFolder", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("hears a file written in the folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-watch-"));
    temps.push(dir);
    const heard: (string | null)[] = [];
    const handle = watchFolder(dir, (rel) => heard.push(rel), () => {});
    writeFileSync(join(dir, "a.txt"), "x");
    for (let i = 0; i < 40 && heard.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    handle.close();
    expect(heard).toContain("a.txt");
  });
});
