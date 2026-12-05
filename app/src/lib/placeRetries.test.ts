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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceRetries, retryDelay } from "./placeRetries";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the wait before the map asks again", () => {
  it("is short for files still being read", () => {
    expect(retryDelay(0)).toBe(15_000);
  });

  it("doubles while those reads make no headway, up to two minutes", () => {
    expect(retryDelay(0, 1)).toBe(30_000);
    expect(retryDelay(0, 2)).toBe(60_000);
    expect(retryDelay(0, 6)).toBe(120_000);
  });

  it("doubles with each failed round in a row, up to ten minutes", () => {
    expect(retryDelay(1)).toBe(30_000);
    expect(retryDelay(2)).toBe(60_000);
    expect(retryDelay(3)).toBe(120_000);
    expect(retryDelay(9)).toBe(600_000);
  });
});

describe("photos asked about again", () => {
  it("are let go after the wait, never at once", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.settle(["a"], []);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(14_999);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledWith(["a"]);
  });

  it("include every photo of a failed round, after the longer wait", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.settle([], ["a", "b"]);
    vi.advanceTimersByTime(15_000);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(release).toHaveBeenCalledWith(["a", "b"]);
  });

  it("wait longer after a second failed round in a row", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.settle([], ["a"]);
    vi.advanceTimersByTime(30_000);
    retries.settle([], ["a"]);
    vi.advanceTimersByTime(59_999);
    expect(release).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("join a wait already under way rather than start another", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.settle(["a"], []);
    vi.advanceTimersByTime(10_000);
    retries.settle(["b"], []);
    vi.advanceTimersByTime(5_000);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(["a", "b"]);
  });

  it("wait longer while no file still being read gets done, and short again once one does", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.settle(["a", "b"], []);
    vi.advanceTimersByTime(15_000);
    retries.settle(["a", "b"], []);
    vi.advanceTimersByTime(29_999);
    expect(release).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(2);
    retries.settle(["b"], []);
    vi.advanceTimersByTime(15_000);
    expect(release).toHaveBeenCalledTimes(3);
  });

  it("start no wait after a round with nothing left", () => {
    const release = vi.fn();
    new PlaceRetries(release).settle([], []);
    vi.advanceTimersByTime(3_600_000);
    expect(release).not.toHaveBeenCalled();
  });

  it("wait while the map is not shown, and are let go once it is", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.pause();
    retries.settle(["a"], []);
    vi.advanceTimersByTime(3_600_000);
    expect(release).not.toHaveBeenCalled();
    retries.resume();
    vi.advanceTimersByTime(15_000);
    expect(release).toHaveBeenCalledWith(["a"]);
  });

  it("stop the wait under way when the map is put away", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.settle(["a"], []);
    retries.pause();
    vi.advanceTimersByTime(3_600_000);
    expect(release).not.toHaveBeenCalled();
  });

  it("leave a photo until the next start after six rounds", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    const round = () => {
      retries.settle([], ["a"]);
      vi.advanceTimersByTime(600_000);
    };
    round();
    round();
    round();
    round();
    round();
    round();
    expect(release).toHaveBeenCalledTimes(6);
    round();
    expect(release).toHaveBeenCalledTimes(6);
  });

  it("are dropped when the view goes", () => {
    const release = vi.fn();
    const retries = new PlaceRetries(release);
    retries.settle(["a"], []);
    retries.stop();
    vi.advanceTimersByTime(3_600_000);
    expect(release).not.toHaveBeenCalled();
  });
});
