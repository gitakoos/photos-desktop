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

// Grouping faces into people, by the Android app's rules and with its numbers, so a library
// grouped here and on the phone comes out alike. The embeddings are unit length, so the cosine
// of two is their dot product.
//
// A group is held by up to FACE_CLUSTER_EXEMPLARS anchor faces, its clearest, and a face joins
// by its best match to any of them. A weak face (low score, blurred, turned) must clear a
// stricter bar, so it can join an obvious match but never bridge two people. A merge pass then
// folds together groups whose mean directions are the same person split in two.
// One person shows once on a photo: no group holds two faces of one photo, and groups sharing a photo never fold.

/** Two confident faces at least this close are the same person. */
export const FACE_CLUSTER_THRESHOLD = 0.58;
/** What a weak face must clear on top of that. */
export const FACE_CLUSTER_STRICT_DELTA = 0.08;
/** Two groups whose mean directions are this close are one person. */
export const FACE_CLUSTER_MERGE_THRESHOLD = 0.58;
/** How close an unnamed group must be to a named person to be offered as that person. */
export const FACE_SUGGEST_THRESHOLD = 0.45;
/** Components of an embedding. */
export const FACE_EMBEDDING_DIM = 512;
/** Anchor faces kept per group. */
export const FACE_CLUSTER_EXEMPLARS = 5;
/** Past this many groups a face that matches none is left over rather than opening another. */
export const MAX_CLUSTERS = 2000;
/** Above this many groups the merge pass, cubic in their number, is skipped. */
export const MERGE_MAX_CLUSTERS = 400;
/** Photos a group must appear in before it is shown as someone to name. */
export const MIN_FACES_TO_SHOW_PERSON = 2;

export type FaceSample = {
  embedding: Float32Array;
  score: number;
  /** Clear enough to anchor a group (see `isConfidentFace`). */
  confident: boolean;
  /** Confirmed by hand as a named person. */
  confirmed: boolean;
  /** The photo the face sits on; a face without one is never kept from a group by its photo. */
  uid?: string;
};

/** How long a long face loop runs before the rest of the process gets its turn. */
export const SLICE_MS = 8;

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

let sliceMs = SLICE_MS;

/** Sets how long the long face loops run between turns; Infinity runs them straight through, for a reference run. */
export function setSliceMs(ms: number): void {
  sliceMs = ms;
}

/**
 * Asked between the steps of a long loop: once `sliceMs` has gone by since the last turn, answers a
 * wait that lets the rest of the process run (the window's calls, the thumbnail server). Undefined
 * otherwise, so a short loop runs straight through and costs nothing.
 */
export function timeSlicer(ms = sliceMs, now: () => number = () => performance.now()): () => Promise<void> | undefined {
  let since = now();
  return () => {
    if (now() - since < ms) return undefined;
    return nextTurn().then(() => {
      since = now();
    });
  };
}

/**
 * A long loop written as steps that is told at each step whether the rest of the process gets its
 * turn there: a `yield` answers true when it does. The loop then hands back what it holds, yields
 * once more, and reads the world again when it is resumed after the turn.
 */
export type Pausable<T> = Generator<void, T, boolean>;

/** Runs a pausable loop straight through: no turn is ever given. */
export function runPausable<T>(steps: Pausable<T>): T {
  for (;;) {
    const step = steps.next(false);
    if (step.done) return step.value;
  }
}

/** Runs a pausable loop, giving the rest of the process its turn as `slice` says. */
export async function runPausableSliced<T>(
  steps: Pausable<T>,
  slice: () => Promise<void> | undefined = timeSlicer(),
): Promise<T> {
  let step = steps.next(false);
  for (;;) {
    if (step.done) return step.value;
    const turn = slice();
    if (!turn) {
      step = steps.next(false);
      continue;
    }
    step = steps.next(true);
    await turn;
    if (step.done) return step.value;
    step = steps.next(false);
  }
}

