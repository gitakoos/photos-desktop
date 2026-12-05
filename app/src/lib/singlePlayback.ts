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

/** Pauses every playing video and sound in `root`, except `keep`. */
export function pauseMedia(root: ParentNode = document, keep?: EventTarget | null): void {
  for (const el of root.querySelectorAll<HTMLMediaElement>("video, audio")) {
    if (el !== keep && !el.paused) el.pause();
  }
}

/** One video or sound plays at a time: whichever starts pauses the rest. Returns the undo. */
export function playOneAtATime(root: Document = document): () => void {
  const onPlay = (e: Event) => pauseMedia(root, e.target);
  root.addEventListener("play", onPlay, true);
  return () => root.removeEventListener("play", onPlay, true);
}
