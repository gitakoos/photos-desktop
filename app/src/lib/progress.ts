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

/** How far a transfer has come, as a bar shows it. */
export type Progress = { done: number; total: number };

/**
 * The next figure a bar shows: never fewer bytes than before, the whole fixed once known,
 * and never past it, so a late or rounded report cannot send the bar back or over the end.
 */
export function nextProgress(shown: Progress, reported: Progress): Progress {
  const total = shown.total > 0 ? shown.total : Math.max(0, reported.total);
  const done = Math.max(shown.done, reported.done);
  return { done: total > 0 ? Math.min(done, total) : done, total };
}

/** The bar at its end, for the moment the transfer is done. */
export function finished(shown: Progress): Progress {
  return { done: shown.total, total: shown.total };
}