/** Runs a loop written as steps straight through. */
function runSteps<T>(steps: Generator<void, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Runs a loop written as steps, giving the rest of the process its turn as `slice` says. */
async function runStepsSliced<T>(steps: Generator<void, T>, slice: () => Promise<void> | undefined): Promise<T> {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    const turn = slice();
    if (turn) await turn;
  }
}

export function dot(a: Float32Array, b: Float32Array): number {
  // Four sums side by side: the grouping spends nearly all its time here.
  const n = a.length;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let i = 0;
  for (; i + 3 < n; i += 4) {
    s0 += a[i] * b[i];
    s1 += a[i + 1] * b[i + 1];
    s2 += a[i + 2] * b[i + 2];
    s3 += a[i + 3] * b[i + 3];
  }
  for (; i < n; i++) s0 += a[i] * b[i];
  return s0 + s1 + s2 + s3;
}

/** The unit-length mean of `vectors`, a group's direction; all zeros when there is none. */
export function meanDirection(vectors: Float32Array[], dim = FACE_EMBEDDING_DIM): Float32Array {
  const sum = new Float32Array(vectors[0]?.length ?? dim);
  for (const v of vectors) for (let i = 0; i < sum.length; i++) sum[i] += v[i];
  let normSq = 0;
  for (let i = 0; i < sum.length; i++) normSq += sum[i] * sum[i];
  const inv = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
  for (let i = 0; i < sum.length; i++) sum[i] *= inv;
  return sum;
}

export function sharePhoto(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const uid of small) if (large.has(uid)) return true;
  return false;
}

class ExemplarCluster {
  anchors: Float32Array[];
  private scores: number[];
  readonly uids = new Set<string>();

  constructor(first: Float32Array, score: number, uid: string | undefined) {
    this.anchors = [first];
    this.scores = [score];
    if (uid !== undefined) this.uids.add(uid);
  }

  holds(uid: string | undefined): boolean {
    return uid !== undefined && this.uids.has(uid);
  }

  similarityTo(embedding: Float32Array): number {
    let best = -Infinity;
    for (const anchor of this.anchors) {
      const s = dot(embedding, anchor);
      if (s > best) best = s;
    }
    return best;
  }

  add(embedding: Float32Array, score: number, uid: string | undefined): void {
    if (uid !== undefined) this.uids.add(uid);
    if (this.anchors.length < FACE_CLUSTER_EXEMPLARS) {
      this.anchors.push(embedding);
      this.scores.push(score);
      return;
    }
    let weakest = 0;
    for (let i = 1; i < this.scores.length; i++) if (this.scores[i] < this.scores[weakest]) weakest = i;
    if (score > this.scores[weakest]) {
      this.anchors[weakest] = embedding;
      this.scores[weakest] = score;
    }
  }
}

/**
 * The group of each sample, or -1 for one left over, in input order. Faces are taken clearest
 * first; one that matches nothing opens a group only when it is confident or confirmed, so
 * stray detections do not seed one. `checkActive` is awaited every 64 faces and on every merge
 * round, and may throw to stop. Whatever it does, the rest of the process gets its turn as `slice`
 * says (every SLICE_MS by default), so a large library never holds up the window's calls.
 * A face goes to the closest group that does not hold its photo yet.
 */
export async function clusterFaces(
  samples: FaceSample[],
  threshold = FACE_CLUSTER_THRESHOLD,
  mergeThreshold = FACE_CLUSTER_MERGE_THRESHOLD,
  checkActive: () => void | Promise<void> = () => {},
  slice: () => Promise<void> | undefined = timeSlicer(),
): Promise<Int32Array> {
  const order = samples.map((_, i) => i).sort((a, b) => samples[b].score - samples[a].score || a - b);
  const clusters: ExemplarCluster[] = [];
  const assignment = new Int32Array(samples.length).fill(-1);
  let processed = 0;
  for (const index of order) {
    if ((processed++ & 0x3f) === 0) await checkActive();
    const turn = slice();
    if (turn) await turn;
    const sample = samples[index];
    const need = sample.confident ? threshold : threshold + FACE_CLUSTER_STRICT_DELTA;
    let bestCluster = -1;
    let bestSimilarity = -Infinity;
    for (let c = 0; c < clusters.length; c++) {
      if (clusters[c].holds(sample.uid)) continue;
      const similarity = clusters[c].similarityTo(sample.embedding);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        bestCluster = c;
      }
    }
    if (bestCluster >= 0 && bestSimilarity >= need) {
      clusters[bestCluster].add(sample.embedding, sample.score, sample.uid);
      assignment[index] = bestCluster;
    } else if ((sample.confident || sample.confirmed) && clusters.length < MAX_CLUSTERS) {
      assignment[index] = clusters.length;
      clusters.push(new ExemplarCluster(sample.embedding, sample.score, sample.uid));
    }
  }
  return mergeSimilarClusters(assignment, samples, mergeThreshold, checkActive, slice);
}

