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

type Named = { uid: string; name: string };

/** The photo's albums, each once, by name; an album the list does not hold (a hidden one) is left out. */
export function memberAlbums<T extends Named>(albums: readonly T[], albumUids: readonly string[]): T[] {
  const wanted = new Set(albumUids);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const album of albums) {
    if (!wanted.has(album.uid) || seen.has(album.uid)) continue;
    seen.add(album.uid);
    out.push(album);
  }
  const key = (a: Named) => a.name.toLowerCase();
  return out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** The uids the album list does not hold and nobody has asked the list for yet. */
export function albumsToAsk(albums: readonly Named[] | null, albumUids: readonly string[], asked: ReadonlySet<string>): string[] {
  const known = new Set((albums ?? []).map((a) => a.uid));
  return albumUids.filter((uid) => !known.has(uid) && !asked.has(uid));
}
