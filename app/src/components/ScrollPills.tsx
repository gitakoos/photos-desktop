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

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { MONTH_PILL_LINGER_MS, monthPillShown } from "../lib/scrollPills";
import { useT } from "../lib/i18n";
import { ChevronDownIcon } from "./icons";
import "../styles/ScrollPills.css";

/** Whether the month pill shows, and the call each scroll by the reader makes to keep it up. */
export function usePillLinger(): [boolean, () => void] {
  const [on, setOn] = useState(false);
  const lastScrollAt = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const scrolled = useCallback(() => {
    lastScrollAt.current = performance.now();
    setOn(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => setOn(monthPillShown(lastScrollAt.current, performance.now())),
      MONTH_PILL_LINGER_MS,
    );
  }, []);
  return [on, scrolled];
}

/** The month being passed, at the top centre of the scroll area, `inset` below a pinned header. Put it before the list. */
export function MonthPill({ label, on, inset = 0 }: { label: string; on: boolean; inset?: number }) {
  return (
    <div className="sp-pillbar" aria-hidden style={inset > 0 ? ({ "--sp-inset": `${inset}px` } as CSSProperties) : undefined}>
      <span className={`sp-mpill${on ? " on" : ""}`}>{label}</span>
    </div>
  );
}

/** The way back to the top, near the foot of the scroll area. Put it after the list. */
export function ScrollTopPill({ on, scroller }: { on: boolean; scroller: () => HTMLElement | null }) {
  const t = useT();
  return (
    <div className="sp-topbar">
      <button
        className={`sp-totop${on ? " on" : ""}`}
        onClick={() => {
          const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          scroller()?.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
        }}
      >
        <ChevronDownIcon size={18} />
        <span>{t("common.scrollToTop")}</span>
      </button>
    </div>
  );
}
