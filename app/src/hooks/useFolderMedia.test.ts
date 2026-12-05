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

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

type Media = typeof import("./useFolderMedia");
let media: Media;

const PATH = "C:\Photos\IMG_1.jpg";

async function picture(path: string): Promise<string | null> {
  const got = new Promise<string | null>((resolve) => media.requestThumbnail(path, resolve));
  await vi.runAllTimersAsync();
  return got;
}

beforeEach(async () => {
  vi.useFakeTimers();
  invoke.mockReset();
  vi.resetModules();
  media = await import("./useFolderMedia");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a folder tile's picture", () => {
  it("is read from the file once and then kept", async () => {
    invoke.mockResolvedValueOnce(["data:old"]);

    expect(await picture(PATH)).toBe("data:old");
    expect(await picture(PATH)).toBe("data:old");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("is read again after the file is written over", async () => {
    invoke.mockResolvedValueOnce(["data:old"]).mockResolvedValueOnce(["data:new"]);
    await picture(PATH);

    media.forgetThumbnail("c:\photos\img_1.JPG");

    expect(await picture(PATH)).toBe("data:new");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("of another file stays kept when one is written over", async () => {
    invoke.mockResolvedValueOnce(["data:other"]);
    await picture("C:\Photos\IMG_2.jpg");

    media.forgetThumbnail(PATH);

    expect(await picture("C:\Photos\IMG_2.jpg")).toBe("data:other");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
