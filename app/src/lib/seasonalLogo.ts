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

import { useSyncExternalStore } from "react";
import normalLogo from "../assets/applogo.png";
import christmasLogo from "../assets/applogo-christmas.svg";

/** A month and day, January = 1. */
type MonthDay = { month: number; day: number };

export type Season = {
  key: string;
  /** First and last day it shows, both included; a season may run over the new year. */
  from: MonthDay;
  to: MonthDay;
  logo: string;
  /** Draws the season's logo so its square sits where the normal logo's square is. */
  className: string;
};

export const SEASONS: readonly Season[] = [
  {
    key: "christmas",
    from: { month: 12, day: 1 },
    to: { month: 1, day: 6 },
    logo: christmasLogo,
    className: "app-logo-christmas",
  },
];

const monthDayKey = (m: MonthDay): number => m.month * 100 + m.day;

/** The season the local date falls in, if any. */
export function seasonAt(date: Date, seasons: readonly Season[] = SEASONS): Season | null {
  const today = monthDayKey({ month: date.getMonth() + 1, day: date.getDate() });
  for (const s of seasons) {
    const from = monthDayKey(s.from);
    const to = monthDayKey(s.to);
    const inside = from <= to ? today >= from && today <= to : today >= from || today <= to;
    if (inside) return s;
  }
  return null;
}

export type AppLogo = { src: string; className: string };

const NORMAL: AppLogo = { src: normalLogo, className: "" };

/** The logo the window draws on `date`, with the switch on or off. */
export function appLogoAt(date: Date, seasonal: boolean): AppLogo {
  const season = seasonal ? seasonAt(date) : null;
  return season ? { src: season.logo, className: season.className } : NORMAL;
}

let seasonal = true;
let current = appLogoAt(new Date(), seasonal);
const listeners = new Set<() => void>();
let midnight: ReturnType<typeof setTimeout> | undefined;

function refresh() {
  const next = appLogoAt(new Date(), seasonal);
  if (next.src === current.src) return;
  current = next;
  listeners.forEach((l) => l());
}

function msToNextDay(): number {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  return next.getTime() - now.getTime();
}

function scheduleMidnight() {
  midnight = setTimeout(() => {
    refresh();
    scheduleMidnight();
  }, msToNextDay());
}

/** Follows the Seasonal logo setting. */
export function setSeasonalLogo(on: boolean) {
  seasonal = on;
  refresh();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) scheduleMidnight();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearTimeout(midnight);
  };
}

export function useAppLogo(): AppLogo {
  return useSyncExternalStore(subscribe, () => current);
}
