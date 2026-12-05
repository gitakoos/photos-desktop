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
import { pauseMedia, playOneAtATime } from "./singlePlayback";

type Fake = { paused: boolean; pause: () => void };
const media = (playing: boolean): Fake => {
  const m: Fake = { paused: !playing, pause: () => void (m.paused = true) };
  return m;
};
const rootOf = (items: Fake[]) => {
  const listeners: ((e: Event) => void)[] = [];
  return {
    querySelectorAll: () => items,
    addEventListener: (_: string, fn: (e: Event) => void) => void listeners.push(fn),
    removeEventListener: (_: string, fn: (e: Event) => void) => void listeners.splice(listeners.indexOf(fn), 1),
    fire: (target: Fake) => listeners.forEach((fn) => fn({ target } as unknown as Event)),
  };
};

describe("one video or sound at a time", () => {
  it("pauses every other playing item when one starts", () => {
    const a = media(true);
    const b = media(true);
    const root = rootOf([a, b]);
    playOneAtATime(root as unknown as Document);

    root.fire(b);

    expect(a.paused).toBe(true);
    expect(b.paused).toBe(false);
  });

  it("stops pausing once undone", () => {
    const a = media(true);
    const b = media(true);
    const root = rootOf([a, b]);
    playOneAtATime(root as unknown as Document)();

    root.fire(b);

    expect(a.paused).toBe(false);
  });

  it("pauses everything when nothing is kept", () => {
    const a = media(true);
    const b = media(true);

    pauseMedia(rootOf([a, b]) as unknown as ParentNode);

    expect([a.paused, b.paused]).toEqual([true, true]);
  });
});
