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

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/**
 * How much of a row of actions is on it: labels and all, icons only, and how many of the
 * actions made it before the rest went behind the overflow button.
 */
export type Fit = { tier: "full" | "icons"; shown: number };

/** The step after `fit` when the row overflows; null once no more than `least` actions are left on it. */
export function nextFit(fit: Fit, count: number, labels: boolean, least = 1): Fit | null {
  if (labels && fit.tier === "full") return { tier: "icons", shown: count };
  return fit.shown > least ? { tier: "icons", shown: fit.shown - 1 } : null;
}

/**
 * Fits a row of actions into `bar`, measured rather than guessed: labels go first (when
 * `labels`), then one action at a time into an overflow menu. It starts over whenever the
 * actions on offer change, the window is resized, or `watch` changes width.
 */
export function useActionFit(
  bar: RefObject<HTMLElement | null>,
  offered: string,
  count: number,
  {
    labels = true,
    watch,
    resetOn = [],
    measureOn = [],
    least = 1,
  }: { labels?: boolean; watch?: RefObject<HTMLElement | null>; resetOn?: unknown[]; measureOn?: unknown[]; least?: number } = {},
): Fit {
  const first = (): Fit => ({ tier: labels ? "full" : "icons", shown: count });
  const [fit, setFit] = useState<Fit>(first);

  useEffect(() => {
    const reset = () => setFit(first());
    reset();
    window.addEventListener("resize", reset);
    const el = watch?.current;
    let width = el?.clientWidth ?? 0;
    const seen = el
      ? new ResizeObserver(() => {
          if (el.clientWidth === width) return;
          width = el.clientWidth;
          reset();
        })
      : null;
    if (el) seen!.observe(el);
    return () => {
      window.removeEventListener("resize", reset);
      seen?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offered, labels, ...resetOn]);

  useLayoutEffect(() => {
    const el = bar.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const next = nextFit(fit, count, labels, least);
    if (next) setFit(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit, offered, ...measureOn]);

  return fit.shown > count ? { ...fit, shown: count } : fit;
}
