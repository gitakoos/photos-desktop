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
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { DROP_DONE_FOR_MS, DropDone } from "./dropDone.ts";
import { initStore, setDataKey } from "./store.ts";

describe("the photos finished drive drops went up as", () => {
  beforeEach(() => {
    setDataKey(randomBytes(32));
    initStore(mkdtempSync(join(tmpdir(), "pfp-drop-done-")));
  });

  it("are known after a restart for a while, then forgotten", () => {
    const at = Date.UTC(2026, 11, 6, 12, 0, 0);
    new DropDone().note("/drop/a/IMG.jpg", "vol~new", at);

    const restarted = new DropDone();

    expect(restarted.uidOf("/drop/a/IMG.jpg", at + 60_000)).toBe("vol~new");
    expect(restarted.uidOf("/drop/b/other.jpg", at + 60_000)).toBeNull();
    expect(new DropDone().uidOf("/drop/a/IMG.jpg", at + DROP_DONE_FOR_MS)).toBeNull();
  });
});
