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
 * The value formatting shared by the two detail panels, cloud and local, so a
 * file reads the same whichever side of the app is showing it.
 */

export function formatBytes(n: number | null): string {
  if (n === null || n === undefined) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = n;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** A playing time as m:ss, or h:mm:ss from an hour; "0:00" for a time not known. */
export function formatClock(seconds: number): string {
  const whole = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * The system's locale tag. It is not always a valid BCP 47 one: on Linux the WebView derives
 * it from LANG, which is often `C` or `C.UTF-8`, and Intl throws on `C`. Anything Intl cannot
 * use falls back to English.
 */
const systemLocale: string = (() => {
  try {
    return Intl.getCanonicalLocales(navigator.language)[0] ?? "en";
  } catch {
    return "en";
  }
})();

/**
 * The locale for the app's language `lang`: the system's own tag when it is the same language,
 * so its region still sets the order and the clock (en-GB, de-AT), else the language alone.
 */
export function localeFor(lang: string, system: string = systemLocale): string {
  return system.split("-")[0].toLowerCase() === lang ? system : lang;
}

/** The locale dates and numbers are formatted in: the app's language, set by `setFormatLocale`. */
export let locale: string = systemLocale;

export function setFormatLocale(lang: string): void {
  locale = localeFor(lang);
}

export function formatDate(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString(locale);
}

/**
 * Width/height live in the encrypted extended attributes, inside the `Media`
 * block that also carries the video duration. Reading them off the top level
 * instead is why this row never appeared. The top level is still searched as a
 * fallback, and the casing varies either way, which is also what lets a local
 * file hand its own plain width and height straight to this.
 */
export function dimensionsOf(extra: Record<string, unknown> | null): string | null {
  if (!extra) return null;
  const media = (extra.Media ?? extra.media) as Record<string, unknown> | undefined;
  const pick = (...keys: string[]) => {
    for (const source of [media, extra]) {
      if (!source) continue;
      for (const k of keys) {
        const v = source[k];
        if (typeof v === "number" && v > 0) return v;
      }
    }
    return null;
  };
  const w = pick("Width", "width");
  const h = pick("Height", "height");
  return w && h ? `${w} × ${h}` : null;
}

/** "9 photos, 1 video" for a mixed selection, as the phone words it; one part when the other is empty. */
export function joinPhotoVideoCounts(photos: number, videos: number, photosText: string, videosText: string): string {
  if (photos > 0 && videos > 0) return `${photosText}, ${videosText}`;
  return videos > 0 ? videosText : photosText;
}