/**
 * Repeatedly merges the closest pair of group directions while they are at least
 * `mergeThreshold` alike, recomputing after each, so a chain of near matches cannot fuse unlike
 * people. Two groups that share a photo, and the leftover (-1), are never merged. Returns the groups renumbered from 0.
 */
async function mergeSimilarClusters(
  assignment: Int32Array,
  samples: FaceSample[],
  mergeThreshold: number,
  checkActive: () => void | Promise<void>,
  slice: () => Promise<void> | undefined,
): Promise<Int32Array> {
  const result = Int32Array.from(assignment);
  if (new Set(Array.from(result).filter((v) => v >= 0)).size > MERGE_MAX_CLUSTERS) return result;
  for (;;) {
    await checkActive();
    const members = new Map<number, number[]>();
    for (let i = 0; i < result.length; i++) {
      if (result[i] < 0) continue;
      let list = members.get(result[i]);
      if (!list) members.set(result[i], (list = []));
      list.push(i);
    }
    const ids = [...members.keys()];
    if (ids.length < 2) break;
    const centroids = new Map<number, Float32Array>();
    const photos = new Map<number, Set<string>>();
    for (const id of ids) {
      const turn = slice();
      if (turn) await turn;
      centroids.set(id, meanDirection(members.get(id)!.map((m) => samples[m].embedding)));
      const uids = new Set<string>();
      for (const m of members.get(id)!) if (samples[m].uid !== undefined) uids.add(samples[m].uid!);
      photos.set(id, uids);
    }
    let into = -1;
    let from = -1;
    let best = mergeThreshold;
    for (let a = 0; a < ids.length; a++) {
      const turn = slice();
      if (turn) await turn;
      for (let b = a + 1; b < ids.length; b++) {
        const s = dot(centroids.get(ids[a])!, centroids.get(ids[b])!);
        if (s >= best && !sharePhoto(photos.get(ids[a])!, photos.get(ids[b])!)) {
          best = s;
          into = ids[a];
          from = ids[b];
        }
      }
    }
    if (from < 0) break;
    for (let i = 0; i < result.length; i++) if (result[i] === from) result[i] = into;
  }
  const remap = new Map<number, number>();
  for (const v of result) if (v >= 0 && !remap.has(v)) remap.set(v, remap.size);
  return Int32Array.from(result, (v) => (v < 0 ? -1 : remap.get(v)!));
}

/** What a placement knows of the people besides their directions. */
export type PlacementRules = {
  /** The photos each person holds already, by direction index; a face placed is added to its person's. */
  heldUids?: Set<string>[];
  /** Whether face `f` may go to the person of direction `c`; asked of the closest one only, a no leaves the face out. */
  accepts?: (f: number, c: number) => boolean;
};

/**
 * New faces against the people grouped: the closest direction whose person lacks the photo (this call's placements count), if it clears the bar; else -1.
 */
export function assignIncremental(
  faces: FaceSample[],
  centroids: Float32Array[],
  threshold = FACE_CLUSTER_THRESHOLD,
  strictDelta = FACE_CLUSTER_STRICT_DELTA,
  rules: PlacementRules = {},
): Int32Array {
  return runSteps(assignSteps(faces, centroids, threshold, strictDelta, rules));
}

