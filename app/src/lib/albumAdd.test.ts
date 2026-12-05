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

import { albumAddMessage } from "./albumAdd";

const t = (key: string, vars?: Record<string, string | number>) => `${key} ${JSON.stringify(vars ?? {})}`;
const tn = (key: string, n: number) => `${key} ${n}`;

describe("the toast after an add to album", () => {
  it("counts the photos that went in", () => {
    expect(albumAddMessage([{ ok: true }, { ok: true }], t, tn)).toBe("albums.added 2");
  });

  it("says a photo the album already held is already in it, not failed", () => {
    expect(albumAddMessage([{ ok: false, already: true }], t, tn)).toBe("albums.alreadyIn 1");
  });

  it("counts only the new photos when some were already in the album", () => {
    expect(albumAddMessage([{ ok: true }, { ok: false, already: true }], t, tn)).toBe("albums.added 1");
  });

  it("reports the failures, leaving out the photos already in the album", () => {
    expect(albumAddMessage([{ ok: true }, { ok: false }, { ok: false, already: true }], t, tn)).toBe(
      'albums.addPartial {"ok":1,"failed":1}',
    );
  });

  it("says nothing was added for an empty answer", () => {
    expect(albumAddMessage([], t, tn)).toBe("albums.added 0");
  });
});
