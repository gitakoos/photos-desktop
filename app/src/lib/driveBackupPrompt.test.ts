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
import { driveBackupPromptItems, driveBackupPromptPossible } from "./driveBackupPrompt";

const fresh = { sharedBackup: false, driveBackupAsked: false, localFaces: true, localSearch: true };

describe("the question after What's New about the backup to Drive", () => {
  it("lists the faces, the search and the rest for a PC never asked with the backup off", () => {
    expect(driveBackupPromptItems(fresh, false)).toEqual(["faces", "search", "rest"]);
  });
  it("is not asked with the backup already on", () => {
    expect(driveBackupPromptItems({ ...fresh, sharedBackup: true }, false)).toBeNull();
  });
  it("is not asked again once answered", () => {
    expect(driveBackupPromptItems({ ...fresh, driveBackupAsked: true }, false)).toBeNull();
  });
  it("is not asked when this PC already saved a copy to Drive and the backup was turned off", () => {
    expect(driveBackupPromptItems(fresh, true)).toBeNull();
  });
  it("lists only the rest with the face scan and the search off", () => {
    expect(driveBackupPromptItems({ ...fresh, localFaces: false, localSearch: false }, false)).toEqual(["rest"]);
  });
  it("lists the search line without the faces when only the search index is on", () => {
    expect(driveBackupPromptItems({ ...fresh, localFaces: false }, false)).toEqual(["search", "rest"]);
  });
  it("skips the look at Drive when the answer is already known", () => {
    expect(driveBackupPromptPossible(fresh)).toBe(true);
    expect(driveBackupPromptPossible({ ...fresh, driveBackupAsked: true })).toBe(false);
  });
});
