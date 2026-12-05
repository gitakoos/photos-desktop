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

// What one run over a synced folder does, from three looks at it: the folder here, the folder on
// Drive, and both as they were when the last run left them in step (the base). A file changed on
// one side goes across; changed on both, Drive's stays under the name and this computer's becomes a
// conflict copy; an edit beats a delete; a delete goes across only for what the base knew, so
// nothing new is ever deleted. Renames and moves are found by Drive's node uid on Drive and by
// contents here, so a renamed file or folder moves rather than being deleted and sent again.

export type Kind = "file" | "dir";

export type LocalNode = { rel: string; kind: "file"; size: number; mtimeMs: number; sha1?: string } | { rel: string; kind: "dir" };
export type DriveNode = { rel: string; kind: "file"; uid: string; rev: string; size?: number; mtimeMs?: number; sha1?: string } | { rel: string; kind: "dir"; uid: string };
export type BaseNode = { rel: string; kind: "file"; uid: string; rev: string; size: number; mtimeMs: number } | { rel: string; kind: "dir"; uid: string };

export type PlanInput = {
  /** By key (`keyOf` of the path), what each side holds and what the base knew. */
  local: Map<string, LocalNode>;
  drive: Map<string, DriveNode>;
  base: Map<string, BaseNode>;
  /** Folders whose contents could not all be read on that side: nothing under them counts as gone. */
  localUnknown?: readonly string[];
  driveUnknown?: readonly string[];
  /** Folders holding something the rules leave out on that side, so they are never deleted whole. */
  localKeepsMore?: ReadonlySet<string>;
  driveKeepsMore?: ReadonlySet<string>;
  /** Whether the rules leave a path out: such a path is neither sent, fetched nor deleted. */
  ignored?: (rel: string, kind: Kind) => boolean;
  keyOf: (rel: string) => string;
  slackMs: number;
  /** The path that wins for this computer in a conflict: the rules file the folder dialog writes. */
  localWins?: (rel: string) => boolean;
};

export type Op =
  | { op: "moveDrive"; uid: string; kind: Kind; from: string; to: string }
  | { op: "moveLocal"; kind: Kind; from: string; to: string }
  | { op: "mkdirDrive"; rel: string }
  | { op: "mkdirLocal"; rel: string; uid: string }
  | { op: "upload"; rel: string; replaceUid?: string }
  | { op: "download"; rel: string; uid: string; rev: string; size?: number; mtimeMs?: number; replace: boolean }
  | { op: "conflict"; rel: string; uid: string; rev: string; size?: number; mtimeMs?: number }
  | { op: "adopt"; node: BaseNode }
  | { op: "trashDrive"; rel: string; uid: string; kind: Kind; files: number }
  | { op: "recycleLocal"; rel: string; kind: Kind; files: number }
  | { op: "forget"; key: string };

export type Plan = {
  ops: Op[];
  /** Files (and empty folders) the plan deletes on each side, and their keys. */
  deletesHere: number;
  deletesThere: number;
  deleteKeysHere: string[];
  deleteKeysThere: string[];
  /** A side that held synced files and now holds nothing at all, as an unmounted disk looks: its deletes always wait for a yes. */
  emptiedHere: boolean;
  emptiedThere: boolean;
  /** Paths holding a file on one side and a folder on the other, left as they are. */
  clashes: string[];
};

const depth = (rel: string) => rel.split("/").length;
const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const lastPart = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
const under = (key: string, dir: string) => key.startsWith(`${dir}/`);

function ancestors(key: string): string[] {
  const out: string[] = [];
  for (let p = parentOf(key); p; p = parentOf(p)) out.push(p);
  return out;
}

/** Moves every key at or under `from` to sit at or under `to`, its path taken from `toRel`. */
export function rekey<T extends { rel: string }>(map: Map<string, T>, from: string, to: string, fromRel: string, toRel: string): void {
  const moved: [string, T][] = [];
  for (const [k, v] of map) {
    if (k === from || under(k, from)) moved.push([k, v]);
  }
  for (const [k] of moved) map.delete(k);
  for (const [k, v] of moved) {
    const nk = to + k.slice(from.length);
    map.set(nk, { ...v, rel: toRel + v.rel.slice(fromRel.length) });
  }
}

