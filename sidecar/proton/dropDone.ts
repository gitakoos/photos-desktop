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

import { join } from "node:path";

import { DROP_DONE_FILE, readSealedOrSetAside, rethrowLocked, storeDir, writeSealedAtomic } from "./store.ts";

/** How long a finished drive drop is remembered: past the host's wait for a listing to show it. */
export const DROP_DONE_FOR_MS = 15 * 60_000;
export const MAX_DROP_DONE = 500;

type Entry = [path: string, uid: string, atMs: number];

/** The photos finished drive drops went up as, by staged path, sealed so a restart still knows them. */
export class DropDone {
  private entries: Entry[] | null = null;

  constructor(private readonly file = () => join(storeDir(), DROP_DONE_FILE)) {}

  private load(now: number): Entry[] {
    if (!this.entries) {
      try {
        const raw = readSealedOrSetAside(this.file());
        const parsed = raw ? JSON.parse(raw.toString("utf8")) : [];
        this.entries = Array.isArray(parsed)
          ? parsed.filter((e): e is Entry => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string" && typeof e[2] === "number")
          : [];
      } catch (e) {
        rethrowLocked(e);
        this.entries = [];
      }
    }
    this.entries = this.entries.filter(([, , at]) => now - at < DROP_DONE_FOR_MS);
    return this.entries;
  }

  note(path: string, uid: string, now = Date.now()): void {
    const entries = this.load(now).filter(([p]) => p !== path);
    entries.push([path, uid, now]);
    while (entries.length > MAX_DROP_DONE) entries.shift();
    this.entries = entries;
    writeSealedAtomic(this.file(), Buffer.from(JSON.stringify(entries), "utf8"));
  }

  uidOf(path: string, now = Date.now()): string | null {
    return this.load(now).find(([p]) => p === path)?.[1] ?? null;
  }

  /** Forgets what was read, for a store that was wiped or changed under it. */
  forget(): void {
    this.entries = null;
  }
}