/** `assignIncremental`, giving the rest of the process its turn as it goes. */
export function assignIncrementalAsync(
  faces: FaceSample[],
  centroids: Float32Array[],
  threshold = FACE_CLUSTER_THRESHOLD,
  strictDelta = FACE_CLUSTER_STRICT_DELTA,
  slice: () => Promise<void> | undefined = timeSlicer(),
  rules: PlacementRules = {},
): Promise<Int32Array> {
  return runStepsSliced(assignSteps(faces, centroids, threshold, strictDelta, rules), slice);
}

function* assignSteps(
  faces: FaceSample[],
  centroids: Float32Array[],
  threshold: number,
  strictDelta: number,
  rules: PlacementRules,
): Generator<void, Int32Array> {
  const result = new Int32Array(faces.length).fill(-1);
  if (centroids.length === 0) return result;
  const held = centroids.map((_, c) => new Set(rules.heldUids?.[c] ?? []));
  for (let f = 0; f < faces.length; f++) {
    if (f > 0) yield;
    const uid = faces[f].uid;
    let bestIndex = -1;
    let best = -Infinity;
    for (let c = 0; c < centroids.length; c++) {
      if (uid !== undefined && held[c].has(uid)) continue;
      const s = dot(faces[f].embedding, centroids[c]);
      if (s > best) {
        best = s;
        bestIndex = c;
      }
    }
    const need = faces[f].confident ? threshold : threshold + strictDelta;
    if (bestIndex < 0 || best < need || (rules.accepts && !rules.accepts(f, bestIndex))) continue;
    result[f] = bestIndex;
    if (uid !== undefined) held[bestIndex].add(uid);
  }
  return result;
}

/**
 * Which group each name lands on after a regroup: the one holding most of that person's faces,
 * counting the faces they carried before and those the user confirmed. The person with most
 * faces is placed first and a group is claimed once. Group index to name.
 */
export function resolveClusterNames(
  oldPersonPerFace: (string | null)[],
  confirmedPerFace: (string | null)[],
  clusterPerFace: Int32Array,
  names: Map<string, string>,
): Map<number, string> {
  type Evidence = { total: number; confirmed: number };
  const byName = new Map<string, Map<number, Evidence>>();
  for (let i = 0; i < clusterPerFace.length; i++) {
    if (clusterPerFace[i] < 0) continue;
    const confirmed = confirmedPerFace[i];
    const old = oldPersonPerFace[i];
    const name = confirmed ?? (old !== null ? names.get(old) : undefined);
    if (!name) continue;
    let perCluster = byName.get(name);
    if (!perCluster) byName.set(name, (perCluster = new Map()));
    let ev = perCluster.get(clusterPerFace[i]);
    if (!ev) perCluster.set(clusterPerFace[i], (ev = { total: 0, confirmed: 0 }));
    ev.total++;
    if (confirmed !== null) ev.confirmed++;
  }
  const total = (m: Map<number, Evidence>) => [...m.values()].reduce((s, e) => s + e.total, 0);
  const ordered = [...byName.entries()].sort((a, b) => total(b[1]) - total(a[1]) || cmp(a[0], b[0]));
  const out = new Map<number, string>();
  const claimed = new Set<number>();
  for (const [name, perCluster] of ordered) {
    const best = [...perCluster.entries()]
      .filter(([c]) => !claimed.has(c))
      .sort((a, b) => b[1].total - a[1].total || b[1].confirmed - a[1].confirmed || a[0] - b[0])[0];
    if (!best) continue;
    out.set(best[0], name);
    claimed.add(best[0]);
  }
  return out;
}

/**
 * A confirmed name that won no group gets one of its own, made of the faces confirmed for it,
 * so a face moved to a new person keeps that name. The new groups are numbered past every id
 * in use, one per name in name order.
 */