const sameTime = (a: number, b: number, slack: number) => Math.abs(a - b) <= slack;

/** A local file against the base: changed when its size or time moved. */
const localChanged = (l: LocalNode & { kind: "file" }, b: BaseNode & { kind: "file" }, slack: number) => l.size !== b.size || !sameTime(l.mtimeMs, b.mtimeMs, slack);
/** A Drive file against the base: changed when it is another node or has another revision. */
const driveChanged = (d: DriveNode & { kind: "file" }, b: BaseNode & { kind: "file" }) => d.uid !== b.uid || d.rev !== b.rev;
/** Whether the two sides hold the same file: the same SHA-1 when both are known, else the same size and time. */
const sameFile = (l: LocalNode & { kind: "file" }, d: DriveNode & { kind: "file" }, slack: number) =>
  l.sha1 && d.sha1
    ? l.sha1.toLowerCase() === d.sha1.toLowerCase()
    : d.size === l.size && (d.mtimeMs === undefined || sameTime(d.mtimeMs, l.mtimeMs, slack));

/**
 * The files whose local SHA-1 decides whether both sides already hold the same bytes: on both
 * sides, the same size, Drive knows its digest, and either nothing is known of them yet or a side
 * changed since.
 */
export function digestWanted(
  local: ReadonlyMap<string, LocalNode>,
  drive: ReadonlyMap<string, DriveNode>,
  base: ReadonlyMap<string, BaseNode>,
  slackMs: number,
): string[] {
  const out: string[] = [];
  for (const [k, l] of local) {
    const d = drive.get(k);
    if (l.kind !== "file" || d?.kind !== "file" || !d.sha1 || d.size !== l.size) continue;
    const b = base.get(k);
    if (!b || (b.kind === "file" && (localChanged(l, b, slackMs) || driveChanged(d, b)))) out.push(k);
  }
  return out;
}

/** Only a touched time or a new revision of the same bytes: nothing to send either way. */
const sameDigest = (l: LocalNode & { kind: "file" }, d: DriveNode & { kind: "file" }) => !!l.sha1 && !!d.sha1 && l.sha1.toLowerCase() === d.sha1.toLowerCase();

const baseOf = (l: LocalNode & { kind: "file" }, d: DriveNode & { kind: "file" }): BaseNode => ({ rel: l.rel, kind: "file", uid: d.uid, rev: d.rev, size: l.size, mtimeMs: l.mtimeMs });

type FileMove = { from: string; to: string };

/** Base files that may have moved: unchanged on Drive, and gone here or holding something else here. */
function moveSources(
  local: ReadonlyMap<string, LocalNode>,
  drive: ReadonlyMap<string, DriveNode>,
  base: ReadonlyMap<string, BaseNode>,
  blocked: (k: string) => boolean,
  slackMs: number,
): Map<string, { b: BaseNode & { kind: "file" }; d: DriveNode & { kind: "file" } }> {
  const out = new Map<string, { b: BaseNode & { kind: "file" }; d: DriveNode & { kind: "file" } }>();
  for (const [k, b] of base) {
    const d = drive.get(k);
    if (b.kind !== "file" || d?.kind !== "file" || d.uid !== b.uid || d.rev !== b.rev || blocked(k)) continue;
    const l = local.get(k);
    if (!l || (l.kind === "file" && localChanged(l, b, slackMs))) out.set(k, { b, d });
  }
  return out;
}

/** Local files that may be a moved base file: new here, or where a file that may have moved was. */
function moveTargets(
  local: ReadonlyMap<string, LocalNode>,
  sources: ReadonlyMap<string, unknown>,
  isNewHere: (k: string) => boolean,
  blocked: (k: string) => boolean,
): [string, LocalNode & { kind: "file" }][] {
  const out: [string, LocalNode & { kind: "file" }][] = [];
  for (const [k, l] of local) if (l.kind === "file" && !blocked(k) && (isNewHere(k) || sources.has(k))) out.push([k, l]);
  return out;
}

/**
 * The local files whose SHA-1 decides whether they are a base file moved: the same size as one,
 * Drive knows that one's digest, and the size and time alone do not name exactly one pair.
 */
