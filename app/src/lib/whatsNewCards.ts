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
  | "download" | "zip" | "lock" | "subtitles" | "calendar" | "edit" | "play"
  | "sound" | "audio" | "upload" | "face" | "search" | "image" | "backup";

// A card without a body shows its title alone.
export type WhatsNewCard = { icon: WhatsNewIcon; title: string; body?: string };
export type WhatsNewSection = { heading: string; cards: WhatsNewCard[] };

const card = (icon: WhatsNewIcon, key: string): WhatsNewCard => ({
  icon,
  title: `whatsNew.${key}Title`,
  body: `whatsNew.${key}Body`,
});

const titleOnly = (icon: WhatsNewIcon, key: string): WhatsNewCard => ({ icon, title: `whatsNew.${key}Title` });

/** The New and Fixed and improved cards for `platform`, in the order they show. */
export function whatsNewSections(platform: WhatsNewPlatform): WhatsNewSection[] {
  const added: WhatsNewCard[] = [
    card("download", "zipSave"),
    card("zip", "zipOpen"),
    card("lock", "pdfPassword"),
    card("subtitles", "tracks"),
    card("calendar", "dateWords"),
    ...(platform === "mac" ? [] : [card("edit", "editAnywhere")]),
  ];
  const improved: WhatsNewCard[] = [
    titleOnly("play", "longVideos"),
    titleOnly("sound", "videoSound"),
    titleOnly("play", "videoStart"),
    titleOnly("audio", "audioTracks"),
    titleOnly("upload", "uploadProgress"),
    titleOnly("face", "faceGroups"),
    titleOnly("search", "textSearch"),
    titleOnly("image", "thumbnails"),
    titleOnly("backup", "driveBackup"),
  ];
  return [
    { heading: "whatsNew.newHeading", cards: added },
    { heading: "whatsNew.improvedHeading", cards: improved },
  ];
}

/** The line under the cards, and the link to the full feature list shown above and below them. */
export const WHATS_NEW_CLOSING = "whatsNew.closing";
export const WHATS_NEW_SEE_ALL = "whatsNew.seeAll";
export const FEATURES_URL = "https://www.photosforproton.eu/features/";
