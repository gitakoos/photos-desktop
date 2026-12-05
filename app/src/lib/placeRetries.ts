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

/** How long the map waits before asking again about photos whose files are still being read. */
export const PENDING_RETRY_MS = 15_000;
/** The longest such wait, reached while the reads make no headway. */
export const PENDING_RETRY_MAX_MS = 2 * 60_000;
/** The wait after a round that failed, doubled for each failed round in a row. */
export const FAILED_RETRY_MS = 30_000;
/** The longest wait between failed rounds. */
export const FAILED_RETRY_MAX_MS = 10 * 60_000;
/** Rounds a photo is asked about again before it is left until the next start. */
export const MAX_RETRY_ROUNDS = 6;

/** The wait before asking again: by failed rounds in a row, or else by rounds in which no pending file got done. */
export function retryDelay(failedRounds: number, idleRounds = 0): number {
  if (failedRounds > 0) return Math.min(FAILED_RETRY_MAX_MS, FAILED_RETRY_MS * 2 ** (failedRounds - 1));
  return Math.min(PENDING_RETRY_MAX_MS, PENDING_RETRY_MS * 2 ** Math.max(0, idleRounds));
}

/** The photos the map asks about again, handed to `release` together after one wait at a time, never in a tight loop. */
export class PlaceRetries {
  private readonly again = new Set<string>();
  private readonly rounds = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private failedRounds = 0;
  private idleRounds = 0;
  private lastPending = Number.POSITIVE_INFINITY;

  constructor(private readonly release: (uids: string[]) => void) {}

  /** After a round: the photos still being read, and those whose request failed. */
  settle(pending: string[], failed: string[]): void {
    this.failedRounds = failed.length > 0 ? this.failedRounds + 1 : 0;
    this.idleRounds = pending.length > 0 && pending.length >= this.lastPending ? this.idleRounds + 1 : 0;
    this.lastPending = pending.length;
    for (const uid of [...pending, ...failed]) {
      const round = (this.rounds.get(uid) ?? 0) + 1;
      this.rounds.set(uid, round);
      if (round <= MAX_RETRY_ROUNDS) this.again.add(uid);
    }
    this.schedule();
  }

  /** Holds the photos waiting while the map is not shown. */
  pause(): void {
    this.paused = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Asks about the photos waiting again once the map is shown. */
  resume(): void {
    this.paused = false;
    this.schedule();
  }

  private schedule(): void {
    if (this.paused || this.again.size === 0 || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const uids = [...this.again];
      this.again.clear();
      this.release(uids);
    }, retryDelay(this.failedRounds, this.idleRounds));
  }

  /** Drops the wait and what was waiting, for a view that is gone. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.again.clear();
  }
}
