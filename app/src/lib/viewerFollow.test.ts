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

import { followOpenPhoto } from "./viewerFollow";

const list = (...uids: string[]) => uids.map((uid) => ({ uid }));

describe("followOpenPhoto", () => {
  it("follows the open photo when a refreshed list puts another photo at its index", () => {
    expect(followOpenPhoto({ uid: "b", idx: 1 }, 1, list("x", "a", "b"))).toEqual({ idx: 2, open: { uid: "b", idx: 2 } });
  });

  it("follows the open photo when the list moves it towards the start", () => {
    expect(followOpenPhoto({ uid: "c", idx: 2 }, 2, list("c", "a", "b"))).toEqual({ idx: 0, open: { uid: "c", idx: 0 } });
  });

  it("keeps the index when the photo is still at it", () => {
    expect(followOpenPhoto({ uid: "b", idx: 1 }, 1, list("a", "b", "c"))).toEqual({ idx: 1, open: { uid: "b", idx: 1 } });
  });

  it("takes the photo at an index that was changed on purpose since the last commit", () => {
    expect(followOpenPhoto({ uid: "a", idx: 0 }, 2, list("a", "b", "c"))).toEqual({ idx: 2, open: { uid: "c", idx: 2 } });
  });

  it("keeps waiting for the open photo while the list is without it", () => {
    expect(followOpenPhoto({ uid: "gone", idx: 1 }, 1, list("a", "c"))).toEqual({ idx: 1, open: { uid: "gone", idx: 1 } });
  });

  it("stays in range while the list is shorter than the index of the photo it waits for", () => {
    expect(followOpenPhoto({ uid: "dj", idx: 1 }, 1, list("dv"))).toEqual({ idx: 0, open: { uid: "dj", idx: 0 } });
  });

  it("goes back to the open photo when the list has it again", () => {
    expect(followOpenPhoto({ uid: "dj", idx: 0 }, 0, list("dv", "dj", "dp", "x"))).toEqual({ idx: 1, open: { uid: "dj", idx: 1 } });
  });

  it("closes the viewer when its list is empty", () => {
    expect(followOpenPhoto({ uid: "a", idx: 0 }, 0, list())).toEqual({ idx: null, open: null });
  });

  it("keeps a closed viewer closed", () => {
    expect(followOpenPhoto({ uid: "a", idx: 0 }, null, list("b", "a"))).toEqual({ idx: null, open: null });
  });

  it("takes the photo at the index when a photo is first opened", () => {
    expect(followOpenPhoto(null, 0, list("b", "a"))).toEqual({ idx: 0, open: { uid: "b", idx: 0 } });
  });
});
