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

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CheckIcon } from "./icons";
import { MENU_OPENED_EVENT } from "./Tooltip";
import "../styles/ContextMenu.css";

/** How close to the window edge the menu may sit before it flips over the click. */
const EDGE_MARGIN_PX = 6;

export type MenuAction = {
  key: string;
  label: string;
  onSelect: () => void;
  icon?: ReactNode;
  /** Reads as destructive before it is clicked, the way the app marks the rest. */
  danger?: boolean;
  /** Draws a divider above this row, to set a group (or the destructive action) apart. */
  separator?: boolean;
  /** Named but not offered yet. Skipped by the keys, and `onSelect` never runs. */
  disabled?: boolean;
  /** For a choice: whether it is the one in force, marked by a dot at the row's start.
   *  A menu with any such row keeps the dot's room on all of them, so the icons line up. */
  checked?: boolean;
  /** An on/off setting of its own, marked by a ticked or empty box rather than the dot of one choice among several. */
  toggle?: boolean;
  /** Leaves the menu open after the row is picked, for choices made several at a time. */
  keepOpen?: boolean;
  /** The key that does the same outside the menu, shown at the row's end. */
  hint?: string;
  /** Why a disabled row cannot be used right now, shown when the pointer rests on it. */
  reason?: string;
};

/** Where a right-click landed, and what it landed on. */
export type MenuAt<T> = { x: number; y: number; target: T };

/** The rows the keys and the focus may land on: everything but the placeholders. */
const REACHABLE = '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)';

type Props = {
  x: number;
  y: number;
  actions: MenuAction[];
  onClose: () => void;
  /** "end": the menu's right edge at `x`, for one dropped from a button at the right. */
  align?: "start" | "end";
};

/**
 * The app's one right-click menu: the shell's own menu, the album list's and the
 * photo grids' are all this, holding different actions.
 *
 * It opens where the click landed and flips back over it near a window edge, so
 * it is never half off the screen. Escape, a click anywhere else, a scroll and a
 * resize all close it — a menu pinned to a spot has no business outliving the
 * spot. The keys work it in full: it takes the focus as it opens, the arrows walk
 * the actions, and the focus goes back where it came from on the way out.
 */
export function ContextMenu({ x, y, actions, onClose, align = "start" }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const choices = actions.some((a) => a.checked !== undefined && !a.toggle);
  // Placed only once measured, so it cannot paint at the wrong spot first.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left:
        align === "end"
          ? Math.max(EDGE_MARGIN_PX, x - width)
          : x + width + EDGE_MARGIN_PX > window.innerWidth
            ? Math.max(EDGE_MARGIN_PX, x - width)
            : x,
      top: y + height + EDGE_MARGIN_PX > window.innerHeight ? Math.max(EDGE_MARGIN_PX, y - height) : y,
    });
  }, [x, y, actions.length, align]);

  /** Walk the actions with the arrows, wrapping at both ends. */
  const move = useCallback((delta: number) => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>(REACHABLE) ?? []);
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(i + delta + items.length) % items.length].focus();
  }, []);

  // Hand the focus back where it came from on the way out, so closing a menu
  // never strands the keys on nothing.
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    return () => {
      // A source that went away or was disabled meanwhile cannot take the keys back, and the
      // menu's own row would keep them; the page then holds the focus.
      if (from?.isConnected && !from.matches(":disabled")) from.focus();
      else (document.activeElement as HTMLElement | null)?.blur?.();
    };
  }, []);

  // Take the focus only once the menu has been placed. It is hidden until then,
  // and a hidden element cannot take the focus: doing this on mount looked right
  // and quietly left the whole menu unreachable by keyboard.
  const placed = pos !== null;
  useEffect(() => {
    window.dispatchEvent(new Event(MENU_OPENED_EVENT));
  }, []);
  useEffect(() => {
    if (!placed) return;
    ref.current?.querySelector<HTMLButtonElement>(REACHABLE)?.focus();
  }, [placed]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        // Stop it here: Escape belongs to the menu while it is up, not to the
        // selection or the lightbox underneath.
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        move(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        move(-1);
      } else if (e.key === "Tab") {
        onClose();
      }
    }
    function onDown(e: globalThis.MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose();
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    // Captured: the scroller is a parent of the click, not of this menu, and a
    // scroll event does not bubble to the window on its own.
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose, move]);

  return (
    <div
      ref={ref}
      className="cm"
      role="menu"
      style={{
        left: pos?.left ?? x,
        top: pos?.top ?? y,
        // Measured off-screen on the first pass, so the flip is decided before
        // anything is shown rather than corrected afterwards.
        visibility: pos ? "visible" : "hidden",
      }}
      // A right-click on an open menu is not a fresh right-click on the window
      // behind it, so it is stopped here rather than left to reach the shell's
      // document listener, which would open a second menu over this one.
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {actions.map((a) => (
        <Fragment key={a.key}>
          {a.separator && <div className="cm-sep" role="separator" />}
          <button
            className={`cm-item ${a.danger ? "danger" : ""}`}
            disabled={a.disabled}
            title={a.disabled ? a.reason : undefined}
            aria-checked={a.checked}
            role={a.toggle ? "menuitemcheckbox" : "menuitem"}
            aria-keyshortcuts={a.hint}
            onClick={() => {
              if (!a.keepOpen) onClose();
              a.onSelect();
            }}
          >
            {a.toggle ? (
              <span className={`cm-box${a.checked ? " on" : ""}`} aria-hidden>
                {a.checked && <CheckIcon size={12} />}
              </span>
            ) : (
              choices && <span className={`cm-dot${a.checked ? " on" : ""}`} aria-hidden />
            )}
            {a.icon && <span className="cm-icon">{a.icon}</span>}
            {a.label}
            {a.hint && <span className="cm-hint">{a.hint}</span>}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
