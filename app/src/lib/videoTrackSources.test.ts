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

import { afterEach, describe, expect, it, vi } from "vitest";
import { probedLength, probedTracks } from "./videoTrackSources";

type Ask = Parameters<typeof probedTracks>[3];

const asking = (answers: unknown[]) => {
  const calls: unknown[] = [];
  const methods: string[] = [];
  const ask = (async (method: string, params: unknown) => {
    methods.push(method);
    calls.push(params);
    return answers.shift();
  }) as unknown as NonNullable<Ask>;
  return { ask, calls, methods };
};

describe("a video's tracks read in the background", () => {
  afterEach(() => vi.useRealTimers());

  it("answers at once when the sidecar already has them", async () => {
    const { ask, calls } = asking([[{ codec_type: "audio" }]]);
    const streams = await probedTracks("u1", () => true, new AbortController().signal, ask);
    expect(streams).toEqual([{ codec_type: "audio" }]);
    expect(calls).toEqual([{ uid: "u1", shared: true }]);
  });

  it("asks again while the sidecar is still reading", async () => {
    vi.useFakeTimers();
    const { ask, calls } = asking(["pending", "pending", null]);
    const read = probedTracks("u2", () => false, new AbortController().signal, ask);
    await vi.advanceTimersByTimeAsync(1400);
    await expect(read).resolves.toBeNull();
    expect(calls.length).toBe(3);
  });

  it("stops asking once the viewer lets go", async () => {
    vi.useFakeTimers();
    const { ask, calls } = asking(["pending", "pending"]);
    const gone = new AbortController();
    const read = probedTracks("u3", () => true, gone.signal, ask);
    await vi.advanceTimersByTimeAsync(100);
    gone.abort(new Error("closed"));
    await expect(read).rejects.toThrow("closed");
    expect(calls.length).toBe(1);
  });
});

describe("a Drive video's length read from its file", () => {
  afterEach(() => vi.useRealTimers());

  it("asks the sidecar for the file's own length through the conversion's download", async () => {
    const { ask, calls, methods } = asking([2453.984]);
    await expect(probedLength("u4", new AbortController().signal, ask)).resolves.toBe(2453.984);
    expect(methods).toEqual(["videoLength"]);
    expect(calls).toEqual([{ uid: "u4", shared: false }]);
  });

  it("waits while the sidecar reads it, and gives null when the file says nothing", async () => {
    vi.useFakeTimers();
    const { ask, calls } = asking(["pending", null]);
    const read = probedLength("u5", new AbortController().signal, ask);
    await vi.advanceTimersByTimeAsync(700);
    await expect(read).resolves.toBeNull();
    expect(calls.length).toBe(2);
  });
});
