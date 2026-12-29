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
import { dialogKeyAction } from "./dialogKeys";

describe("a modal dialog's capture-phase keys", () => {
  it("stops a background shortcut whose focus is outside the dialog panel", () => {
    expect(dialogKeyAction("f", false, false, true)).toBe("stop");
  });

  it("lets an open menu own Escape", () => {
    expect(dialogKeyAction("Escape", false, true, true)).toBe("allow");
  });

  it("lets keys inside the panel continue and closes Escape when allowed", () => {
    expect(dialogKeyAction("f", true, false, true)).toBe("allow");
    expect(dialogKeyAction("Escape", true, false, true)).toBe("close");
  });

  it("stops Escape while the dialog is not allowed to close", () => {
    expect(dialogKeyAction("Escape", true, false, false)).toBe("stop");
  });
});
