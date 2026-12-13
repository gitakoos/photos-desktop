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

import { describe, it, expect, vi } from "vitest";

vi.mock("./rpc", () => ({ rpc: vi.fn() }));
vi.mock("./lightboxSignal", () => ({ isLightboxOpen: () => false }));

import { rpc } from "./rpc";
import {
  afterStreamFailed,
  cachedThumbnail,
  connectThumbServer,
  forgetThumb,
  HELD_THUMBS_MAX,
  heldThumbCount,
  heldThumbUrl,
  keepThumb,
  previewVersion,
  previewsKept,
  putThumbnail,
  THUMB_MISS_TTL_MS,
  thumbCacheSize,
  thumbKnownMissing,
  thumbMissed,
  thumbUrlAt,
} from "./thumbStore";

describe("the grid's thumbnail cache", () => {
  it("keeps thousands of small thumbnails, which a count cap of 500 threw away", () => {
    for (let i = 0; i < 3000; i++) putThumbnail(`small-${i}`, "x".repeat(4 * 1024));
    expect(thumbCacheSize()).toBeGreaterThanOrEqual(3000);
    expect(cachedThumbnail("small-0")).toBeDefined();
  });

  it("stays within its size, throwing out the least recently used first", () => {
    const large = "y".repeat(1024 * 1024); // 1 MB each: far past the budget at 100
    for (let i = 0; i < 100; i++) putThumbnail(`large-${i}`, large);
    // Touched last, so kept.
    expect(cachedThumbnail("large-99")).toBe(large);
    // The oldest went first, the small ones above included.
    expect(cachedThumbnail("small-0")).toBeUndefined();
    expect(cachedThumbnail("large-0")).toBeUndefined();
    expect(thumbCacheSize()).toBeLessThanOrEqual(49);
  });
});

