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
import { rpc } from "./rpc";
import { isLightboxOpen } from "./lightboxSignal";

// ---- The sidecar's loopback thumbnail server ----
//
// Where the window fetches grid thumbnails as plain image URLs, the way a web page does:
// several at once, decoded off the main thread, never queued on the host channel. The
// base carries a token minted at unlock; until it is known, or if it cannot be had, the
// grid takes the older route below through the channel.

let serverBase: string | null = null;
const serverListeners = new Set<() => void>();

function setServerBase(base: string | null): void {
  if (base !== serverBase) held.clear();
  serverBase = base;
  for (const listener of serverListeners) listener();
}

/** Asks the sidecar for the server; called once the account is unlocked. */
export async function connectThumbServer(): Promise<void> {
  try {
    setServerBase((await rpc<{ base: string }>("thumbServer")).base);
  } catch {
    setServerBase(null);
  }
}

/** Forgets the server's address, as the sidecar forgets its token at lock. */
export function disconnectThumbServer(): void {
  setServerBase(null);
}

/**
 * Where the server streams a video for the viewer to play, a byte range at a time, or
 * null while there is no server to ask.
 */
export function videoStreamUrl(uid: string): string | null {
  return serverBase ? serverBase + encodeURIComponent(uid) + "/v" : null;
}

/** Where a copy of a video the Windows webview cannot play is made while it plays, or null while there is no server. */
export function videoConvertUrl(uid: string): string | null {
  return serverBase ? serverBase + encodeURIComponent(uid) + "/c" : null;
}

/**
 * What follows a streamed video that failed: it is opened again, up to `retries` times, or
 * fetched whole at once. A video the sidecar refused for good (too large to stream, kept
 * offline over what is held in memory, no size from Proton, a signature that did not check
 * out) goes straight to the whole file, where the older route plays it or says why it cannot.
 */
export async function afterStreamFailed(uid: string, tries: number, retries: number): Promise<"again" | "whole"> {
  if (tries >= retries) return "whole";
  const refused = await rpc<boolean>("videoNotStreamable", { uid }).catch(() => false);
  return refused === true ? "whole" : "again";
}

/** A grid thumbnail's URL on the server, or null while there is no server to ask. */
export function thumbUrl(uid: string): string | null {
  return serverBase ? thumbUrlAt(serverBase, uid, 0, previewVersion(uid)) : null;
}

/** A grid thumbnail's URL on the server at `base`; `attempt` and `version` only make the webview load it again. */
export function thumbUrlAt(base: string, uid: string, attempt: number, version: number): string {
  const query = [attempt ? `a=${attempt}` : "", version ? `v=${version}` : ""].filter(Boolean).join("&");
  return base + encodeURIComponent(uid) + (query ? `?${query}` : "");
}

// ---- Served tiles held in memory ----

// A `no-store` picture stays in the webview's memory only while referenced; a held Image keeps it there.

/** How many served tiles are held, least recently drawn dropped first. */
export const HELD_THUMBS_MAX = 1500;

type Held = { base: string; version: number; url: string; image: unknown };
const held = new Map<string, Held>();

function holdImage(url: string): unknown {
  if (typeof Image !== "function") return null;
  const image = new Image();
  image.src = url;
  return image;
}

/** A tile of `uid` loaded from `url`: held so the next tile drawn of it shows at once. */
export function keepThumb(base: string, uid: string, version: number, url: string): void {
  const previous = held.get(uid);
  held.delete(uid);
  const same = previous && previous.url === url && previous.base === base && previous.version === version;
  held.set(uid, same ? previous : { base, version, url, image: holdImage(url) });
  while (held.size > HELD_THUMBS_MAX) {
    const oldest = held.keys().next().value;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
}

/** The URL a held tile of `uid` was loaded from on the server at `base`, at `version`, or null. */
export function heldThumbUrl(base: string, uid: string, version: number): string | null {
  const entry = held.get(uid);
  if (!entry) return null;
  if (entry.base !== base || entry.version !== version) {
    held.delete(uid);
    return null;
  }
  return entry.url;
}

/** Lets go of the held tile of `uid`, as for one that failed to draw. */
export function forgetThumb(uid: string): void {
  held.delete(uid);
}

export function heldThumbCount(): number {
  return held.size;
}

// ---- Pictures the server had none of ----

/** How long a picture the server answered with none is not asked for again. */
export const THUMB_MISS_TTL_MS = 10 * 60_000;
const missedAt = new Map<string, number>();

/** A picture's URL without the retry count, which only makes the webview load it again. */
const missKey = (url: string): string => url.replace(/([?&])a=\d+(&|$)/, (_, before: string, after: string) => (after ? before : "")).replace(/[?&]$/, "");

/** The server had no picture at `url`: drawing it again soon would only ask again for nothing. */
export function thumbMissed(url: string, now = Date.now()): void {
  missedAt.set(missKey(url), now);
}

/** Whether `url` was answered with no picture within the last `THUMB_MISS_TTL_MS`. */
export function thumbKnownMissing(url: string, now = Date.now()): boolean {
  const key = missKey(url);
  const at = missedAt.get(key);
  if (at === undefined) return false;
  if (now - at < THUMB_MISS_TTL_MS) return true;
  missedAt.delete(key);
  return false;
}

// ---- Pictures the sidecar made of photos Drive keeps no preview of ----

const previewVersions = new Map<string, number>();
const versionListeners = new Set<() => void>();

/** The sidecar kept a new picture of each of `uids`: their tiles and circles ask again, and a remembered "none" goes. */
export function previewsKept(uids: string[]): void {
  for (const uid of uids) {
    previewVersions.set(uid, (previewVersions.get(uid) ?? 0) + 1);
    if (cache.get(uid) === null) cache.delete(uid);
  }
  const kept = uids.map((uid) => `/${encodeURIComponent(uid)}`);
  for (const url of missedAt.keys()) if (kept.some((path) => url.split("?", 1)[0].endsWith(path))) missedAt.delete(url);
  for (const listener of versionListeners) listener();
}

/** How many new pictures the sidecar has kept of `uid` this run, for its URLs; 0 for none. */
export function previewVersion(uid: string): number {
  return previewVersions.get(uid) ?? 0;
}

/** `previewVersion` for a component, which draws again when it changes. */
export function usePreviewVersion(uid: string): number {
  return useSyncExternalStore(
    (listener) => {
      versionListeners.add(listener);
      return () => versionListeners.delete(listener);
    },
    () => previewVersion(uid),
  );
}

/** The server's base for a component, which redraws when it arrives or goes. */
export function useThumbServerBase(): string | null {
  return useSyncExternalStore(
    (listener) => {
      serverListeners.add(listener);
      return () => serverListeners.delete(listener);
    },
    () => serverBase,
  );
}

/**
 * Lazy, bounded thumbnail loader for the grid. Cells subscribe when they scroll
 * into view; requests are batched in small chunks and the decrypted data-URLs are
 * held in a small LRU, so total retained bytes stay bounded no matter how large
 * the library is. The sidecar serves repeats from its encrypted on-disk cache, so
 * re-entering a view is cheap.
 */
const cache = new Map<string, string | null>();
// Bounded by size, not by count: thumbnails run from a couple of KB to some 85 KB as a
// data URL, so a count either wastes room on small ones or overspends on large ones.
// The old 500-entry cap held too few to scroll back through a large library, and every
// tile came back one round trip late. Characters, which are bytes for a data URL.
const MAX_CHARS = 48 * 1024 * 1024;
let cachedChars = 0;
const subs = new Map<string, Set<(url: string | null) => void>>();
const pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let flushing = false;

function touch(uid: string, url: string | null): void {
  const previous = cache.get(uid);
  if (previous !== undefined) cachedChars -= previous?.length ?? 0;
  cache.delete(uid);
  cache.set(uid, url);
  cachedChars += url?.length ?? 0;
  while (cachedChars > MAX_CHARS && cache.size > 1) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cachedChars -= cache.get(oldest)?.length ?? 0;
    cache.delete(oldest);
  }
}

