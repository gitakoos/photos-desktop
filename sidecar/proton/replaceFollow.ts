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

// Finds the photo that took a trashed photo's place on another device: by its replaces mark, or unmarked by name, capture time and timing.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { join } from "node:path";

import { contentHashOf, photoRootHashKey } from "./importMatch.ts";
import { activeRevisionOf, nodeName, toMillis } from "./nodes.ts";
import { linkOf, replacedLinkOf } from "./replacesMarker.ts";
import { SDK_STALL_MS, withStallGuard } from "./stallGuard.ts";
import { REPLACE_FOLLOW_FILE, REPLACE_MARKS_FILE, readSealedOrSetAside, rethrowLocked, storeDir, writeSealedAtomic } from "./store.ts";

/** How close to the original going to the trash a photo of its name must have gone up, with no mark. */
export const UNMARKED_WINDOW_MS = 10 * 60_000;

/** How long after a photo marked as replacing another went up that other may go to the trash, for the mark to count. */
export const REPLACE_WINDOW_MS = 12 * 3_600_000;

/** Clocks of the device that uploaded and of Drive may differ by this much. */
const CLOCK_SLACK_MS = 5 * 60_000;

/** How many replacements in a row are followed, a copy replaced again in turn. */
const MAX_HOPS = 8;

/** Photos of one capture time read as possible replacements, at most. */
const SAME_CAPTURE_MAX = 50;

/** Names asked about in one call. */
const NAMES_PER_CALL = 50;

/** Followed replacements remembered at most; the oldest go first. */
export const MAX_FOLLOWED = 2000;

export type Found = { oldUid: string; newUid: string; by: "mark" | "name" };

export type FollowDeps = {
  photos: any;
  /** The photos out of the trash with any of these names, or null when that cannot be asked. */
  sameNamed: (names: string[]) => Promise<string[] | null>;
  /** The marks seen in the library, link id of a replaced photo to the uid marked as replacing it. */
  marks?: () => Map<string, string>;
  /** The photos in the timeline as last listed taken at this time (ms), whatever their name. */
  sameCaptured?: (captureMs: number) => string[];
  stallMs?: number;
};

/** The names a replacement of `name` may go up under: its own, and its stem with each format a replacement is written in. */
export function nameVariants(name: string): string[] {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return [...new Set([name, ...["jpg", "jpeg", "png", "webp", "mp4"].map((ext) => `${stem}.${ext}`)])];
}

async function readNodes(photos: any, uids: string[], idleMs: number): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  for (let at = 0; at < uids.length; at += 200) {
    for await (const node of withStallGuard(photos.iterateNodes(uids.slice(at, at + 200)), idleMs, "iterateNodes(replaceFollow)")) {
      const n = node as any;
      if (n?.uid && !n.missingUid) out.set(n.uid, n);
    }
  }
  return out;
}

const markOf = (node: any): string | null => replacedLinkOf(activeRevisionOf(node)?.claimedAdditionalMetadata);

const digestOf = (node: any): string | null => {
  const sha1 = activeRevisionOf(node)?.claimedDigests?.sha1;
  return typeof sha1 === "string" && sha1.length > 0 ? sha1.toLowerCase() : null;
};

const captureOf = (node: any): number => toMillis(node?.photo?.captureTime);

/** The uid of the link `link` on the volume of `uid`: a replacement stays on its original's volume. */
export function uidOnVolumeOf(uid: string, link: string): string {
  const at = uid.indexOf("~");
  return at > 0 ? `${uid.slice(0, at)}~${link}` : link;
}

/** `prev` went to the trash after `next` went up, within REPLACE_WINDOW_MS: a copy left beside a photo keeps its mark. */
function tookPlaceOf(prev: any, next: any): boolean {
  const trashed = toMillis(prev?.trashTime);
  const created = toMillis(next?.creationTime);
  return trashed > 0 && created > 0 && trashed >= created - CLOCK_SLACK_MS && trashed - created <= REPLACE_WINDOW_MS;
}