describe("a streamed video that failed", () => {
  it("goes straight to the whole file when the sidecar refused it for good", async () => {
    vi.mocked(rpc).mockResolvedValueOnce(true);
    expect(await afterStreamFailed("u", 0, 2)).toBe("whole");
    expect(rpc).toHaveBeenLastCalledWith("videoNotStreamable", { uid: "u" });
  });

  it("is opened again after a passing failure, until the retries run out", async () => {
    vi.mocked(rpc).mockClear();
    vi.mocked(rpc).mockResolvedValueOnce(false);
    expect(await afterStreamFailed("u", 1, 2)).toBe("again");
    vi.mocked(rpc).mockRejectedValueOnce(new Error("channel"));
    expect(await afterStreamFailed("u", 1, 2)).toBe("again");
    expect(await afterStreamFailed("u", 2, 2)).toBe("whole");
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});

describe("a picture the sidecar made of a photo Drive keeps no preview of", () => {
  it("makes that photo's grid URL ask again, and no other photo's", () => {
    previewsKept(["kept-a"]);

    expect(previewVersion("kept-a")).toBe(1);
    expect(previewVersion("other")).toBe(0);
    expect(thumbUrlAt("http://127.0.0.1:1/t/tok/", "kept-a", 0, 1)).toBe("http://127.0.0.1:1/t/tok/kept-a?v=1");
    expect(thumbUrlAt("http://127.0.0.1:1/t/tok/", "other", 0, 0)).toBe("http://127.0.0.1:1/t/tok/other");
  });

  it("keeps a failed tile's retry in the URL beside it", () => {
    expect(thumbUrlAt("http://127.0.0.1:1/t/tok/", "u", 2, 3)).toBe("http://127.0.0.1:1/t/tok/u?a=2&v=3");
  });

  it("drops the remembered answer that the photo had no thumbnail, and only that", () => {
    putThumbnail("none-yet", null);
    putThumbnail("has-one", "data:image/jpeg;base64,AA==");

    previewsKept(["none-yet", "has-one"]);

    expect(cachedThumbnail("none-yet")).toBeUndefined();
    expect(cachedThumbnail("has-one")).toBe("data:image/jpeg;base64,AA==");
  });
});

describe("a picture the server had none of", () => {
  const url = "http://127.0.0.1:1/t/token/miss~one";

  it("is not asked for again soon after", () => {
    thumbMissed(url, 1_000);
    expect(thumbKnownMissing(url, 1_000 + THUMB_MISS_TTL_MS - 1)).toBe(true);
  });

  it("is asked for again once the wait is over", () => {
    thumbMissed(url, 1_000);
    expect(thumbKnownMissing(url, 1_000 + THUMB_MISS_TTL_MS)).toBe(false);
  });

  it("is asked for again once the sidecar keeps a picture of it", () => {
    thumbMissed(url, 1_000);
    previewsKept(["miss~one"]);
    expect(thumbKnownMissing(url, 1_001)).toBe(false);
  });

  it("is the same picture whatever retry asked for it", () => {
    thumbMissed("http://127.0.0.1:1/t/token/retry~one?a=3", 1_000);
    expect(thumbKnownMissing("http://127.0.0.1:1/t/token/retry~one", 1_001)).toBe(true);
    expect(thumbKnownMissing("http://127.0.0.1:1/t/token/retry~one?a=1", 1_001)).toBe(true);
  });

  it("is asked for again in a newer version the sidecar made", () => {
    thumbMissed("http://127.0.0.1:1/t/token/versioned~one?a=3&v=1", 1_000);
    expect(thumbKnownMissing("http://127.0.0.1:1/t/token/versioned~one?v=1", 1_001)).toBe(true);
    expect(thumbKnownMissing("http://127.0.0.1:1/t/token/versioned~one?v=2", 1_001)).toBe(false);
  });

  it("leaves other pictures alone", () => {
    expect(thumbKnownMissing("http://127.0.0.1:1/t/token/never~asked", 1_000)).toBe(false);
  });
});

describe("a served tile drawn again", () => {
  const base = "http://127.0.0.1:1/t/tok/";

  it("finds the URL it was loaded from, retry included", () => {
    keepThumb(base, "again~one", 0, base + "again~one?a=2");
    expect(heldThumbUrl(base, "again~one", 0)).toBe(base + "again~one?a=2");
  });

  it("finds nothing for a photo never drawn", () => {
    expect(heldThumbUrl(base, "never~drawn", 0)).toBeNull();
  });

  it("finds nothing once the sidecar made a newer picture of it", () => {
    keepThumb(base, "newer~one", 0, base + "newer~one");
    expect(heldThumbUrl(base, "newer~one", 1)).toBeNull();
  });

  it("finds nothing on a server with another token", () => {
    keepThumb(base, "token~one", 0, base + "token~one");
    expect(heldThumbUrl("http://127.0.0.1:1/t/other/", "token~one", 0)).toBeNull();
  });

  it("finds nothing after it failed to draw", () => {
    keepThumb(base, "failed~one", 0, base + "failed~one");
    forgetThumb("failed~one");
    expect(heldThumbUrl(base, "failed~one", 0)).toBeNull();
  });

  it("keeps the webview's copy alive with an image of the same URL", () => {
    const made: { src: string }[] = [];
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        constructor() {
          made.push(this);
        }
      },
    );
    keepThumb(base, "alive~one", 0, base + "alive~one");
    keepThumb(base, "alive~one", 0, base + "alive~one");
    vi.unstubAllGlobals();
    expect(made.map((image) => image.src)).toEqual([base + "alive~one"]);
  });

  it("holds at most its bound, dropping the tile drawn longest ago", () => {
    keepThumb(base, "first~drawn", 0, base + "first~drawn");
    keepThumb(base, "redrawn~one", 0, base + "redrawn~one");
    for (let i = 0; i < HELD_THUMBS_MAX - 1; i++) keepThumb(base, `fill-${i}`, 0, base + `fill-${i}`);
    keepThumb(base, "redrawn~one", 0, base + "redrawn~one");
    keepThumb(base, "last~drawn", 0, base + "last~drawn");

    expect(heldThumbCount()).toBe(HELD_THUMBS_MAX);
    expect(heldThumbUrl(base, "first~drawn", 0)).toBeNull();
    expect(heldThumbUrl(base, "redrawn~one", 0)).toBe(base + "redrawn~one");
    expect(heldThumbUrl(base, "last~drawn", 0)).toBe(base + "last~drawn");
  });

  it("is let go when the server mints a new token at unlock", async () => {
    vi.mocked(rpc).mockResolvedValueOnce({ base });
    await connectThumbServer();
    keepThumb(base, "locked~one", 0, base + "locked~one");
    vi.mocked(rpc).mockResolvedValueOnce({ base: "http://127.0.0.1:1/t/fresh/" });

    await connectThumbServer();

    expect(heldThumbCount()).toBe(0);
  });
});