export function splitOutUnclaimedNames(
  confirmedPerFace: (string | null)[],
  clusterPerFace: Int32Array,
  nameForCluster: Map<number, string>,
): { assignment: Int32Array; names: Map<number, string> } {
  const assignment = Int32Array.from(clusterPerFace);
  const claimed = new Set(nameForCluster.values());
  const unclaimed = [...new Set(confirmedPerFace.filter((n): n is string => n !== null && !claimed.has(n)))].sort(cmp);
  const names = new Map(nameForCluster);
  if (unclaimed.length === 0) return { assignment, names };
  let next = 0;
  for (const v of clusterPerFace) if (v >= next) next = v + 1;
  for (const v of nameForCluster.keys()) if (v >= next) next = v + 1;
  const clusterByName = new Map<string, number>();
  for (const name of unclaimed) {
    clusterByName.set(name, next);
    names.set(next, name);
    next++;
  }
  for (let i = 0; i < assignment.length; i++) {
    const n = confirmedPerFace[i];
    const target = n !== null ? clusterByName.get(n) : undefined;
    if (target !== undefined) assignment[i] = target;
  }
  return { assignment, names };
}

/**
 * Learns from what the user confirmed: every confirmed face moves to its person's group, then a
 * face still in an unnamed group is pulled into the named group whose clearest faces it best
 * matches, when that clears `threshold`, never into a person it was said not to be nor one on its photo.
 */
export function attractToNamedClusters(
  embeddings: Float32Array[],
  scores: number[],
  assignment: Int32Array,
  clusterName: Map<number, string>,
  confirmedPerFace: (string | null)[],
  threshold: number,
  blockedNames: (Set<string> | undefined)[] = [],
  uids: (string | undefined)[] = [],
): Int32Array {
  return runSteps(attractSteps(embeddings, scores, assignment, clusterName, confirmedPerFace, threshold, blockedNames, uids));
}

/** `attractToNamedClusters`, giving the rest of the process its turn as it goes. */
export function attractToNamedClustersAsync(
  embeddings: Float32Array[],
  scores: number[],
  assignment: Int32Array,
  clusterName: Map<number, string>,
  confirmedPerFace: (string | null)[],
  threshold: number,
  blockedNames: (Set<string> | undefined)[] = [],
  uids: (string | undefined)[] = [],
  slice: () => Promise<void> | undefined = timeSlicer(),
): Promise<Int32Array> {
  return runStepsSliced(
    attractSteps(embeddings, scores, assignment, clusterName, confirmedPerFace, threshold, blockedNames, uids),
    slice,
  );
}

function* attractSteps(
  embeddings: Float32Array[],
  scores: number[],
  assignment: Int32Array,
  clusterName: Map<number, string>,
  confirmedPerFace: (string | null)[],
  threshold: number,
  blockedNames: (Set<string> | undefined)[],
  uids: (string | undefined)[],
): Generator<void, Int32Array> {
  const nameToCluster = new Map<string, number>();
  for (const [cid, name] of clusterName) nameToCluster.set(name, cid);
  const result = Int32Array.from(assignment);
  if (nameToCluster.size === 0) return result;
  for (let i = 0; i < result.length; i++) {
    const n = confirmedPerFace[i];
    const target = n !== null ? nameToCluster.get(n) : undefined;
    if (target !== undefined) result[i] = target;
  }
  const exemplars = new Map<number, Float32Array[]>();
  const photos = new Map<number, Set<string>>();
  for (const cid of nameToCluster.values()) {
    yield;
    const members: number[] = [];
    const held = new Set<string>();
    for (let i = 0; i < result.length; i++) {
      if (result[i] !== cid) continue;
      members.push(i);
      if (uids[i] !== undefined) held.add(uids[i]!);
    }
    photos.set(cid, held);
    members.sort((a, b) => scores[b] - scores[a] || a - b);
    exemplars.set(
      cid,
      members.slice(0, FACE_CLUSTER_EXEMPLARS).map((m) => embeddings[m]),
    );
  }
  const cids = [...exemplars.keys()].sort((a, b) => a - b);
  for (let i = 0; i < result.length; i++) {
    if (confirmedPerFace[i] !== null) continue;
    if (clusterName.has(result[i])) continue;
    yield;
    const blocked = blockedNames[i];
    const uid = uids[i];
    let bestCid = -1;
    let best = -Infinity;
    for (const cid of cids) {
      if (blocked?.has(clusterName.get(cid)!)) continue;
      if (uid !== undefined && photos.get(cid)!.has(uid)) continue;
      for (const anchor of exemplars.get(cid)!) {
        const s = dot(embeddings[i], anchor);
        if (s > best) {
          best = s;
          bestCid = cid;
        }
      }
    }
    if (bestCid < 0 || best < threshold) continue;
    result[i] = bestCid;
    if (uid !== undefined) photos.get(bestCid)!.add(uid);
  }
  return result;
}

