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
import { closestTo } from "./eventTarget";

/** A stand-in for an element: `closest` answers with the match it was made with. */
const element = (match: object | null) => ({ closest: (selector: string) => (selector === "textarea" ? match : null) }) as unknown as EventTarget;

describe("closestTo", () => {
  it("finds the matching element above the target", () => {
    const field = { tag: "textarea" };
    expect(closestTo(element(field), "textarea")).toBe(field);
  });

  it("finds nothing above an element when nothing matches", () => {
    expect(closestTo(element(null), "textarea")).toBeNull();
  });

  it("finds nothing for a target that is no element, such as the document", () => {
    expect(closestTo({ nodeType: 9 } as unknown as EventTarget, "textarea")).toBeNull();
  });

  it("finds nothing for no target", () => {
    expect(closestTo(null, "textarea")).toBeNull();
  });
});
