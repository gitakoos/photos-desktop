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

// What tells a synced folder to run: a change on the disk, seen by the system's own watcher of
// the whole folder (ReadDirectoryChangesW on Windows, inotify on Linux, through Node's recursive
// watch), told once things have been quiet for a moment; for a folder whose changes raise no
// event where it is watched, a look over it on a short timer; and the computer waking up, seen
// as a timer that fired far later than it was set for.

import { watch } from "node:fs";
import { sep } from "node:path";

import { builtInSkip } from "./syncIgnore.ts";

export type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  now: () => number;
};

const realTimers: Timers = {
  set: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/** Fires once things have been quiet for `quietMs`, and at the latest `maxMs` after the first poke. */
export class Debouncer {
  private timer: unknown = null;
  private firstAt = 0;

  constructor(
    private readonly fire: () => void,
    private readonly quietMs: number,
    private readonly maxMs: number,
    private readonly timers: Timers = realTimers,
  ) {}

  poke(): void {
    const now = this.timers.now();
    if (this.timer === null) this.firstAt = now;
    else this.timers.clear(this.timer);
    const wait = Math.max(0, Math.min(this.quietMs, this.firstAt + this.maxMs - now));
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.fire();
    }, wait);
  }

  cancel(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }
}

/** Watches one folder and everything in it; `onEvent` gets the path changed, "/"-separated, when the system names it. */
export type WatchFolder = (path: string, onEvent: (rel: string | null) => void, onError: (e: unknown) => void) => { close: () => void };

export const watchFolder: WatchFolder = (path, onEvent, onError) => {
  const watcher = watch(path, { recursive: true, persistent: false }, (_type, name) => onEvent(name ? String(name).split(sep).join("/") : null));
  watcher.on("error", onError);
  return { close: () => watcher.close() };
};

/** How long after this app wrote a path itself the disk's word about it is not taken for a change. */
export const OWN_WRITE_MS = 4000;
export const QUIET_MS = 2000;
export const LONGEST_WAIT_MS = 15_000;
/** How often a folder whose changes raise no event is looked over. */
export const SCAN_MS = 30_000;
/** A folder holding more entries than this is looked over once more SCAN_MS apart for each such share. */
export const SCAN_ENTRIES = 10_000;

/**
 * What a look over a folder found: a text that differs whenever a file or folder there changed,
 * and how many entries it read; null when it could not look.
 */
export type FolderSignature = (path: string) => Promise<{ text: string; entries: number } | null>;

/** How long to wait before the next look: by how much a look reads, never by how long it took, which other work stretches. */
export const scanWaitMs = (entries: number): number => SCAN_MS * Math.max(1, Math.ceil(entries / SCAN_ENTRIES));

type Watched = {
  path: string;
  scan: boolean;
  handle: { close: () => void } | null;
  debounce: Debouncer;
  own: Map<string, number>;
  scanTimer: unknown;
  /** What the last look found; undefined before the first. */
  seen: string | undefined;
  /** How many entries the last look read. */
  entries: number;
};

/** The watchers of every synced folder: each tells `onChange` its id once its folder has settled. */
export class FolderWatchers {
  private readonly watched = new Map<string, Watched>();

  constructor(
    private readonly onChange: (id: string) => void,
    private readonly watchOne: WatchFolder = watchFolder,
    private readonly timers: Timers = realTimers,
    private readonly log?: (line: string) => void,
    private readonly signature?: FolderSignature,
  ) {}

  /**
   * Watches exactly these folders: new ones start, gone ones stop, a watcher that failed starts
   * again. One with `scan` is also looked over every SCAN_MS, and runs when what is there changed.
   */
  set(folders: readonly { id: string; path: string; scan?: boolean }[]): void {
    const keep = new Set(folders.map((f) => f.id));
    for (const [id, w] of this.watched) {
      if (!keep.has(id)) {
        this.drop(id, w);
      }
    }
    for (const f of folders) {
      const now = this.watched.get(f.id);
      if (now && now.path === f.path && now.scan === !!f.scan) {
        // A watcher that failed starts again; the looks go on, so a change since the last one is not lost.
        if (!now.handle) this.listen(now);
        continue;
      }
      if (now) this.drop(f.id, now);
      this.start(f.id, f.path, !!f.scan);
    }
  }

