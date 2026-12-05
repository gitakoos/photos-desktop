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

/** A box on screen in client pixels, as the drag band and the clip both are. */
export type Box = { x1: number; y1: number; x2: number; y2: number };

/** The part of `rect` inside `bounds`, or null when none of it is. */
export function clampRect(rect: Box, bounds: Box): Box | null {
  const x1 = Math.max(rect.x1, bounds.x1);
  const y1 = Math.max(rect.y1, bounds.y1);
  const x2 = Math.min(rect.x2, bounds.x2);
  const y2 = Math.min(rect.y2, bounds.y2);
  return x2 > x1 && y2 > y1 ? { x1, y1, x2, y2 } : null;
}

/** Input types that take no typing, so the selection keys still work while one has the focus. */
const NOT_TYPED = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** Whether a focused element takes typed text, which then owns Escape, Ctrl+A and Delete. */
export function takesTyping(el: { tagName: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return tag === "INPUT" && !NOT_TYPED.has((el.type ?? "text").toLowerCase());
}

export type SelectionKeyPress = { key: string; ctrl: boolean; alt: boolean; shift: boolean };

export type SelectionKeyState = {
  /** A text field has the focus. */
  typing: boolean;
  /** A dialog, menu, viewer or page over the grid is up and handles its own keys. */
  blocked: boolean;
  selected: number;
  /** How many items the view shows that Ctrl+A could select. */
  selectable: number;
  /** Whether the view trashes its selection with Delete. */
  canTrash: boolean;
};

export type SelectionKeyAction = "clear" | "selectAll" | "trash" | null;

/** What a key press does to a view's selection; null leaves it to whatever else listens. */
export function selectionKeyAction(press: SelectionKeyPress, state: SelectionKeyState): SelectionKeyAction {
  if (state.typing || state.blocked) return null;
  if (press.key === "Escape" && !press.ctrl && !press.alt && !press.shift) return state.selected > 0 ? "clear" : null;
  // Ctrl+Alt is AltGr on many keyboards, which types characters rather than selecting.
  if (press.ctrl && !press.alt && press.key.toLowerCase() === "a") return state.selectable > 0 ? "selectAll" : null;
  if (press.key === "Delete" && !press.ctrl && !press.alt && !press.shift) {
    return state.selected > 0 && state.canTrash ? "trash" : null;
  }
  return null;
}
