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
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@protontech/drive-sdk/dist/protonDrivePhotosClient.js", () => ({ ProtonDrivePhotosClient: class {} }));
vi.mock("./store.ts", async (importOriginal) => {
  const store = await importOriginal<typeof import("./store.ts")>();
  return { ...store, thumbGet: vi.fn(store.thumbGet) };
});

import { ThumbnailType } from "@protontech/drive-sdk";
import { ProtonSession } from "./session.ts";
import { initStore, setDataKey, thumbGet, thumbHas, thumbPut } from "./store.ts";

describe("warming thumbnails", () => {
  it("counts the cached ones by their files and fetches only a couple of the rest", async () => {
    setDataKey(randomBytes(32));
    initStore(mkdtempSync(join(tmpdir(), "pfp-warm-")));
    thumbPut("a", ThumbnailType.Type1, Buffer.from("cached"));
    const asked: string[][] = [];
    const session = new ProtonSession();
    (session as any).photos = {
      async *iterateThumbnails(uids: string[]) {
        asked.push(uids);
        for (const nodeUid of uids) yield { nodeUid, ok: nodeUid === "b", thumbnail: new Uint8Array([1]) };
      },
    };

    expect(await session.warmThumbnails(["a", "b", "c", "d"])).toEqual({ ready: 2 });
    expect(asked).toEqual([["b", "c"]]);
    expect(vi.mocked(thumbGet).mock.calls.some(([uid]) => uid === "a")).toBe(false);
    expect(thumbHas("b", ThumbnailType.Type1)).toBe(true);
    expect(thumbHas("c", ThumbnailType.Type1)).toBe(false);
  });
});