  /** This app is about to write `rel` in the folder: the change it makes is not one to run for. */
  ownWrite(id: string, rel: string): void {
    const w = this.watched.get(id);
    if (w) w.own.set(rel.toLowerCase(), this.timers.now() + OWN_WRITE_MS);
  }

  closeAll(): void {
    for (const [id, w] of this.watched) this.drop(id, w);
  }

  watching(id: string): boolean {
    return !!this.watched.get(id)?.handle;
  }

  /** Where the folder is watched, and whether it is looked over on the timer too. */
  plan(id: string): { path: string; scan: boolean } | null {
    const w = this.watched.get(id);
    return w ? { path: w.path, scan: w.scan } : null;
  }

  private start(id: string, path: string, scan: boolean): void {
    const w: Watched = {
      path,
      scan,
      handle: null,
      debounce: new Debouncer(() => this.onChange(id), QUIET_MS, LONGEST_WAIT_MS, this.timers),
      own: new Map(),
      scanTimer: null,
      seen: undefined,
      entries: 0,
    };
    this.watched.set(id, w);
    if (scan && this.signature) this.look(id, w);
    this.listen(w);
  }

  private listen(w: Watched): void {
    const path = w.path;
    try {
      w.handle = this.watchOne(
        path,
        (rel) => this.event(w, rel),
        () => {
          w.handle?.close();
          w.handle = null;
          this.log?.("[computer-sync] a folder watcher stopped\n");
          w.debounce.poke();
        },
      );
    } catch {
      this.log?.("[computer-sync] a folder could not be watched\n");
    }
  }

  private event(w: Watched, rel: string | null): void {
    if (rel) {
      const name = rel.slice(rel.lastIndexOf("/") + 1);
      if (builtInSkip(name, "file")) return;
      const until = w.own.get(rel.toLowerCase());
      const now = this.timers.now();
      if (until !== undefined) {
        if (until >= now) return;
        w.own.delete(rel.toLowerCase());
      }
    }
    w.debounce.poke();
  }

  /** Looks over the folder now and again every SCAN_MS, for as long as it is watched this way. */
  private look(id: string, w: Watched): void {
    void this.signature!(w.path)
      .catch(() => null)
      .then((found) => {
        if (this.watched.get(id) !== w) return;
        if (found !== null) {
          if (w.seen !== undefined && found.text !== w.seen) w.debounce.poke();
          w.seen = found.text;
          w.entries = found.entries;
        }
        w.scanTimer = this.timers.set(() => {
          w.scanTimer = null;
          if (this.watched.get(id) === w) this.look(id, w);
        }, scanWaitMs(w.entries));
      });
  }

  private drop(id: string, w: Watched): void {
    w.debounce.cancel();
    if (w.scanTimer !== null) this.timers.clear(w.scanTimer);
    w.scanTimer = null;
    try {
      w.handle?.close();
    } catch {
      /* already closed */
    }
    this.watched.delete(id);
  }
}

/** Tells `onWake` when a timer of `tickMs` fired much later than set: the computer slept in between. */
export class WakeWatch {
  private timer: unknown = null;
  private last = 0;

  constructor(
    private readonly onWake: () => void,
    private readonly tickMs = 30_000,
    private readonly timers: Timers = realTimers,
  ) {}

  start(): void {
    if (this.timer !== null) return;
    this.last = this.timers.now();
    this.schedule();
  }

  stop(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.timer = this.timers.set(() => {
      const now = this.timers.now();
      const late = now - this.last > this.tickMs * 3;
      this.last = now;
      this.schedule();
      if (late) this.onWake();
    }, this.tickMs);
  }
}
