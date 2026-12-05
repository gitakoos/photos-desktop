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

/** A row of the menu a right-click on a page's empty space opens. */
export type BackgroundItem =
  | "uploadFiles"
  | "uploadFolder"
  | "newAlbum"
  | "uploadFolderAsAlbum"
  | "uploadIntoNewAlbum"
  | "addFromLibrary"
  | "addFromComputer"
  | "reload";

/** Where the right-click landed: the page shown, and what is open on it. */
export type BackgroundPlace = {
  view: "photos" | "albums" | "shared" | "trash" | "myfiles" | "computers";
  /** The timeline narrowed to some photos: favorites, a person, a label, a place, hidden. */
  filtered: boolean;
  albumOpen: boolean;
  /** An album's photos being put in order, which owns its pointer. */
  arranging: boolean;
  /** A library page under Albums: people, labels, map, hidden, duplicates and the rest. */
  libraryPage: string | null;
  /** The upload or settings page is up over the view. */
  overPage: boolean;
};

/**
 * The background menu's rows in groups, the way the My files page groups its own. Empty where the
 * page answers the click itself (My files, the map, rearranging) or a page is over it.
 */
export function backgroundMenuItems(place: BackgroundPlace): BackgroundItem[][] {
  if (place.overPage || place.view === "myfiles") return [];
  if (place.view === "photos") return place.filtered ? [["reload"]] : [["uploadFiles", "uploadFolder"], ["reload"]];
  if (place.view === "albums") {
    if (place.libraryPage === "map" || place.arranging) return [];
    if (place.libraryPage) return [["reload"]];
    if (place.albumOpen) return [["addFromLibrary", "addFromComputer"], ["reload"]];
    return [["newAlbum"], ["uploadFolderAsAlbum", "uploadIntoNewAlbum"], ["reload"]];
  }
  return [["reload"]];
}