/** By mark (through chains), else the one live unmarked photo of the same name and capture with other bytes, within UNMARKED_WINDOW_MS. */
export function replacementOf(old: any, candidates: any[], indexed: Map<string, string> = new Map()): Found | null {
  const byUid = new Map(candidates.map((c) => [c.uid, c]));
  let prev = old;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const link = linkOf(String(prev.uid));
    const marked = candidates.filter((c) => c.uid !== prev.uid && c.uid !== old.uid && markOf(c) === link);
    const next = marked.length === 1 ? marked[0] : marked.length === 0 ? byUid.get(indexed.get(link) ?? "") : undefined;
    if (!next || markOf(next) !== link || !tookPlaceOf(prev, next)) break;
    if (!next.trashTime) return { oldUid: old.uid, newUid: next.uid, by: "mark" };
    prev = next;
  }
  const trashedMs = toMillis(old.trashTime);
  const name = nodeName(old);
  const capture = captureOf(old);
  const digest = digestOf(old);
  if (trashedMs <= 0 || !name || capture <= 0 || !digest) return null;
  const unmarked = candidates.filter(
    (c) =>
      c.uid !== old.uid &&
      !c.trashTime &&
      markOf(c) === null &&
      nodeName(c) === name &&
      captureOf(c) === capture &&
      digestOf(c) !== null &&
      digestOf(c) !== digest &&
      Math.abs(toMillis(c.creationTime) - trashedMs) <= UNMARKED_WINDOW_MS,
  );
  return unmarked.length === 1 ? { oldUid: old.uid, newUid: unmarked[0].uid, by: "name" } : null;
}

/** Null when the name lookup cannot be asked; trashed middles of a chain are included. */
async function chainNodes(deps: FollowDeps, olds: any[]): Promise<Map<string, any> | null> {
  const idleMs = deps.stallMs ?? SDK_STALL_MS;
  const indexed = deps.marks?.() ?? new Map<string, string>();
  const names = [...new Set(olds.flatMap((n) => (nodeName(n) ? nameVariants(nodeName(n)) : [])))];
  const wanted = new Set<string>();
  for (let at = 0; at < names.length; at += NAMES_PER_CALL) {
    const uidsNamed = await deps.sameNamed(names.slice(at, at + NAMES_PER_CALL));
    if (uidsNamed === null) return null;
    for (const uid of uidsNamed) wanted.add(uid);
  }
  const nodes = new Map<string, any>(olds.map((n) => [n.uid, n]));
  const follow = (node: any) => {
    const forward = indexed.get(linkOf(String(node.uid)));
    if (forward && !nodes.has(forward)) wanted.add(forward);
    const back = markOf(node);
    const middle = back ? uidOnVolumeOf(String(node.uid), back) : null;
    if (middle && !nodes.has(middle)) wanted.add(middle);
  };
  olds.forEach(follow);
  for (const old of olds) {
    const capture = captureOf(old);
    if (capture > 0) for (const uid of (deps.sameCaptured?.(capture) ?? []).slice(0, SAME_CAPTURE_MAX)) if (!nodes.has(uid)) wanted.add(uid);
  }
  for (let round = 0; round <= MAX_HOPS && wanted.size > 0; round++) {
    const batch = [...wanted].filter((uid) => !nodes.has(uid));
    wanted.clear();
    for (const [uid, node] of await readNodes(deps.photos, batch, idleMs)) {
      nodes.set(uid, node);
      follow(node);
    }
  }
  return nodes;
}

/** For each of `uids` in the Drive trash, the photo that took its place, where one did. Null when it cannot be told now. */
export async function findReplacements(deps: FollowDeps, uids: string[]): Promise<Found[] | null> {
  const idleMs = deps.stallMs ?? SDK_STALL_MS;
  if (uids.length === 0) return [];
  const olds = [...(await readNodes(deps.photos, [...new Set(uids)], idleMs)).values()].filter((n) => n.trashTime);
  if (olds.length === 0) return [];
  const nodes = await chainNodes(deps, olds);
  if (nodes === null) return null;
  const candidates = [...nodes.values()];
  const indexed = deps.marks?.() ?? new Map<string, string>();
  return olds.map((old) => replacementOf(old, candidates, indexed)).filter((f): f is Found => f !== null);
}

/** drop: already went through; replace: original live; conflict: replaced elsewhere; upload: only copy of the edit; wait: Drive unreachable. */
export async function stagedReplaceNext(
  deps: FollowDeps,
  uid: string,
  stagedSha1: string,
): Promise<"drop" | "replace" | "conflict" | "upload" | "wait"> {
  let old: any;
  let nodes: Map<string, any> | null;
  try {
    old = (await readNodes(deps.photos, [uid], deps.stallMs ?? SDK_STALL_MS)).get(uid);
    if (!old) return "upload";
    if (!old.trashTime) return "replace";
    nodes = await chainNodes(deps, [old]);
  } catch {
    return "wait";
  }
  if (nodes === null) return "wait";
  const link = linkOf(String(old.uid));
  const direct = [...nodes.values()].filter((n) => n.uid !== old.uid && markOf(n) === link);
  if (stagedSha1 && direct.some((n) => digestOf(n) === stagedSha1.toLowerCase())) return "drop";
  const indexed = deps.marks?.() ?? new Map<string, string>();
  return replacementOf(old, [...nodes.values()], indexed)?.by === "mark" ? "conflict" : "upload";
}