export function cachedThumbnail(uid: string): string | null | undefined {
  const hit = cache.get(uid);
  if (hit !== undefined) touch(uid, hit);
  return hit;
}

/**
 * Store a thumbnail resolved by an eager batch loader (`useThumbnails`) in the shared
 * cache, so the covers, the lazy grid and the lightbox fallback all draw from one warm
 * store. Without this, an eager view re-fetched every thumbnail on each revisit and they
 * popped in late even though they had just been on screen.
 */
export function putThumbnail(uid: string, url: string | null): void {
  touch(uid, url);
}

/** How many decrypted thumbnails are currently retained (for the debug HUD). */
export function thumbCacheSize(): number {
  return cache.size;
}

async function flush(): Promise<void> {
  timer = undefined;
  if (flushing) return; // one drain loop at a time; it re-reads `pending` each batch
  flushing = true;
  // A screen's worth: the sidecar answers every cached one at once and fetches only a
  // few uncached ones per call, so a photo-open still waits at most one short fetch.
  // The API itself caps at 30 ids.
  const BATCH = 30;
  while (pending.size > 0) {
    // Stand aside while the viewer is open: a photo-open needs the channel now, and
    // these thumbnails are for cells hidden behind it. Resumes the drain on close.
    while (isLightboxOpen()) {
      await new Promise((r) => setTimeout(r, 150));
    }
    // Newest-requested first, so the page you just scrolled to decrypts before the
    // rows queued earlier; and skip any that scrolled back out of view (no
    // subscribers), so no decrypt is spent on off-screen cells. New requests that
    // arrive mid-drain (you keep scrolling) are picked up on the next batch.
    const ordered = [...pending].reverse().filter((uid) => subs.has(uid));
    if (ordered.length === 0) {
      pending.clear();
      break;
    }
    const chunk = ordered.slice(0, BATCH);
    for (const uid of chunk) pending.delete(uid);
    try {
      const res = await rpc<{ uid: string; dataUrl: string | null }[]>("getThumbnails", {
        uids: chunk,
      });
      const answered = new Set<string>();
      for (const r of res) {
        answered.add(r.uid);
        touch(r.uid, r.dataUrl);
        const set = subs.get(r.uid);
        if (set) for (const cb of set) cb(r.dataUrl);
      }
      // Left for a later call by the sidecar's per-call fetch limit: still wanted, so
      // still queued. A call that answered nothing at all is a stall, not a limit, and
      // asking again at once would only spin.
      if (answered.size > 0) {
        for (const uid of chunk) if (!answered.has(uid) && subs.has(uid)) pending.add(uid);
      }
    } catch {
      /* one bad batch must not stop the rest */
    }
  }
  flushing = false;
}

/** Request a thumbnail for a now-visible cell. Returns an unsubscribe. */
export function requestThumbnail(uid: string, cb: (url: string | null) => void): () => void {
  const hit = cache.get(uid);
  if (hit !== undefined) {
    touch(uid, hit);
    cb(hit);
    return () => {};
  }
  let set = subs.get(uid);
  if (!set) {
    set = new Set();
    subs.set(uid, set);
  }
  set.add(cb);
  pending.add(uid);
  if (timer === undefined) timer = setTimeout(flush, 40);
  return () => {
    const s = subs.get(uid);
    if (s) {
      s.delete(cb);
      if (s.size === 0) subs.delete(uid);
    }
  };
}
