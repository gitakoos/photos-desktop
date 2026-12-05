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

import type { ImportState } from "../hooks/useUploads";

/**
 * How far an export being made ready has got, from 0 to 1, or null when there is no
 * number to give. Downloading and unpacking a zip are measured. The steps after it report no count,
 * and a bar left at nothing while they run reads as a program that has stopped.
 */
export function importFraction(
  state: Pick<ImportState, "phase" | "done" | "total" | "direct" | "checked" | "items">,
): number | null {
  // Unreviewed, the library check is the last step before the upload, and it counts.
  if (state.phase === "review" && state.direct && (state.items ?? 0) > 0) return Math.min((state.checked ?? 0) / state.items!, 1);
  if ((state.phase !== "downloading" && state.phase !== "unpacking") || state.total <= 0) return null;
  return Math.min(state.done / state.total, 1);
}

/** Whether an import waits on the review screen: one whose choices were made before it started never does. */
export function reviewShown(importing: ImportState | undefined): importing is ImportState {
  return importing?.phase === "review" && !importing.direct;
}

/**
 * Whether the panel's bar belongs to an import being made ready. It does while one is,
 * unless files are uploading right now: the totals of an upload that finished earlier
 * stay in the record, and their percentage says nothing about this import.
 */
export function importOwnsBar(importing: ImportState | undefined, uploadRunning: boolean): importing is ImportState {
  return !!importing && !uploadRunning;
}
