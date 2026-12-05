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

/**
 * What the Hidden page says in place of its grids: nothing while there is something to show,
 * "No matches" as the timeline says when the filter took every photo, and that nothing is hidden
 * only when nothing is.
 */
export function hiddenEmptyState(shownPhotos: number, albums: number, filterActive: boolean): "noMatches" | "nothingHidden" | null {
  if (shownPhotos > 0 || albums > 0) return null;
  return filterActive ? "noMatches" : "nothingHidden";
}