/** The photos out of the trash on the photos volume with any of `names`, by Proton's name lookup; null when the SDK cannot be asked. */
export async function sameNamedPhotos(client: any, names: string[]): Promise<string[] | null> {
  try {
    const timeline = client?.photos?.timeline;
    const key = await photoRootHashKey(client);
    if (!key || typeof timeline?.apiService?.checkPhotoDuplicates !== "function") return null;
    const { volumeId } = await timeline.photoShares.getRootIDs();
    const hashes = new Set(names.map((name) => contentHashOf(name, key)));
    const answer: any[] = await timeline.apiService.checkPhotoDuplicates(volumeId, [...hashes]);
    return answer.filter((d) => hashes.has(d?.nameHash) && typeof d?.nodeUid === "string").map((d) => d.nodeUid);
  } catch (e) {
    process.stderr.write(`[replacefollow] the name lookup failed: ${(e as Error)?.name ?? "error"}\n`);
    return null;
  }
}

/** Acts on each replacement not followed before and notes it followed; answers how many were acted on. */
export function followEach(found: Found[], followed: Pick<Followed, "has" | "add">, act: (f: Found) => void): number {
  let acted = 0;
  for (const f of found) {
    if (followed.has(f.newUid)) continue;
    act(f);
    acted++;
    try {
      followed.add(f.newUid);
    } catch {
      /* locked: found again next time, and acting again changes nothing */
    }
  }
  return acted;
}

/** The link ids of the replacements already followed, newest last. */
export class Followed {
  private ids: string[] | null = null;

  constructor(private readonly file = () => join(storeDir(), REPLACE_FOLLOW_FILE)) {}

  private load(): string[] {
    if (this.ids) return this.ids;
    try {
      const raw = readSealedOrSetAside(this.file());
      const parsed = raw ? JSON.parse(raw.toString("utf8")) : [];
      this.ids = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch (e) {
      rethrowLocked(e);
      this.ids = [];
    }
    return this.ids;
  }

  has(newUid: string): boolean {
    return this.load().includes(linkOf(newUid));
  }

  add(newUid: string): void {
    const ids = this.load().filter((id) => id !== linkOf(newUid));
    ids.push(linkOf(newUid));
    while (ids.length > MAX_FOLLOWED) ids.shift();
    this.ids = ids;
    writeSealedAtomic(this.file(), Buffer.from(JSON.stringify(ids), "utf8"));
  }

  /** Forgets what was read, for a store that was wiped or changed under it. */
  forget(): void {
    this.ids = null;
  }
}

/** Marks indexed at most; the oldest go first. */
export const MAX_MARKS = 5000;

/** Link id of a replaced photo to the uid marked as replacing it, sealed: finds a replacement under any name and through chains. */
export class ReplaceMarks {
  private marks: Map<string, string> | null = null;

  constructor(private readonly file = () => join(storeDir(), REPLACE_MARKS_FILE)) {}

  private load(): Map<string, string> {
    if (this.marks) return this.marks;
    try {
      const raw = readSealedOrSetAside(this.file());
      const parsed = raw ? JSON.parse(raw.toString("utf8")) : [];
      this.marks = new Map(
        Array.isArray(parsed)
          ? parsed.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string")
          : [],
      );
    } catch (e) {
      rethrowLocked(e);
      this.marks = new Map();
    }
    return this.marks;
  }

  snapshot(): Map<string, string> {
    return new Map(this.load());
  }

  /** Notes the marks the given nodes carry; answers the ones not noted before, as the uid of the photo marked as replaced and the marked one. */
  noteFrom(nodes: any[]): [string, string][] {
    const marks = this.load();
    const added: [string, string][] = [];
    for (const node of nodes) {
      const link = markOf(node);
      if (!link || !node?.uid || marks.get(link) === node.uid) continue;
      marks.delete(link);
      marks.set(link, String(node.uid));
      added.push([uidOnVolumeOf(String(node.uid), link), String(node.uid)]);
    }
    if (added.length === 0) return added;
    while (marks.size > MAX_MARKS) marks.delete(marks.keys().next().value as string);
    writeSealedAtomic(this.file(), Buffer.from(JSON.stringify([...marks]), "utf8"));
    return added;
  }

  /** Reads the given photos and notes the marks they carry. */
  async noteUids(photos: any, uids: string[], idleMs = SDK_STALL_MS): Promise<[string, string][]> {
    if (uids.length === 0) return [];
    return this.noteFrom([...(await readNodes(photos, [...new Set(uids)], idleMs)).values()]);
  }

  forget(): void {
    this.marks = null;
  }
}
