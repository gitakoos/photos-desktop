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

import type { UploadItem } from "../hooks/useUploads";

type InFlight = Pick<UploadItem, "status" | "size" | "sent" | "compressing" | "share">;

/** How far a file going up is: its share over every step when known, else its bytes sent over its size. */
function movingShare(it: InFlight): number {
  if (it.status !== "uploading") return 0;
  if (it.share !== undefined) return Math.min(1, Math.max(0, it.share));
  if (it.compressing !== undefined || !it.size || !it.sent) return 0;
  return Math.min(1, it.sent / it.size);
}

/** How far the queue is, 0..1: every finished file, plus the share of each one going up now. */
export function uploadFraction(settled: number, total: number, items: readonly InFlight[]): number {
  if (total <= 0) return 0;
  const moving = items.reduce((sum, it) => sum + movingShare(it), 0);
  return Math.min(1, Math.max(0, (settled + moving) / total));
}

/** One queue as the page sums it up: its file counts, its weight and the part done when known, and its files going up. */
export type QueueProgress = { files: number; settled: number; weightTotal: number; weightDone: number; moving: readonly InFlight[] };

/** How far the queues shown are, by weight when every one with files knows it, else by files. */
export function queuesFraction(queues: readonly QueueProgress[]): number {
  const active = queues.filter((q) => q.files > 0);
  const total = active.reduce((sum, q) => sum + q.weightTotal, 0);
  if (active.length > 0 && active.every((q) => q.weightTotal > 0)) {
    return Math.min(1, Math.max(0, active.reduce((sum, q) => sum + q.weightDone, 0) / total));
  }
  const files = active.reduce((sum, q) => sum + q.files, 0);
  const settled = active.reduce((sum, q) => sum + q.settled, 0);
  return uploadFraction(settled, files, active.flatMap((q) => q.moving));
}

export const countUploading = (items: readonly Pick<UploadItem, "status">[]): number =>
  items.reduce((n, it) => n + (it.status === "uploading" ? 1 : 0), 0);

export const SPEED_WINDOW_MS = 5000;
const SPEED_MIN_SPAN_MS = 1000;

/** One file as the speed reading sees it; `id` must stay the same for the file across readings. */
export type SpeedRow = { id: string; status: UploadItem["status"]; size?: number; sent?: number };

type Seen = { sent: number; size: number };

export type SpeedState = {
  seen: ReadonlyMap<string, Seen>;
  bytes: number;
  samples: readonly { atMs: number; bytes: number }[];
};

export const NO_SPEED: SpeedState = { seen: new Map(), bytes: 0, samples: [] };

/** The next speed state after one reading of the queue at `nowMs`; bytes count once, also across a file finishing. */
export function sampleSpeed(state: SpeedState, rows: readonly SpeedRow[], nowMs: number): SpeedState {
  const moving = rows.filter((r) => r.status === "uploading" && r.sent !== undefined);
  if (moving.length === 0) return NO_SPEED;
  const first = state.samples.length === 0;
  const byId = new Map(rows.map((r) => [r.id, r]));
  let bytes = state.bytes;
  for (const [id, was] of state.seen) {
    const now = byId.get(id);
    if (now?.status === "uploading") continue;
    if (!now || now.status === "done") bytes += Math.max(0, was.size - was.sent);
  }
  const seen = new Map<string, Seen>();
  for (const r of moving) {
    const sent = r.sent ?? 0;
    const was = state.seen.get(r.id);
    if (was) bytes += Math.max(0, sent - was.sent);
    else if (!first) bytes += sent;
    seen.set(r.id, { sent, size: r.size ?? sent });
  }
  const samples = [...state.samples.filter((s) => nowMs - s.atMs <= SPEED_WINDOW_MS), { atMs: nowMs, bytes }];
  return { seen, bytes, samples };
}

/** Bytes a second over the last few seconds, or null before a second of readings is in. */
export function speedOf(state: SpeedState): number | null {
  const [oldest] = state.samples;
  const newest = state.samples[state.samples.length - 1];
  if (!oldest || !newest || newest.atMs - oldest.atMs < SPEED_MIN_SPAN_MS) return null;
  return ((newest.bytes - oldest.bytes) * 1000) / (newest.atMs - oldest.atMs);
}
