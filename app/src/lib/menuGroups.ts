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

/** A menu's rows in groups; a row left out (false, null or undefined) does not apply and is not drawn. */
export type MenuGroups<T> = ReadonlyArray<ReadonlyArray<T | false | null | undefined>>;

/** The rows that apply, with one divider before each group that kept any, and none at the top. */
export function menuOf<T extends { separator?: boolean }>(groups: MenuGroups<T>): T[] {
  const rows: T[] = [];
  for (const group of groups) {
    const kept = group.filter((r): r is T => !!r);
    kept.forEach((r, i) => rows.push({ ...r, separator: i === 0 && rows.length > 0 }));
  }
  return rows;
}