export function moveDigestWanted(
  local: ReadonlyMap<string, LocalNode>,
  drive: ReadonlyMap<string, DriveNode>,
  base: ReadonlyMap<string, BaseNode>,
  slackMs: number,
): string[] {
  const sources = moveSources(local, drive, base, () => false, slackMs);
  const targets = moveTargets(local, sources, (k) => !base.has(k) && !drive.has(k), () => false);
  const timed = new Map<string, number>();
  for (const [s, { b }] of sources) {
    for (const [t, l] of targets) {
      if (t !== s && l.size === b.size && sameTime(l.mtimeMs, b.mtimeMs, slackMs)) {
        timed.set(s, (timed.get(s) ?? 0) + 1);
        timed.set(`>${t}`, (timed.get(`>${t}`) ?? 0) + 1);
      }
    }
  }
  const out: string[] = [];
  for (const [t, l] of targets) {
    if (l.sha1) continue;
    const want = [...sources].some(
      ([s, { b, d }]) =>
        s !== t &&
        !!d.sha1 &&
        l.size === b.size &&
        (!sameTime(l.mtimeMs, b.mtimeMs, slackMs) || (timed.get(s) ?? 0) > 1 || (timed.get(`>${t}`) ?? 0) > 1),
    );
    if (want) out.push(t);
  }
  return out;
}

/**
 * Each base file moved or renamed here, paired with where it is now, whatever else changed in the
 * run. A pair holds when the SHA-1s agree, or, with no digest on one side, when the size and time
 * agree and name no other pair; a path still taken by a file that does not move away is never a target.
 */
