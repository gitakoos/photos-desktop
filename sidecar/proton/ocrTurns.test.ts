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

import { describe, expect, it } from "vitest";

import { OcrTimedOut, OcrTurns } from "./ocrTurns.ts";

/** A promise the test settles, and whether it has. */
function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((r) => (open = r));
  return { opened, open };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the turns on the text reader", () => {
  it("lets a viewer read finish with its own answer while a scan read waits for it", async () => {
    const turns = new OcrTurns();
    const viewing = gate();
    const order: string[] = [];
    const viewer = turns.viewer(async () => {
      await viewing.opened;
      order.push("viewer");
      return "words";
    });
    const scan = turns.scan(async () => {
      order.push("scan");
      return ["tofu"];
    }, 1_000);
    await tick();
    expect(order).toEqual([]);
    viewing.open();
    expect(await viewer).toBe("words");
    expect(await scan).toEqual(["tofu"]);
    expect(order).toEqual(["viewer", "scan"]);
  });

  it("pauses a scan read at its next step for a viewer read asked for meanwhile", async () => {
    const turns = new OcrTurns();
    const step = gate();
    const viewing = gate();
    const order: string[] = [];
    const scan = turns.scan(async (turn) => {
      order.push("detect");
      await step.opened;
      await turn();
      order.push("read");
    }, 1_000);
    await tick();
    const viewer = turns.viewer(async () => {
      await viewing.opened;
      order.push("viewer");
    });
    step.open();
    await tick();
    expect(order).toEqual(["detect"]);
    viewing.open();
    await viewer;
    await scan;
    expect(order).toEqual(["detect", "viewer", "read"]);
  });

  it("never stops a viewer read: a scan read running beside it changes nothing in its answer", async () => {
    const turns = new OcrTurns();
    const scan = turns.scan(async () => {
      await tick();
      return [];
    }, 1_000);
    const answers = await Promise.all([turns.viewer(async () => "first"), turns.viewer(async () => "second")]);
    await scan;
    expect(answers).toEqual(["first", "second"]);
  });

  it("runs scan reads one at a time", async () => {
    const turns = new OcrTurns();
    const first = gate();
    const order: string[] = [];
    const a = turns.scan(async () => {
      await first.opened;
      order.push("a");
    }, 1_000);
    const b = turns.scan(async () => {
      order.push("b");
    }, 1_000);
    await tick();
    expect(order).toEqual([]);
    first.open();
    await Promise.all([a, b]);
    expect(order).toEqual(["a", "b"]);
  });

  it("gives up on a scan read past its own working time", async () => {
    let now = 0;
    const turns = new OcrTurns(() => now);
    const scan = turns.scan(async (turn) => {
      now += 61_000;
      await turn();
    }, 60_000);
    await expect(scan).rejects.toBeInstanceOf(OcrTimedOut);
  });

  it("does not count the time a scan read waits for the viewer", async () => {
    let now = 0;
    const turns = new OcrTurns(() => now);
    const viewing = gate();
    const step = gate();
    const scan = turns.scan(async (turn) => {
      now += 30_000;
      await step.opened;
      await turn();
      now += 20_000;
      await turn();
      return "done";
    }, 60_000);
    await tick();
    const viewer = turns.viewer(async () => {
      await viewing.opened;
    });
    step.open();
    await tick();
    now += 600_000;
    viewing.open();
    await viewer;
    expect(await scan).toBe("done");
  });
});
