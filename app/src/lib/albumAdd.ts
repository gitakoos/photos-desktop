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

/** One photo's answer to an add to album, as the sidecar gives it. */
export type AlbumAddResult = { ok: boolean; already?: boolean };

/**
 * The toast after an add to album. A photo the album already held is neither added nor failed:
 * when nothing else changed, the toast says so instead of reporting a failure.
 */
export function albumAddMessage(
  results: readonly AlbumAddResult[],
  t: (key: string, vars?: Record<string, string | number>) => string,
  tn: (key: string, n: number) => string,
): string {
  const added = results.filter((r) => r.ok).length;
  const already = results.filter((r) => !r.ok && r.already).length;
  const failed = results.length - added - already;
  if (failed > 0) return t("albums.addPartial", { ok: added, failed });
  if (added === 0 && already > 0) return tn("albums.alreadyIn", already);
  return tn("albums.added", added);
}
