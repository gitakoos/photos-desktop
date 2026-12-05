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

import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { myFilesApi } from "../lib/myFilesApi";
import { thumbBatches } from "../lib/myFiles";

/**
 * The small pictures of My files tiles, asked for only as a tile comes near the screen, a
 * call at a time. A tile hands its element to `observe` with its uid in `data-thumb`.
 */
export function useMyFilesThumbs() {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  /** Items asked for that came back with no picture: they show their icon, not a placeholder. */
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const askAgain = useCallback((uids: string[]) => {
    for (const uid of uids) asked.current.delete(uid);
    setMissing((before) => (uids.some((uid) => before.has(uid)) ? new Set([...before].filter((uid) => !uids.includes(uid))) : before));
  }, []);
  const asked = useRef(new Set<string>());
  const queue = useRef<string[]>([]);
  const running = useRef(false);
  const live = useRef(true);
  const observer = useRef<IntersectionObserver | null>(null);

  const pump = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const [batch, ...rest] = thumbBatches(queue.current, asked.current);
        queue.current = rest.flat();
        if (!batch || !live.current) break;
        for (const uid of batch) asked.current.add(uid);
        const got = await myFilesApi.thumbs(batch).catch(() => ({}) as Record<string, string>);
        if (!live.current) break;
        if (Object.keys(got).length > 0) setThumbs((before) => ({ ...before, ...got }));
        const none = batch.filter((uid) => !got[uid]);
        if (none.length > 0) setMissing((before) => new Set([...before, ...none]));
      }
    } finally {
      running.current = false;
    }
  }, []);

  const watcher = useCallback((): IntersectionObserver => {
    observer.current ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const uid = (entry.target as HTMLElement).dataset.thumb;
          if (entry.isIntersecting && uid) {
            queue.current.push(uid);
            observer.current?.unobserve(entry.target);
          }
        }
        void pump();
      },
      { rootMargin: "300px" },
    );
    return observer.current;
  }, [pump]);

  // A picture made here of a file Drive keeps none of is ready: the tiles that asked for it ask again.
  useEffect(() => {
    const un = listen<unknown>("previews-kept", (e) => {
      const again = (Array.isArray(e.payload) ? e.payload : []).filter((uid): uid is string => typeof uid === "string" && asked.current.has(uid));
      if (again.length === 0) return;
      askAgain(again);
      queue.current.push(...again);
      void pump();
    });
    return () => {
      void un.then((f) => f());
    };
  }, [pump, askAgain]);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      observer.current?.disconnect();
      observer.current = null;
    };
  }, []);

  // A tile's ref is set before this component's effects run, so the observer is made on first use.
  const observe = useCallback(
    (el: HTMLElement | null) => {
      if (el?.dataset.thumb && !asked.current.has(el.dataset.thumb)) watcher().observe(el);
    },
    [watcher],
  );

  /** Asks for the pictures of items that are not tiles on the page, such as the viewer's strip. */
  const want = useCallback(
    (uids: string[]) => {
      queue.current.push(...uids.filter((uid) => !asked.current.has(uid)));
      void pump();
    },
    [pump],
  );

  /** Asks again for the picture of a file whose content changed. */
  const renew = useCallback(
    (uid: string) => {
      askAgain([uid]);
      queue.current.push(uid);
      void pump();
    },
    [pump, askAgain],
  );

  return { thumbs, missing, observe, want, renew };
}
