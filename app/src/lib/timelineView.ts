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

export type TimelineSort = { by: "taken" | "name"; asc: boolean };

/** A list in the timeline's order: as given (newest first) or turned round, or by name with numbers read as numbers. */
export function orderTimeline<T extends { uid: string }>(list: T[], sort: TimelineSort, nameOf: (item: T) => string): T[] {
  if (sort.by === "name") {
    const dir = sort.asc ? 1 : -1;
    return [...list].sort((a, b) => dir * nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true }));
  }
  return sort.asc ? [...list].reverse() : list;
}

/**
 * What the filter panel's categories and media type leave of a list. Categories add up: an item
 * with a tag of any chosen one stays. `videoOf` answers undefined when it cannot tell, which counts
 * as a photo.
 */
export function narrowByFilter<T extends { tags?: number[] }>(
  list: T[],
  categoryTags: readonly (readonly number[])[],
  mediaType: "all" | "photo" | "video",
  videoOf: (item: T) => boolean | undefined,
): T[] {
  let out = list;
  if (categoryTags.length > 0) out = out.filter((it) => categoryTags.some((tags) => it.tags?.some((tg) => tags.includes(tg))));
  if (mediaType !== "all") out = out.filter((it) => (videoOf(it) ?? false) === (mediaType === "video"));
  return out;
}
