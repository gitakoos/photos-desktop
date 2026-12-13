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

/** What the question after What's New lists as going to Drive. */
export type DriveBackupItem = "faces" | "search" | "rest";

export type DriveBackupPromptState = {
  sharedBackup: boolean;
  driveBackupAsked: boolean;
  localFaces: boolean;
  localSearch: boolean;
};

/** Null unless due: backup off, never asked, and no copy of this PC's own on Drive (one turned off stays off). */
export function driveBackupPromptItems(s: DriveBackupPromptState, ownCopyOnDrive: boolean): DriveBackupItem[] | null {
  if (s.sharedBackup || s.driveBackupAsked || ownCopyOnDrive) return null;
  const items: DriveBackupItem[] = [];
  if (s.localFaces) items.push("faces");
  if (s.localSearch) items.push("search");
  items.push("rest");
  return items;
}

/** Whether the question can be asked at all before Drive is looked at. */
export function driveBackupPromptPossible(s: DriveBackupPromptState): boolean {
  return driveBackupPromptItems(s, false) !== null;
}