/**
 * A regroup never just takes a name off a face: a face that was with a named person before it and
 * now sits in no named group, or in none at all, goes back to that person, unless it was said not
 * to be them. A face the regroup moved to another named person stays there. A person left with no
 * group gets one, numbered past every id in use, in the order of each person's first such face.
 */
export function keepNamedOwners(
  oldNamePerFace: (string | null)[],
  assignment: Int32Array,
  clusterName: Map<number, string>,
  blockedNames: (Set<string> | undefined)[] = [],
): { assignment: Int32Array; names: Map<number, string> } {
  const result = Int32Array.from(assignment);
  const names = new Map(clusterName);
  const clusterOf = new Map<string, number>();
  for (const cid of [...clusterName.keys()].sort((a, b) => a - b)) {
    const name = clusterName.get(cid)!;
    if (!clusterOf.has(name)) clusterOf.set(name, cid);
  }
  let next = 0;
  for (const v of assignment) if (v >= next) next = v + 1;
  for (const v of clusterName.keys()) if (v >= next) next = v + 1;
  for (let i = 0; i < result.length; i++) {
    const name = oldNamePerFace[i];
    if (name === null || clusterName.has(result[i]) || blockedNames[i]?.has(name)) continue;
    let target = clusterOf.get(name);
    if (target === undefined) {
      target = next++;
      clusterOf.set(name, target);
      names.set(target, name);
    }
    result[i] = target;
  }
  return { assignment: result, names };
}

/**
 * "Is this <name>?": each unnamed group offered to the named person its direction is closest
 * to, when that clears `threshold`, best first.
 */
export function suggestPersonMatches(
  named: [string, Float32Array][],
  unnamed: [string, Float32Array][],
  threshold = FACE_SUGGEST_THRESHOLD,
): { named: string; unnamed: string; similarity: number }[] {
  return runPausable(suggestPersonMatchesSteps(named, unnamed, threshold));
}

/** `suggestPersonMatches` as steps, one unnamed group a step. */
export function* suggestPersonMatchesSteps(
  named: [string, Float32Array][],
  unnamed: [string, Float32Array][],
  threshold = FACE_SUGGEST_THRESHOLD,
): Pausable<{ named: string; unnamed: string; similarity: number }[]> {
  if (named.length === 0 || unnamed.length === 0) return [];
  const byId = [...named].sort((a, b) => cmp(a[0], b[0]));
  const out: { named: string; unnamed: string; similarity: number }[] = [];
  for (const [unnamedId, uc] of unnamed) {
    yield;
    let bestId: string | null = null;
    let best = -Infinity;
    for (const [namedId, nc] of byId) {
      const s = dot(uc, nc);
      if (s > best) {
        best = s;
        bestId = namedId;
      }
    }
    if (bestId !== null && best >= threshold) out.push({ named: bestId, unnamed: unnamedId, similarity: best });
  }
  return out.sort((a, b) => b.similarity - a.similarity || cmp(a.unnamed, b.unnamed));
}

/** An unnamed group shown as someone to name: not the leftovers, and in enough photos. */
export function isNameableCluster(name: string | null, isOther: boolean, photoCount: number): boolean {
  return (name === null || name.trim() === "") && !isOther && photoCount >= MIN_FACES_TO_SHOW_PERSON;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
