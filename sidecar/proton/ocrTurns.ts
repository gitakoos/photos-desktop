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

// Whose turn it is on the text reader: the viewer's reads go first, and the library scan's reads
// wait for them, before they start and between their steps. Neither ever stops the other's read.

export class OcrTimedOut extends Error {
  constructor() {
    super("the text read took too long");
    this.name = "OcrTimedOut";
  }
}

export class OcrTurns {
  private viewerReads = 0;
  private waiting: (() => void)[] = [];
  private scanQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** A viewer read: counted from the moment it is asked for, so a scan read gives way at its next step. */
  viewer<T>(work: () => Promise<T>): Promise<T> {
    this.viewerReads++;
    return work().finally(() => {
      if (--this.viewerReads > 0) return;
      for (const wake of this.waiting.splice(0)) wake();
    });
  }

  /** Resolves once no viewer read is asked for or running. */
  viewerIdle(): Promise<void> {
    return this.viewerReads === 0 ? Promise.resolve() : new Promise((r) => this.waiting.push(r));
  }

  /**
   * A scan read, one at a time. `turn` is called between its steps: it waits while the viewer reads
   * and throws `OcrTimedOut` once the read's own working time passes `budgetMs`; the time spent
   * waiting for the viewer is not counted.
   */
  scan<T>(work: (turn: () => Promise<void>) => Promise<T>, budgetMs: number): Promise<T> {
    const run = this.scanQueue.then(async () => {
      await this.viewerIdle();
      let spent = 0;
      let since = this.now();
      const turn = async () => {
        spent += this.now() - since;
        if (spent > budgetMs) throw new OcrTimedOut();
        await this.viewerIdle();
        since = this.now();
      };
      return work(turn);
    });
    this.scanQueue = run.catch(() => {});
    return run;
  }
}
