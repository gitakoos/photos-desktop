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

// The trash of My files and of the account's computers: the Drive trash also holds the app's own folder, never touched here.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { APP_FOLDER } from "./driveData.ts";
import { listDevices } from "./myFilesDevices.ts";
import { onOtherVolume, volumeOf } from "./myFilesShared.ts";
import { collectResults, nodeName, toMillis, type NodeOpResult } from "./nodes.ts";
import { SDK_STALL_MS, withStallGuard } from "./stallGuard.ts";
import { trashSizeOf, type TrashItem } from "./trash.ts";

const DEEPEST = 256;

/** Uids of the trash split by where they were trashed from: the photos volume, or My files. */
export function byVolume(uids: string[], photosRootUid: string): { photos: string[]; files: string[] } {
  const photos: string[] = [];
  const files: string[] = [];
  const own = volumeOf(photosRootUid);
  for (const uid of uids) (own && volumeOf(uid) && volumeOf(uid) !== own ? files : photos).push(uid);
  return { photos, files };
}

async function trashedUids(client: any, signal?: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  for await (const uid of withStallGuard(client.iterateTrashedNodeUids(signal), SDK_STALL_MS, "iterateTrashedNodeUids(my files)")) {
    if (typeof uid === "string") out.push(uid);
  }
  return out;
}

/** Where a folder lies: in My files, on a computer (its name, then the folders down to it), or out of reach. */
type Place = { mine: boolean; path: string[] | null };

const OUTSIDE: Place = { mine: false, path: null };
const IN_MY_FILES: Place = { mine: true, path: null };
const MY_FILES_ROOT: Place = { mine: true, path: null };

/** The place of `node`, which lies in a folder whose place is `place`. */
function within(place: Place, node: any): Place {
  if (place === MY_FILES_ROOT) return node.type === "folder" && nodeName(node) === APP_FOLDER ? OUTSIDE : IN_MY_FILES;
  return place.path ? { mine: place.mine, path: [...place.path, nodeName(node) || "Unnamed"] } : place;
}

/**
 * Whether a trashed node came out of My files or a computer, and not out of the app's own folder,
 * with the computer and folders it was in; null when a folder on the way could not be read, or the
 * computers were not known. `seen` caches each folder's place.
 */
async function originOf(client: any, node: any, rootUid: string, devices: Map<string, string> | null, seen: Map<string, Place>): Promise<{ mine: boolean; origin?: string[] } | null> {
  const above: any[] = [];
  let at: any = node;
  let top: Place | null = null;
  for (let depth = 0; depth < DEEPEST; depth++) {
    const parentUid: unknown = at.parentUid;
    if (typeof parentUid !== "string" || !parentUid) {
      if (at === node) top = OUTSIDE;
      else {
        if (!devices) return null;
        const device = devices.get(String(at.uid));
        top = device === undefined ? OUTSIDE : { mine: true, path: [device] };
        seen.set(String(at.uid), top);
        above.pop();
      }
      break;
    }
    if (parentUid === rootUid) {
      top = MY_FILES_ROOT;
      break;
    }
    const known = seen.get(parentUid);
    if (known !== undefined) {
      top = known;
      break;
    }
    at = await client.getNode(parentUid).catch(() => null);
    if (!at) return null;
    above.push(at);
  }
  if (!top) return null;
  let place = top;
  for (let i = above.length - 1; i >= 0; i--) {
    place = within(place, above[i]);
    seen.set(String(above[i].uid), place);
  }
  if (place === MY_FILES_ROOT) return { mine: within(place, node).mine };
  return place.path ? { mine: place.mine, origin: place.path } : { mine: place.mine };
}

/** The account's computers by their root folder, with their names; null when they could not be read. */
async function deviceRoots(client: any, signal?: AbortSignal): Promise<Map<string, string> | null> {
  try {
    return new Map((await listDevices(client, signal)).filter((d) => d.rootFolderUid).map((d) => [d.rootFolderUid, d.name]));
  } catch {
    return null;
  }
}

