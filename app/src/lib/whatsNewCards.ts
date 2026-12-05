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

// This version's "what's new" cards as locale keys, so each platform's list is testable without a window.

export type WhatsNewPlatform = "windows" | "mac" | "linux";

export type WhatsNewIcon =
  | "folder"
  | "computer"
  | "share"
  | "edit"
  | "collage"
  | "albums"
  | "search"
  | "calendar"
  | "raw"
  | "zoom"
  | "place"
  | "preview"
  | "import"
  | "hide"
  | "check"
  | "face"
  | "speed"
  | "language";

export type WhatsNewCard = { icon: WhatsNewIcon; title: string; body: string };
export type WhatsNewSection = { heading: string; cards: WhatsNewCard[] };

const card = (icon: WhatsNewIcon, key: string, bodyVariant = ""): WhatsNewCard => ({
  icon,
  title: `whatsNew.${key}Title`,
  body: `whatsNew.${key}Body${bodyVariant}`,
});

/** The New and Fixed and improved cards for `platform`, in the order they show. */
export function whatsNewSections(platform: WhatsNewPlatform): WhatsNewSection[] {
  const windows = platform === "windows";
  const variant = windows ? "" : platform === "mac" ? "Mac" : "Linux";
  const added: WhatsNewCard[] = [
    card("folder", "myFiles"),
    card("computer", "computers", windows ? "" : "Trash"),
    card("share", "share"),
    card("edit", "editSave"),
    card("collage", "collage"),
    card("albums", "albumSelect"),
    card("search", "textSearch"),
    card("calendar", "calendar"),
    card("raw", "fileTypes", windows ? "" : "Other"),
    card("zoom", "fullSize"),
    card("place", "placeFromFile"),
    card("preview", "previews"),
    // Deleting from the Photos folder in File Explorer is Windows only.
    ...(windows ? [card("folder", "explorerDelete")] : []),
  ];
  const improved: WhatsNewCard[] = [
    card("import", "imports"),
    card("hide", "hidden"),
    card("check", "dateChanges"),
    card("face", "people"),
    card("speed", "speed"),
    card("language", "languages"),
    card("check", "smallFixes", variant),
  ];
  return [
    { heading: "whatsNew.newHeading", cards: added },
    { heading: "whatsNew.improvedHeading", cards: improved },
  ];
}
