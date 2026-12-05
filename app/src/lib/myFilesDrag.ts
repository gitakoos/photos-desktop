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

// Dragging items of My files onto a folder: what a press starts, what it carries, where it lands and whether it moves or copies.

/** How far the pointer goes before a press on an item becomes a drag. */
export const DRAG_START_PX = 6;

/** A place the pointer is over that takes a drop: a folder of the list, or a step of the path above it ("" for the top). */
export type DropSpot = { uid: string; kind: "folder" | "crumb" };

/** What a drop does: the items moved, or copied with Ctrl, into `targetUid` (undefined for the top of My files). */
export type DropPlan = { mode: "move" | "copy"; targetUid: string | undefined };

/** Whether the pointer went far enough from the press to start a drag. */
export function pastDragStart(from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  return Math.abs(to.x - from.x) >= DRAG_START_PX || Math.abs(to.y - from.y) >= DRAG_START_PX;
}

/**
 * What dropping `dragged` on `spot` does, or null where it does nothing: off any folder, onto one
 * of the items dragged, or a move into the folder they are in already. A folder below one dragged
 * is refused by Drive itself (INTO_ITSELF), as the list does not know what lies under it.
 */
export function dropPlan(spot: DropSpot | null, dragged: ReadonlySet<string>, currentFolderUid: string, ctrl: boolean): DropPlan | null {
  if (!spot || dragged.size === 0 || dragged.has(spot.uid)) return null;
  const mode = ctrl ? "copy" : "move";
  if (mode === "move" && spot.uid === currentFolderUid) return null;
  return { mode, targetUid: spot.uid || undefined };
}

/** What a press in the list starts: a drag of the item under it, the selection band, or nothing past the click. */
export type PressStart = "drag" | "marquee" | "none";

/**
 * A press on an item drags it once the pointer moves, as in File Explorer, and the band starts only
 * on the space around the items. A press on an item that cannot be dragged now starts nothing.
 */
export function pressStart(press: { button: number; onItem: boolean; onDot: boolean; shift: boolean; canDrag: boolean }): PressStart {
  if (press.button !== 0 || press.onDot) return "none";
  if (!press.onItem) return "marquee";
  return press.canDrag && !press.shift ? "drag" : "none";
}

/** The items a drag from `pressed` carries: the whole selection when it is part of it, else it alone. */
export function dragSelection(pressed: string, selected: ReadonlySet<string>): Set<string> {
  return selected.has(pressed) ? new Set(selected) : new Set([pressed]);
}
