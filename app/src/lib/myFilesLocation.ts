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

// Where an item of My files stands, written as a path the way Proton Drive's web app shows it.

/** The place the path starts from: My files or a list of the Shared place by its label, or a computer, named by its root folder. */
export type LocationTop = { label: string; device?: { unnamed: string } };

/**
 * The folders from the top of the place down to the item's folder as one path, "/My files/A/B".
 * `path` is the listing's chain, whose first crumb is the place's own root.
 */
export function locationPath(path: readonly { name: string }[], top: LocationTop): string {
  const head = top.device ? [top.label, path[0]?.name || top.device.unnamed] : [top.label];
  return `/${[...head, ...path.slice(1).map((p) => p.name)].join("/")}`;
}
