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

import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import "../styles/Tooltip.css";
import { closestTo } from "../lib/eventTarget";

/** How long the pointer rests on a control before its tip shows. */
export const TIP_DELAY_MS = 450;

/** Sent on the window when a menu opens: every tip showing then goes, so none covers the menu. */
export const MENU_OPENED_EVENT = "pfp-menu-opened";

/** While a menu is open, only the menu's own rows show tips. */
export function tipAllowed(el: Element): boolean {
  return !el.ownerDocument.querySelector('[role="menu"]') || !!el.closest('[role="menu"]');
}

type Tip = { text: string; x: number; y: number; below: boolean };

/** The tip a control carries: its `data-tip`, or a `title` taken over so the system's own never shows. */
function tipOf(el: Element): string | null {
  const title = el.getAttribute("title");
  if (title) {
    el.setAttribute("data-tip", title);
    el.removeAttribute("title");
  }
  return el.getAttribute("data-tip");
}

/**
 * The app's own tooltips for the controls inside `within`: a small rounded bubble under the
 * control the pointer rests on (over it when there is no room below), after a short delay.
 */
export function TooltipLayer({ within }: { within: RefObject<HTMLElement | null> }) {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const over = useRef<Element | null>(null);
  const watching = useRef<MutationObserver | null>(null);

  useEffect(() => {
    const root = within.current;
    if (!root) return;
    root.setAttribute("data-tip-root", "");
    const clear = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      watching.current?.disconnect();
      watching.current = null;
      over.current = null;
      setTip(null);
    };
    // The control's words can change under the pointer (a rename): the tip follows them, or goes.
    const follow = (el: Element) => {
      watching.current = new MutationObserver(() => {
        const text = tipOf(el);
        if (text) setTip((now) => (now ? { ...now, text } : now));
        else clear();
      });
      watching.current.observe(el, { attributes: true, attributeFilter: ["title", "data-tip"] });
    };
    const onOver = (e: PointerEvent) => {
      const el = closestTo(e.target, "[title], [data-tip]");
      // A layer nested inside, such as a viewer over the page, shows its own tips.
      if (!el || el.closest("[data-tip-root]") !== root || el === over.current) return;
      clear();
      if (!tipOf(el)) return;
      over.current = el;
      timer.current = setTimeout(() => {
        if (over.current !== el || !el.isConnected || !tipAllowed(el)) return;
        const text = tipOf(el);
        if (!text) return;
        follow(el);
        const r = el.getBoundingClientRect();
        const below = r.bottom + 40 < window.innerHeight;
        setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below });
      }, TIP_DELAY_MS);
    };
    const onOut = (e: PointerEvent) => {
      const to = e.relatedTarget as Node | null;
      if (over.current && to && over.current.contains(to)) return;
      clear();
    };
    root.addEventListener("pointerover", onOver);
    root.addEventListener("pointerout", onOut);
    root.addEventListener("pointerdown", clear);
    window.addEventListener("blur", clear);
    window.addEventListener("contextmenu", clear, true);
    window.addEventListener(MENU_OPENED_EVENT, clear);
    return () => {
      clear();
      root.removeEventListener("pointerover", onOver);
      root.removeEventListener("pointerout", onOut);
      root.removeEventListener("pointerdown", clear);
      window.removeEventListener("blur", clear);
      window.removeEventListener("contextmenu", clear, true);
      window.removeEventListener(MENU_OPENED_EVENT, clear);
    };
  }, [within]);

  if (!tip) return null;
  return createPortal(
    <div
      className={`app-tip${tip.below ? "" : " above"}`}
      role="tooltip"
      style={{ left: Math.min(Math.max(tip.x, 12), window.innerWidth - 12), top: tip.y }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
