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

// The SDK keeps a shared list for the client's life unless a Drive event clears it, so each read asks the server.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { isStall, SDK_STALL_MS, withStallGuard } from "./stallGuard.ts";
import { isTransient } from "./transient.ts";

/** What the server lists as shared now, and the uids of the shares that would not load. */
export type SharedRead = { nodes: any[]; failedUids: string[] };

/** The SDK's own errors a single share can fail with while the rest still load. */
const SHARE_ERRORS = new Set(["ProtonDriveError", "ValidationError", "ServerError", "DecryptionError", "IntegrityError"]);

/** Volumes read at once. */
const VOLUME_READS = 4;

const volumeOf = (uid: string): string => (uid.includes("~") ? uid.slice(0, uid.indexOf("~")) : "");

/** Whether `e` is a failure of one share's own volume, rather than of the connection or of something unknown. */
export function isShareFailure(e: unknown): boolean {
  if (!e || typeof e !== "object" || isTransient(e) || isStall(e)) return false;
  if (!SHARE_ERRORS.has(String((e as any).name))) return false;
  const cause = (e as any).cause;
  const causes: unknown[] = Array.isArray(cause) ? cause : cause ? [cause] : [];
  return causes.every((c) => !isTransient(c) && !isStall(c));
}

/**
 * Reads what is shared with this account (`withMe`) or what it shares out, fresh from the server.
 * The list of uids failing throws. A volume whose nodes fail with a share's own error names its uids
 * in `failedUids`; any other failure throws. A node the server no longer has is left out.
 */
export async function readSharedNodes(client: any, withMe: boolean, signal?: AbortSignal): Promise<SharedRead> {
  const label = withMe ? "iterateSharedWithMeNodeUids" : "iterateSharedNodeUids";
  const feed = withMe ? client.iterateSharedWithMeNodeUids(signal) : client.iterateSharedNodeUids(signal);
  const uids: string[] = [];
  const seen = new Set<string>();
  for await (const uid of withStallGuard(feed as AsyncIterable<unknown>, SDK_STALL_MS, label)) {
    if (signal?.aborted) throw new Error("cancelled");
    if (typeof uid === "string" && !seen.has(uid)) {
      seen.add(uid);
      uids.push(uid);
    }
  }
  const byVolume = new Map<string, string[]>();
  for (const uid of uids) {
    const group = byVolume.get(volumeOf(uid));
    if (group) group.push(uid);
    else byVolume.set(volumeOf(uid), [uid]);
  }
  const loaded = new Map<string, any>();
  const failedUids: string[] = [];
  const groups = [...byVolume.values()];
  const readVolume = async (group: string[]) => {
    try {
      const nodes = client.iterateNodes(group, signal) as AsyncIterable<any>;
      for await (const node of withStallGuard(nodes, SDK_STALL_MS, `iterateNodes(${label})`)) {
        if (signal?.aborted) throw new Error("cancelled");
        if (node && typeof node.uid === "string" && !node.missingUid) loaded.set(node.uid, node);
      }
    } catch (e) {
      if (!isShareFailure(e)) throw e;
      failedUids.push(...group.filter((uid) => !loaded.has(uid)));
    }
  };
  let next = 0;
  const worker = async () => {
    while (next < groups.length) await readVolume(groups[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(VOLUME_READS, groups.length) }, worker));
  return { nodes: uids.filter((uid) => loaded.has(uid)).map((uid) => loaded.get(uid)), failedUids };
}

/** The fresh rows, plus the earlier row of each share that would not load this time. */
export function keepFailedShares<T extends { uid: string }>(
  fresh: T[],
  failedUids: string[],
  previous: ReadonlyMap<string, T> | null,
): T[] {
  const out = [...fresh];
  const seen = new Set(fresh.map((r) => r.uid));
  for (const uid of failedUids) {
    const row = previous?.get(uid);
    if (row && !seen.has(uid)) {
      seen.add(uid);
      out.push(row);
    }
  }
  return out;
}
