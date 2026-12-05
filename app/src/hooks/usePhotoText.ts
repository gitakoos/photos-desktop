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

// The photos whose words hold each quoted phrase of a search, asked of the sidecar, which keeps
// the text read in every photo and answers with the photos only.

import { useEffect, useMemo, useState } from "react";
import { rpc } from "../lib/rpc";

/** How long the typing rests before the phrases are looked up. */
const SETTLE_MS = 150;

export type PhotoTextHits = { phrase: string; keys: string[] }[];

/** The sidecar's answer for `phrases`: per phrase, the Drive link ids of the photos whose words hold it. */
export const searchPhotoText = (phrases: string[]): Promise<PhotoTextHits> => rpc<PhotoTextHits>("searchPhotoText", { phrases });

/** Builds the lookup a match asks: whether the photo of `uid` holds `phrase` in its words. */
export function hitsLookup(hits: PhotoTextHits): (phrase: string, uid: string) => boolean {
  const byPhrase = new Map(hits.map((h) => [h.phrase, new Set(h.keys)]));
  return (phrase, uid) => byPhrase.get(phrase)?.has(uid.slice(uid.indexOf("~") + 1)) ?? false;
}

/**
 * Whether a photo holds a phrase in its words, for the quoted `phrases` of the search; never while
 * `on` is false. The answer for the phrases typed before stays until the new one comes.
 */
export function usePhotoText(phrases: string[], on: boolean): (phrase: string, uid: string) => boolean {
  const key = on ? phrases.join("\u0000") : "";
  const [hits, setHits] = useState<PhotoTextHits>([]);
  useEffect(() => {
    if (!key) {
      setHits([]);
      return;
    }
    let live = true;
    const id = window.setTimeout(() => {
      searchPhotoText(key.split("\u0000")).then(
        (answer) => live && setHits(answer),
        () => live && setHits([]),
      );
    }, SETTLE_MS);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [key]);
  return useMemo(() => hitsLookup(hits), [hits]);
}
