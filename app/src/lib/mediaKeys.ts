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

/** What a key does to the clip or sound on screen. */
export type MediaKeyAction =
  | { kind: "toggle" }
  | { kind: "seek"; byS: number }
  | { kind: "volume"; by: number }
  | { kind: "mute" }
  | { kind: "jump"; to: "start" | "end" }
  | { kind: "frame"; forward: boolean };

/** How far the left and right arrows move the playhead, in seconds. */
export const SEEK_STEP_S = 5;
/** How much the up and down arrows change the volume, out of 1. */
export const VOLUME_STEP = 0.1;

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "metaKey">;

/** The playback action for a key press, or null for a key that is not a media key (or carries Ctrl, Alt or Cmd, which stay the shell's). */
export function mediaKeyAction(e: KeyLike): MediaKeyAction | null {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  if (e.code === "Space") return { kind: "toggle" };
  switch (e.key) {
    case "k":
    case "K":
      return { kind: "toggle" };
    case "ArrowLeft":
      return { kind: "seek", byS: -SEEK_STEP_S };
    case "ArrowRight":
      return { kind: "seek", byS: SEEK_STEP_S };
    case "ArrowUp":
      return { kind: "volume", by: VOLUME_STEP };
    case "ArrowDown":
      return { kind: "volume", by: -VOLUME_STEP };
    case "m":
    case "M":
      return { kind: "mute" };
    case "Home":
      return { kind: "jump", to: "start" };
    case "End":
      return { kind: "jump", to: "end" };
    case ",":
      return { kind: "frame", forward: false };
    case ".":
      return { kind: "frame", forward: true };
    default:
      return null;
  }
}

/** A volume moved by `by` and kept between silent and full, on tenths so repeated steps land back on round values. */
export function steppedVolume(volume: number, by: number): number {
  return Math.round(Math.min(1, Math.max(0, volume + by)) * 10) / 10;
}

/** A playhead moved by `byS`, kept inside the clip; a length of 0 is one nobody knows yet, so only the start bounds it. */
export function seekedTime(currentS: number, byS: number, durationS: number): number {
  const next = Math.max(0, currentS + byS);
  return durationS > 0 ? Math.min(durationS, next) : next;
}
