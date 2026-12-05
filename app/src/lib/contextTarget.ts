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

/**
 * What a right-click or the menu key acts on. An item in the selection brings the whole
 * selection; any other item is acted on alone and the selection stays as it was, with that
 * item only outlined while its menu is open.
 */
export type ContextTarget = {
  uids: string[];
  fromSelection: boolean;
  /** The item outlined while the menu is open, null when the selection itself is the target. */
  outlined: string | null;
};

export function contextTarget(selected: ReadonlySet<string>, uid: string): ContextTarget {
  if (selected.has(uid)) return { uids: [...selected], fromSelection: true, outlined: null };
  return { uids: [uid], fromSelection: false, outlined: uid };
}

/** Whether a right-click on an item opens the menu of the selection it is one of, rather than its own. */
export const opensSelectionMenu = (selected: ReadonlySet<string>, uid: string): boolean => selected.size > 1 && selected.has(uid);

/**
 * Whether a finished action worked on the selection, so the selection is let go: only when
 * everything it acted on is selected. An item acted on from outside the selection leaves it.
 */
export const actedOnSelection = (selected: ReadonlySet<string>, uids: readonly string[]): boolean =>
  uids.length > 0 && uids.every((u) => selected.has(u));

/** The menu key or Shift+F10 on a selection, with no item under a pointer: the selection, or nothing. */
export function keyboardTarget(selected: ReadonlySet<string>): ContextTarget | null {
  return selected.size > 0 ? { uids: [...selected], fromSelection: true, outlined: null } : null;
}

/** The menu key, or Shift+F10, which Windows and Linux give the same meaning. */
export const isMenuKey = (e: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean }): boolean =>
  !e.ctrlKey && !e.altKey && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey));

type MenuEvent = { clientX: number; clientY: number; button: number; ctrlKey: boolean };

/** The menu key and Shift+F10 open a menu with no right button pressed; a Ctrl+click on macOS is still the mouse. */
export const fromKeyboard = (e: MenuEvent): boolean => e.button !== 2 && !e.ctrlKey;

/** Where the menu opens: at the pointer, or at the item's corner when it came from the keyboard. */
export function menuPoint(e: MenuEvent, box: { left: number; bottom: number } | null | undefined): { x: number; y: number } {
  if (!fromKeyboard(e) || !box) return { x: e.clientX, y: e.clientY };
  return { x: box.left + 12, y: box.bottom - 12 };
}
