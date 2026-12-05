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

import { useLayoutEffect, useRef } from "react";

/** The photo the viewer is on, and the index it was set to. While the photo is out of the list for a
 *  moment, it is the photo the viewer waits to get back to. */
export interface OpenPhoto {
  uid: string;
  idx: number;
}

/**
 * Where the viewer belongs once its list changed, and the photo it is on from then. The viewer holds
 * an index, so a list that reloads, re-sorts or gains a photo before the open one would move it onto
 * another photo; this keeps it on the same photo. A list that loses the open photo for a moment keeps
 * the viewer in range and waiting for it, so it goes back to that photo when the list has it again
 * rather than taking the one that slid into its place. Only an index set on purpose since the last
 * commit, or a closed viewer, lets go of it.
 */
export function followOpenPhoto(
  last: OpenPhoto | null,
  idx: number | null,
  list: readonly { uid: string }[],
): { idx: number | null; open: OpenPhoto | null } {
  if (idx === null) return { idx: null, open: null };
  if (last === null || idx !== last.idx) {
    const uid = list[idx]?.uid;
    return { idx, open: uid !== undefined ? { uid, idx } : null };
  }
  if (list[idx]?.uid === last.uid) return { idx, open: last };
  const at = list.findIndex((it) => it.uid === last.uid);
  if (at >= 0) return { idx: at, open: { uid: last.uid, idx: at } };
  if (list.length === 0) return { idx: null, open: null };
  const inRange = Math.min(idx, list.length - 1);
  return { idx: inRange, open: { uid: last.uid, idx: inRange } };
}

/** Keeps an index-held viewer on the photo it showed when [list] reloads, re-sorts or drops it for a
 *  moment. Call it before any effect that moves the viewer on purpose after a list change, so that
 *  move wins. */
export function useFollowOpenPhoto(
  idx: number | null,
  setIdx: (idx: number | null) => void,
  list: readonly { uid: string }[],
): void {
  const open = useRef<OpenPhoto | null>(null);
  useLayoutEffect(() => {
    const next = followOpenPhoto(open.current, idx, list);
    open.current = next.open;
    if (next.idx !== idx) setIdx(next.idx);
  }, [idx, list, setIdx]);
}