function pairMovedFiles(
  local: ReadonlyMap<string, LocalNode>,
  drive: ReadonlyMap<string, DriveNode>,
  base: ReadonlyMap<string, BaseNode>,
  isNewHere: (k: string) => boolean,
  blocked: (k: string) => boolean,
  slackMs: number,
): FileMove[] {
  const sources = moveSources(local, drive, base, blocked, slackMs);
  if (sources.size === 0) return [];
  const targets = moveTargets(local, sources, isNewHere, blocked);
  type Candidate = FileMove & { sure: boolean; score: number };
  const found: Candidate[] = [];
  const timedFrom = new Map<string, number>();
  const timedTo = new Map<string, number>();
  for (const [s, { b, d }] of sources) {
    for (const [t, l] of targets) {
      if (t === s || l.size !== b.size) continue;
      const sure = !!(l.sha1 && d.sha1);
      if (sure && l.sha1!.toLowerCase() !== d.sha1!.toLowerCase()) continue;
      if (!sure && !sameTime(l.mtimeMs, b.mtimeMs, slackMs)) continue;
      if (!sure) {
        timedFrom.set(s, (timedFrom.get(s) ?? 0) + 1);
        timedTo.set(t, (timedTo.get(t) ?? 0) + 1);
      }
      const sameName = lastPart(t) === lastPart(s);
      const sameDir = parentOf(t) === parentOf(s);
      found.push({ from: s, to: t, sure, score: (sure ? 4 : 0) + (sameName ? 2 : 0) + (sameDir ? 1 : 0) });
    }
  }
  found.sort((a, b) => b.score - a.score || (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  const usedFrom = new Set<string>();
  const usedTo = new Set<string>();
  let pairs: FileMove[] = [];
  for (const c of found) {
    if (usedFrom.has(c.from) || usedTo.has(c.to)) continue;
    if (!c.sure && ((timedFrom.get(c.from) ?? 0) > 1 || (timedTo.get(c.to) ?? 0) > 1)) continue;
    usedFrom.add(c.from);
    usedTo.add(c.to);
    pairs.push({ from: c.from, to: c.to });
  }
  for (let again = true; again; ) {
    const from = new Set(pairs.map((p) => p.from));
    const to = new Set(pairs.map((p) => p.to));
    const kept = pairs.filter((p) => (!base.has(p.to) || from.has(p.to)) && (!local.has(p.from) || to.has(p.from)));
    again = kept.length !== pairs.length;
    pairs = kept;
  }
  return pairs;
}

/**
 * The Drive steps for a run's file moves, in turn, so a path is left before another file takes it,
 * and through a passing name beside it to break a ring of renames, such as two files swapping names.
 */
function moveSteps(moves: readonly { from: string; uid: string; fromRel: string; to: string; toRel: string }[], keyOf: (rel: string) => string): Op[] {
  const out: Op[] = [];
  const pending = new Map(moves.map((m) => [m.from, m]));
  let aside = 0;
  while (pending.size > 0) {
    const free = [...pending.values()].find((m) => !pending.has(m.to));
    if (free) {
      out.push({ op: "moveDrive", uid: free.uid, kind: "file", from: free.fromRel, to: free.toRel });
      pending.delete(free.from);
      continue;
    }
    const first = pending.values().next().value!;
    const dir = parentOf(first.fromRel);
    const passing = `${dir ? `${dir}/` : ""}.~pfp-move-${++aside}-${lastPart(first.fromRel)}`;
    out.push({ op: "moveDrive", uid: first.uid, kind: "file", from: first.fromRel, to: passing });
    pending.delete(first.from);
    pending.set(keyOf(passing), { ...first, from: keyOf(passing), fromRel: passing });
  }
  return out;
}

export function planSync(input: PlanInput): Plan {
  const { keyOf, slackMs } = input;
  const local = new Map(input.local);
  const drive = new Map(input.drive);
  const base = new Map(input.base);
  const baseHasFile = [...base.values()].some((b) => b.kind === "file");
  const emptiedHere = baseHasFile && drive.size === 0;
  const emptiedThere = baseHasFile && local.size === 0;
  const ops: Op[] = [];
  const clashes: string[] = [];
  const ignored = input.ignored ?? (() => false);
  const driveKeepsMore = new Set(input.driveKeepsMore ?? []);
  const localKeepsMore = new Set(input.localKeepsMore ?? []);

  for (const [k, v] of [...local]) if (ignored(v.rel, v.kind)) local.delete(k);
  for (const [k, v] of [...drive]) {
    if (!ignored(v.rel, v.kind)) continue;
    drive.delete(k);
    for (const a of [parentOf(k), ...ancestors(k)]) driveKeepsMore.add(a);
  }
  for (const [k, v] of [...base]) {
    if (!ignored(v.rel, v.kind)) continue;
    base.delete(k);
    ops.push({ op: "forget", key: k });
  }

  const unknownHere = input.localUnknown ?? [];
  const unknownThere = input.driveUnknown ?? [];
  const inUnknown = (k: string, u: string) => u === "" || k === u || under(k, u);
  const blocked = (k: string) => unknownHere.some((u) => inUnknown(k, u)) || unknownThere.some((u) => inUnknown(k, u));

  const shallowFirst = (a: string, b: string) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0);

  // Moved or renamed on Drive: the node is found under another path.
  const driveByUid = new Map<string, string>();
  for (const [k, d] of drive) driveByUid.set(d.uid, k);
  for (const k of [...base.keys()].sort(shallowFirst)) {
    const b = base.get(k);
    if (!b || drive.has(k) || blocked(k)) continue;
    const to = driveByUid.get(b.uid);
    if (!to || to === k || base.has(to) || drive.get(to)?.kind !== b.kind) continue;
    const toRel = drive.get(to)!.rel;
    const here = local.get(k);
    if (here && here.kind === b.kind && !local.has(to) && !blocked(to)) {
      ops.push({ op: "moveLocal", kind: b.kind, from: here.rel, to: toRel });
      rekey(local, k, to, here.rel, toRel);
    }
    rekey(base, k, to, b.rel, toRel);
  }

  // Moved or renamed here: what the base knew is gone here and unchanged on Drive, and the same
  // thing turned up under another path. A folder goes by the paths of what it held, so one that
  // also gained, lost or changed files still moves; then each file goes on its own by its contents.
  const isNewHere = (k: string) => !base.has(k) && !drive.has(k);
  const goneHere = (k: string) => {
    const b = base.get(k);
    const d = drive.get(k);
    if (!b || local.has(k) || !d || blocked(k) || d.kind !== b.kind || d.uid !== b.uid) return false;
    return b.kind === "dir" || (d.kind === "file" && b.kind === "file" && d.rev === b.rev);
  };

  const claimed = new Set<string>();
  for (const k of [...base.keys()].sort(shallowFirst)) {
    const b = base.get(k);
    if (!b || b.kind !== "dir" || !goneHere(k)) continue;
    const held = [...base.entries()].filter(([bk]) => under(bk, k));
    if (held.length === 0) continue;
    let best: string[] = [];
    let bestHits = 0;
    for (const [nk, l] of local) {
      if (l.kind !== "dir" || !isNewHere(nk) || claimed.has(nk) || blocked(nk)) continue;
      let hits = 0;
      for (const [bk, bn] of held) if (local.get(nk + bk.slice(k.length))?.kind === bn.kind) hits++;
      if (hits > bestHits) {
        best = [nk];
        bestHits = hits;
      } else if (hits > 0 && hits === bestHits) best.push(nk);
    }
    if (best.length !== 1 || bestHits * 2 < held.length) continue;
    const to = best[0];
    claimed.add(to);
    const toRel = local.get(to)!.rel;
    const fromRel = drive.get(k)!.rel;
    ops.push({ op: "moveDrive", uid: b.uid, kind: "dir", from: fromRel, to: toRel });
    rekey(drive, k, to, fromRel, toRel);
    rekey(base, k, to, b.rel, toRel);
  }

  const moves = pairMovedFiles(local, drive, base, isNewHere, blocked, slackMs);
  const taken = moves.map((m) => ({ m, d: drive.get(m.from) as DriveNode & { kind: "file" }, b: base.get(m.from) as BaseNode & { kind: "file" } }));
  ops.push(...moveSteps(taken.map(({ m, d }) => ({ ...m, uid: d.uid, fromRel: d.rel, toRel: local.get(m.to)!.rel })), keyOf));
  for (const { m } of taken) {
    drive.delete(m.from);
    base.delete(m.from);
  }
  for (const { m, d, b } of taken) {
    const l = local.get(m.to) as LocalNode & { kind: "file" };
    const moved: BaseNode = { ...b, rel: l.rel, size: l.size, mtimeMs: l.mtimeMs };
    drive.set(m.to, { ...d, rel: l.rel });
    base.set(m.to, moved);
    if (!sameTime(l.mtimeMs, b.mtimeMs, slackMs)) ops.push({ op: "adopt", node: moved });
  }

  const keys = new Set([...local.keys(), ...drive.keys(), ...base.keys()]);
  type DeleteOp = Extract<Op, { op: "trashDrive" | "recycleLocal" }>;
  const byKey = new Map<string, Op>();
  const put = (k: string, op: Op) => byKey.set(k, op);

  for (const k of keys) {
    if (blocked(k)) continue;
    const l = local.get(k);
    const d = drive.get(k);
    const b = base.get(k);
    if (l && d && l.kind !== d.kind) {
      clashes.push(l.rel);
      continue;
    }
    const kind: Kind = (l ?? d ?? b)!.kind;
    if (b && b.kind !== kind) {
      put(k, { op: "forget", key: k });
      if (l && !d) put(k, kind === "dir" ? { op: "mkdirDrive", rel: l.rel } : { op: "upload", rel: l.rel });
      else if (d && !l) put(k, kind === "dir" ? { op: "mkdirLocal", rel: d.rel, uid: d.uid } : { op: "download", rel: d.rel, uid: d.uid, rev: (d as DriveNode & { kind: "file" }).rev, replace: false });
      continue;
    }
    if (kind === "dir") {
      if (l && d) {
        if (!b || (b as { uid: string }).uid !== d.uid || b.rel !== l.rel) put(k, { op: "adopt", node: { rel: l.rel, kind: "dir", uid: d.uid } });
      } else if (l && !b) put(k, { op: "mkdirDrive", rel: l.rel });
      else if (d && !b) put(k, { op: "mkdirLocal", rel: d.rel, uid: d.uid });
      else if (l && b) put(k, { op: "recycleLocal", rel: l.rel, kind: "dir", files: 0 });
      else if (d && b) put(k, { op: "trashDrive", rel: d.rel, uid: d.uid, kind: "dir", files: 0 });
      else if (b) put(k, { op: "forget", key: k });
      continue;
    }
    const lf = l as (LocalNode & { kind: "file" }) | undefined;
    const df = d as (DriveNode & { kind: "file" }) | undefined;
    const bf = b as (BaseNode & { kind: "file" }) | undefined;
    const download = (replace: boolean): Op => ({
      op: "download",
      rel: df!.rel,
      uid: df!.uid,
      rev: df!.rev,
      replace,
      ...(df!.size !== undefined ? { size: df!.size } : {}),
      ...(df!.mtimeMs !== undefined ? { mtimeMs: df!.mtimeMs } : {}),
    });
    const conflict = (): Op =>
      input.localWins?.(lf!.rel)
        ? { op: "upload", rel: lf!.rel, replaceUid: df!.uid }
        : {
            op: "conflict",
            rel: lf!.rel,
            uid: df!.uid,
            rev: df!.rev,
            ...(df!.size !== undefined ? { size: df!.size } : {}),
            ...(df!.mtimeMs !== undefined ? { mtimeMs: df!.mtimeMs } : {}),
          };
    if (!bf) {
      if (lf && df) put(k, sameFile(lf, df, slackMs) ? { op: "adopt", node: baseOf(lf, df) } : conflict());
      else if (lf) put(k, { op: "upload", rel: lf.rel });
      else if (df) put(k, download(false));
      continue;
    }
    const lc = lf ? localChanged(lf, bf, slackMs) : false;
    const dc = df ? driveChanged(df, bf) : false;
    if (lf && df) {
      if (!lc && !dc) {
        if (bf.rel !== lf.rel) put(k, { op: "adopt", node: { ...bf, rel: lf.rel } });
      } else if (lc !== dc && sameDigest(lf, df)) put(k, { op: "adopt", node: baseOf(lf, df) });
      else if (lc && !dc) put(k, { op: "upload", rel: lf.rel, replaceUid: df.uid });
      else if (!lc && dc) put(k, download(true));
      else put(k, sameFile(lf, df, slackMs) ? { op: "adopt", node: baseOf(lf, df) } : conflict());
    } else if (lf) {
      put(k, lc ? { op: "upload", rel: lf.rel } : { op: "recycleLocal", rel: lf.rel, kind: "file", files: 1 });
    } else if (df) {
      put(k, dc ? download(false) : { op: "trashDrive", rel: df.rel, uid: df.uid, kind: "file", files: 1 });
    } else put(k, { op: "forget", key: k });
  }

  // A folder deleted on one side still holds something the other side keeps: it stays, and is made again where it went.
  const keepOnDrive = new Set<string>();
  const keepHere = new Set<string>();
  for (const [k, op] of byKey) {
    if (op.op === "upload" || op.op === "conflict" || op.op === "mkdirDrive") ancestors(k).forEach((a) => keepOnDrive.add(a));
    if (op.op === "download" || op.op === "mkdirLocal" || op.op === "conflict") ancestors(k).forEach((a) => keepHere.add(a));
  }
  for (const a of keepOnDrive) {
    const op = byKey.get(a);
    if (op?.op === "recycleLocal") {
      put(a, { op: "mkdirDrive", rel: op.rel });
      ops.push({ op: "forget", key: a });
    }
  }
  for (const a of keepHere) {
    const op = byKey.get(a);
    if (op?.op === "trashDrive") {
      put(a, { op: "mkdirLocal", rel: op.rel, uid: op.uid });
      ops.push({ op: "forget", key: a });
    }
  }

  // A folder deleted whole goes as one, when everything under it goes too; otherwise only what is in it goes.
  const wholeDelete = (dir: string, kind: "trashDrive" | "recycleLocal", keepsMore: Set<string>) => {
    if ([...keepsMore].some((m) => m === dir || under(m, dir))) return false;
    const side = kind === "trashDrive" ? drive : local;
    for (const k of side.keys()) {
      if (!under(k, dir)) continue;
      if (blocked(k)) return false;
      if (byKey.get(k)?.op !== kind) return false;
    }
    return true;
  };
  const dirDeletes = [...byKey.entries()].filter(([, op]) => (op.op === "trashDrive" || op.op === "recycleLocal") && op.kind === "dir").map(([k]) => k);
  for (const k of dirDeletes.sort(shallowFirst)) {
    const op = byKey.get(k) as DeleteOp | undefined;
    if (!op) continue;
    const keepsMore = op.op === "trashDrive" ? driveKeepsMore : localKeepsMore;
    if (!wholeDelete(k, op.op, keepsMore)) {
      byKey.delete(k);
      continue;
    }
    let files = 0;
    for (const [ck, cop] of [...byKey]) {
      if (!under(ck, k)) continue;
      if (cop.op === op.op) files += cop.kind === "file" ? cop.files : 0;
      byKey.delete(ck);
    }
    put(k, { ...op, files: Math.max(files, 1) });
  }

  const deleteKeysHere: string[] = [];
  const deleteKeysThere: string[] = [];
  let deletesHere = 0;
  let deletesThere = 0;
  for (const [k, op] of byKey) {
    if (op.op === "recycleLocal") {
      deletesHere += op.files;
      deleteKeysHere.push(k);
    } else if (op.op === "trashDrive") {
      deletesThere += op.files;
      deleteKeysThere.push(k);
    }
  }

  ops.push(...byKey.values());
  return { ops: orderOps(ops), deletesHere, deletesThere, deleteKeysHere, deleteKeysThere, emptiedHere, emptiedThere, clashes };
}

const RANK: Record<Op["op"], number> = {
  forget: 0,
  moveLocal: 1,
  moveDrive: 1,
  mkdirLocal: 1,
  mkdirDrive: 1,
  adopt: 2,
  conflict: 3,
  upload: 4,
  download: 4,
  recycleLocal: 5,
  trashDrive: 5,
};

const opPath = (op: Op): string =>
  op.op === "forget" ? op.key : op.op === "adopt" ? op.node.rel : op.op === "moveDrive" || op.op === "moveLocal" ? op.to : op.rel;

/** A file's move on Drive goes after every folder is in place, in the order the plan gave, which keeps renames from taking a path still in use. */
const FILE_MOVE_RANK = 1.5;
const rankOf = (op: Op) => (op.op === "moveDrive" && op.kind === "file" ? FILE_MOVE_RANK : RANK[op.op]);

/** Folders and moves first, parents before what they hold (a move before a new folder at the same depth); deletes last, deepest first. */
export function orderOps(ops: Op[]): Op[] {
  return [...ops].sort((a, b) => {
    const r = rankOf(a) - rankOf(b);
    if (r !== 0) return r;
    if (rankOf(a) === FILE_MOVE_RANK) return 0;
    const da = depth(opPath(a));
    const db = depth(opPath(b));
    if (RANK[a.op] === 5) return db - da;
    if (da !== db) return da - db;
    const moveFirst = Number(b.op === "moveDrive" || b.op === "moveLocal") - Number(a.op === "moveDrive" || a.op === "moveLocal");
    return moveFirst;
  });
}

/** More deletes than this on one side in one run stop the folder until they are confirmed in the app. */
export const DELETE_GUARD = 20;

export type HeldDeletes = { side: "here" | "drive"; count: number; keys: string[] };

/**
 * The deletes of a plan the guard holds back: those on a side with more than `DELETE_GUARD`, or
 * all of them when the other side came up empty, unless every one of them was confirmed for that
 * side. Null when the plan may run as it is.
 */
export function heldDeletes(plan: Plan, approved: readonly { side: "here" | "drive"; keys: readonly string[] }[]): HeldDeletes | null {
  const sides = [
    { side: "here" as const, count: plan.deletesHere, keys: plan.deleteKeysHere, emptied: plan.emptiedHere },
    { side: "drive" as const, count: plan.deletesThere, keys: plan.deleteKeysThere, emptied: plan.emptiedThere },
  ];
  for (const s of sides) {
    if (s.count === 0 || (s.count <= DELETE_GUARD && !s.emptied)) continue;
    const ok = new Set(approved.filter((a) => a.side === s.side).flatMap((a) => a.keys));
    if (s.keys.every((k) => ok.has(k))) continue;
    return { side: s.side, count: s.count, keys: s.keys };
  }
  return null;
}

/** `name` with the conflict mark before its extension, as Proton's own apps name the copy: `report (# Edit conflict 2024-05-17 ab12 #).docx`. */
export function conflictName(name: string, at: Date, tag: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  return `${stem} (# Edit conflict ${day} ${tag} #)${ext}`;
}

const TAG_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

/** Four characters for a conflict copy's name. */
export function conflictTag(random: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < 4; i++) out += TAG_CHARS[Math.floor(random() * TAG_CHARS.length) % TAG_CHARS.length];
  return out;
}