/** The trashed nodes among `uids` that came out of My files or a computer, each with where it was, and the uids whose answer is not known for now. */
async function sortOut(client: any, uids: string[], signal?: AbortSignal): Promise<{ mine: { node: any; origin?: string[] }[]; unsure: Set<string> }> {
  const mine: { node: any; origin?: string[] }[] = [];
  const unsure = new Set<string>();
  if (uids.length === 0) return { mine, unsure };
  const rootUid = String((await client.getMyFilesRootFolder()).uid);
  const own = uids.filter((uid) => !onOtherVolume(uid, rootUid));
  if (own.length === 0) return { mine, unsure };
  const seen = new Map<string, Place>();
  let devices: Map<string, string> | null | undefined;
  const computers = async () => {
    if (devices === undefined) devices = await deviceRoots(client, signal);
    return devices;
  };
  for await (const node of withStallGuard(client.iterateNodes(own, signal), SDK_STALL_MS, "iterateNodes(my files trash)")) {
    const n = node as any;
    if (!n || n.missingUid) continue;
    let answer = await originOf(client, n, rootUid, devices ?? null, seen);
    if (answer === null && devices === undefined) answer = await originOf(client, n, rootUid, await computers(), seen);
    if (answer === null) unsure.add(String(n.uid));
    else if (answer.mine) mine.push({ node: n, ...(answer.origin ? { origin: answer.origin } : {}) });
  }
  return { mine, unsure };
}

/** The trashed nodes among `uids` that came out of My files. */
async function mineOf(client: any, uids: string[], signal?: AbortSignal): Promise<any[]> {
  return (await sortOut(client, uids, signal)).mine.map((m) => m.node);
}

/**
 * What earlier reads found for each trashed uid: its item, or null for one not of My files. A node
 * cannot change while it is in the trash, so only uids new to it are decrypted and walked again.
 */
export type MyFilesTrashKnown = Map<string, TrashItem | null>;

/** Everything trashed out of My files and the account's computers, the most recently trashed first; `known` carries what earlier reads found. */
export async function listMyFilesTrash(client: any, signal?: AbortSignal, known: MyFilesTrashKnown = new Map()): Promise<TrashItem[]> {
  const uids = await trashedUids(client, signal);
  const present = new Set(uids);
  for (const uid of [...known.keys()]) if (!present.has(uid)) known.delete(uid);
  const fresh = uids.filter((uid) => !known.has(uid));
  const { mine: found, unsure } = await sortOut(client, fresh, signal);
  const mine = new Set<string>();
  /** Found now but not kept: a name that would not decrypt is read again next time. */
  const shown = new Map<string, TrashItem>();
  for (const { node: n, origin } of found) {
    if (typeof n.uid !== "string" || typeof n.type !== "string") continue;
    mine.add(n.uid);
    (n.name?.ok === false ? shown : known).set(n.uid, {
      uid: n.uid,
      name: nodeName(n),
      type: n.type,
      mediaType: typeof n.mediaType === "string" ? n.mediaType : null,
      captureTime: toMillis(n.trashTime) || toMillis(n.modificationTime),
      tags: [],
      size: n.type === "file" ? trashSizeOf(n) : 0,
      ...(origin ? { origin } : {}),
    });
  }
  for (const uid of fresh) if (!mine.has(uid) && !unsure.has(uid)) known.set(uid, null);
  const out = uids.map((uid) => known.get(uid) ?? shown.get(uid)).filter((item): item is TrashItem => !!item);
  out.sort((a, b) => b.captureTime - a.captureTime);
  return out;
}

/** Puts the items of My files and the computers among `uids` that are still in the trash back where they were trashed from. */
export async function restoreMyFiles(client: any, uids: string[]): Promise<NodeOpResult[]> {
  const wanted = new Set(uids);
  const still = (await trashedUids(client)).filter((uid) => wanted.has(uid));
  const mine = (await mineOf(client, still)).map((n) => n.uid as string);
  return mine.length > 0 ? collectResults(client.restoreNodes(mine)) : [];
}

/** Destroys for good only the items of My files and the computers among `uids` still in the trash. */
export async function deleteMyFilesForever(client: any, uids: string[]): Promise<NodeOpResult[]> {
  const wanted = new Set(uids);
  const still = (await trashedUids(client)).filter((uid) => wanted.has(uid));
  const mine = (await mineOf(client, still)).map((n) => n.uid as string);
  return mine.length > 0 ? collectResults(client.deleteNodes(mine)) : [];
}

/** How many of `uids` the Drive trash still holds, read without decrypting any. */
export async function countMyFilesTrashed(client: any, uids: string[]): Promise<number> {
  const wanted = new Set(uids);
  return (await trashedUids(client)).filter((uid) => wanted.has(uid)).length;
}
