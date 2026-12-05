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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Confirm } from "../components/Confirm";
import { PlayArrowIcon } from "../components/icons";
import { useThumbnails } from "../hooks/useThumbnails";
import { Marquee, SelectionBar, useSelection } from "../hooks/useSelection";
import { formatBytes, locale } from "../lib/format";
import { useT, useTn } from "../lib/i18n";
import { rpc } from "../lib/rpc";
import { canMark, marksFromPicked, toggleMark, type Marks } from "../lib/duplicateMarks";
import { allBut, markEvery, marksWithout, planTrashCalls, plannedCount, unmarkedBulkGroups, type TrashCall } from "../lib/duplicateBulk";
import "../styles/Duplicates.css";

type Kind = "identical" | "similar";
type Group = { key: string; kind: Kind; uids: string[]; times: number[] };
/** `ready` is false until the finder has worked the groups out once. */
type Groups = { identical: Group[]; similar: Group[]; ignored: Group[]; ready: boolean };
type Status = { state: "idle" | "scanning" | "done" | "failed"; done: number; total: number; version: number };
type Meta = { name: string; size: number | null; mediaType: string | null };
type Tab = "identical" | "similar" | "ignored";

/** Groups drawn at first, and added with each "show more". */
const PAGE = 40;
const META_BATCH = 120;
/**
 * About how many photos one call sends to the trash, so a large clean-up never runs into a
 * call's time limit (the SDK trashes ten per request).
 */
const TRASH_CHUNK = 200;

/** How far a move to the trash has got. Kept outside the page, which may be left while it runs. */
type Moving = { done: number; total: number } | null;
let keptMoving: Moving = null;
const movingListeners = new Set<(m: Moving) => void>();
function publishMoving(m: Moving) {
  keptMoving = m;
  movingListeners.forEach((l) => l(m));
}

// The choices outlive the page, so a look at a group in the viewer and back keeps them.
let keptMarks: Marks = new Map();
let keptTab: Tab = "identical";

/**
 * The duplicate finder, as the phone has it: identical copies and similar photos in groups,
 * each copy marked to go with a click. One copy of every group always stays, unless the user
 * deletes the whole group on purpose. What goes is moved to the trash, where it can be restored.
 */
export function Duplicates({
  onView,
  onTrashed,
  bandStart,
}: {
  /** Shows a group's photos in the viewer, starting at one of them. */
  onView: (uids: string[], at: string) => void;
  /** The photos moved to the trash, so the timeline drops them too. */
  onTrashed: (uids: string[]) => void;
  /** Filled with this page's band start, which the shell hands every press on its scroll area. */
  bandStart?: { current: ((e: React.MouseEvent) => void) | null };
}) {
  const t = useT();
  const tn = useTn();
  const [status, setStatus] = useState<Status | null>(null);
  const [groups, setGroups] = useState<Groups | null>(null);
  const [tab, setTabState] = useState<Tab>(keptTab);
  const [marks, setMarksState] = useState<Marks>(keptMarks);
  const [shownCount, setShownCount] = useState(PAGE);
  const [meta, setMeta] = useState<Record<string, Meta>>({});
  const [confirm, setConfirm] = useState<{ whole: Group | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState<Moving>(keptMoving);
  useEffect(() => {
    movingListeners.add(setMoving);
    setMoving(keptMoving);
    return () => {
      movingListeners.delete(setMoving);
    };
  }, []);
  // A move started before the page was left and opened again still holds the buttons.
  const working = busy || moving !== null;
  const [toast, setToast] = useState("");

  const setTab = (next: Tab) => {
    keptTab = next;
    setTabState(next);
    setShownCount(PAGE);
  };
  const setMarks = (next: Marks) => {
    keptMarks = next;
    setMarksState(next);
  };

  // The scan starts with the page and runs on by itself; the page follows it while open.
  const groupsAt = useRef(-1);
  const lastFetch = useRef(0);
  const loadGroups = useCallback(async (version: number) => {
    groupsAt.current = version;
    lastFetch.current = Date.now();
    const next = await rpc<Groups>("duplicatesGroups").catch(() => null);
    if (next) setGroups(next);
  }, []);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const follow = async (method: "duplicatesStart" | "duplicatesStatus") => {
      const s = await rpc<Status>(method).catch(() => null);
      if (!live) return;
      if (s) {
        setStatus(s);
        // While the scan runs the groups are read again every few seconds, not on every step.
        const due = s.state !== "scanning" || Date.now() - lastFetch.current > 3000;
        if (s.version !== groupsAt.current && due) await loadGroups(s.version);
      }
      if (live) timer = setTimeout(() => void follow("duplicatesStatus"), s?.state === "scanning" ? 1000 : 4000);
    };
    void follow("duplicatesStart");
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [loadGroups]);

  // Marks of photos no longer in any group fall away.
  useEffect(() => {
    if (!groups?.ready) return;
    const present = new Map([...groups.identical, ...groups.similar].map((g) => [g.key, new Set(g.uids)]));
    let changed = false;
    const next: Marks = new Map();
    for (const [key, set] of marks) {
      const uids = present.get(key);
      const kept = new Set([...set].filter((u) => uids?.has(u)));
      if (kept.size !== set.size) changed = true;
      if (kept.size && uids && kept.size < uids.size) next.set(key, kept);
      else if (kept.size) changed = true;
    }
    if (changed) setMarks(next);
    // Only a new set of groups prunes; `marks` is read as it stands then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups]);

  const list = groups ? groups[tab] : [];
  const visible = list.slice(0, shownCount);
  const visibleUids = useMemo(() => visible.flatMap((g) => g.uids), [visible]);

  // A band over the tiles marks what it sweeps, as a selection does elsewhere; the marks stay
  // the one record, and the band's selection follows them.
  const pageRef = useRef<HTMLDivElement>(null);
  const banding = tab !== "ignored" && !working;
  const sel = useSelection(pageRef, banding, () => setConfirm({ whole: null }));
  sel.order.current = banding ? visibleUids : [];
  const markedUids = useMemo(() => new Set([...marks.values()].flatMap((set) => [...set])), [marks]);
  const sameAs = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((u) => b.has(u));
  useEffect(() => {
    if (!sameAs(sel.selected, markedUids)) sel.setSelected(new Set(markedUids));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markedUids]);
  useEffect(() => {
    if (sameAs(sel.selected, markedUids)) return;
    setMarks(marksFromPicked(marks, list, sel.selected));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel.selected]);
  useEffect(() => {
    if (!bandStart) return;
    bandStart.current = banding ? sel.containerProps.onMouseDown : null;
    return () => {
      bandStart.current = null;
    };
  });
  const thumbs = useThumbnails(visibleUids);

  // Names and sizes for the copies on screen, read a batch at a time.
  useEffect(() => {
    const missing = visibleUids.filter((u) => !meta[u]);
    if (missing.length === 0) return;
    let live = true;
    void (async () => {
      for (let at = 0; at < missing.length && live; at += META_BATCH) {
        const rows = await rpc<{ uid: string; name: string; size: number | null; mediaType: string | null }[]>(
          "getMetadata",
          { uids: missing.slice(at, at + META_BATCH) },
        ).catch(() => []);
        if (!live) return;
        setMeta((prev) => {
          const next = { ...prev };
          for (const r of rows) next[r.uid] = { name: r.name, size: r.size, mediaType: r.mediaType };
          return next;
        });
      }
    })();
    return () => {
      live = false;
    };
    // `visibleUids` is recomputed with the groups; `meta` is read as it stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleUids]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  const allGroups = useMemo(() => (groups ? [...groups.identical, ...groups.similar] : []), [groups]);
  // Marked across every group, most were never on screen and their sizes are not known.
  const { markedCount, markedBytes, sizesKnown } = useMemo(() => {
    let count = 0;
    let bytes = 0;
    let known = true;
    for (const set of marks.values()) {
      for (const u of set) {
        count++;
        const size = meta[u]?.size;
        if (size == null) known = false;
        else bytes += size;
      }
    }
    return { markedCount: count, markedBytes: bytes, sizesKnown: known };
  }, [marks, meta]);

  function onTile(group: Group, uid: string) {
    if (tab === "ignored" || working || sel.wasDragging()) return;
    if (!canMark(marks, group, uid)) {
      setToast(t("duplicates.lastCopy"));
      return;
    }
    setMarks(toggleMark(marks, group, uid));
  }

  function allButFirst(group: Group) {
    if (working) return;
    const next: Marks = new Map(marks);
    next.set(group.key, allBut(group));
    setMarks(next);
  }

  /** Marks the extras of every group in the tab that may be marked at once (duplicateBulk.ts). */
  function markEveryInTab() {
    if (working) return;
    setMarks(markEvery(marks, list));
  }

  async function ignore(group: Group, on: boolean) {
    if (working) return;
    const next: Marks = new Map(marks);
    next.delete(group.key);
    setMarks(next);
    await rpc("duplicatesIgnore", { uids: group.uids, on }).catch((e) => setToast(String(e)));
    const s = await rpc<Status>("duplicatesStatus").catch(() => null);
    if (s) {
      setStatus(s);
      await loadGroups(s.version);
    }
  }

  async function trash(whole: Group | null) {
    setConfirm(null);
    setBusy(true);
    // Whole groups per call, about TRASH_CHUNK photos each, every call's photos leaving the
    // timeline as it is done.
    const calls: TrashCall[] = whole
      ? [{ keys: [whole.key], groups: [], whole: [whole.uids] }]
      : planTrashCalls(marks, allGroups, TRASH_CHUNK);
    const total = calls.reduce((n, c) => n + plannedCount(c), 0);
    const r = { trashed: [] as string[], failed: 0, skipped: 0 };
    let done = 0;
    const sent: string[] = [];
    try {
      publishMoving({ done, total });
      for (const params of calls) {
        const part = await rpc<{ trashed: string[]; failed: number; skipped: number }>("duplicatesTrash", {
          groups: params.groups,
          whole: params.whole,
        });
        onTrashed(part.trashed);
        r.trashed.push(...part.trashed);
        r.failed += part.failed;
        r.skipped += part.skipped;
        sent.push(...params.keys);
        // By what each call was planned to take: one it skipped (changed meanwhile) is done with too.
        done += plannedCount(params);
        publishMoving({ done, total });
      }
      setToast(
        r.failed > 0
          ? t("trash.movedPartial", { ok: r.trashed.length, failed: r.failed })
          : r.skipped > 0 && r.trashed.length === 0
            ? t("duplicates.changed")
            : tn("trash.moved", r.trashed.length),
      );
    } catch {
      // The calls before the one that failed did move their photos; the rest stay marked.
      setToast(t("trash.movedPartial", { ok: r.trashed.length, failed: r.failed + total - done }));
    } finally {
      // Read as they stand now: the page may have been left and opened again meanwhile.
      setMarks(marksWithout(keptMarks, sent));
      publishMoving(null);
      const s = await rpc<Status>("duplicatesStatus").catch(() => null);
      if (s) {
        setStatus(s);
        await loadGroups(s.version);
      }
      setBusy(false);
    }
  }

  const scanning = status?.state === "scanning";
  const counts = {
    identical: groups?.identical.length ?? 0,
    similar: groups?.similar.length ?? 0,
    ignored: groups?.ignored.length ?? 0,
  };
  const hint = tab === "identical" ? "duplicates.identicalHint" : tab === "similar" ? "duplicates.similarHint" : "duplicates.ignoredHint";
  const markable = unmarkedBulkGroups(marks, list).length;

  return (
    <div className="dp-page" ref={pageRef} {...(bandStart || !banding ? {} : sel.containerProps)}>
      <Marquee rect={sel.marquee} />
      <div className="dp-head">
        <div className="dp-tabs" role="tablist">
          {(["identical", "similar", "ignored"] as Tab[]).map((key) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              className={`g-chip${tab === key ? " sel" : ""}`}
              onClick={() => setTab(key)}
            >
              {t(`duplicates.${key}`)}
              <span className="dp-tabcount">{groups?.ready ? counts[key] : " "}</span>
            </button>
          ))}
        </div>
        <div className="dp-status" aria-live="polite">
          {moving ? (
            <>
              <span>
                {t("duplicates.moving", {
                  done: moving.done.toLocaleString(locale),
                  total: moving.total.toLocaleString(locale),
                })}
              </span>
              <span className="dp-bar">
                <span style={{ width: `${moving.total ? Math.round((moving.done / moving.total) * 100) : 0}%` }} />
              </span>
            </>
          ) : scanning && status ? (
            <>
              <span>
                {status.total > 0
                  ? t("duplicates.scanning", { done: status.done.toLocaleString(locale), total: status.total.toLocaleString(locale) })
                  : t("duplicates.reading")}
              </span>
              <span className="dp-bar">
                <span style={{ width: `${status.total ? Math.round((status.done / status.total) * 100) : 0}%` }} />
              </span>
            </>
          ) : status?.state === "failed" ? (
            <>
              <span>{t("duplicates.failed")}</span>
              <button className="g-chip" onClick={() => void rpc<Status>("duplicatesStart").then(setStatus).catch(() => {})}>
                {t("duplicates.retry")}
              </button>
            </>
          ) : (
            <span>{t(hint)}</span>
          )}
        </div>
        {tab !== "ignored" && list.length > 0 && (
          <p className="dp-hint">
            {t("duplicates.pickHint")}
            {markable > 1 && (
              <button className="g-chip dp-markall" disabled={working} onClick={markEveryInTab}>
                {tn("duplicates.markEvery", markable, { count: markable.toLocaleString(locale) })}
              </button>
            )}
          </p>
        )}
      </div>

      {!groups?.ready ? (
        <div className="dp-skeleton" aria-hidden>
          {[0, 1, 2].map((i) => (
            <div key={i} className="dp-card dp-card-ghost g-skel" />
          ))}
        </div>
      ) : list.length === 0 ? (
        <div className="g-empty">
          <p className="g-empty-title">
            {t(tab === "ignored" ? "duplicates.emptyIgnored" : scanning ? "duplicates.emptyYet" : "duplicates.empty")}
          </p>
        </div>
      ) : (
        <div className="dp-list">
          {visible.map((group) => {
            const marked = marks.get(group.key);
            return (
              <section key={group.key} className="dp-card">
                <header className="dp-cardhead">
                  <span className="dp-cardtitle">
                    {t(group.kind === "identical" ? "duplicates.identicalGroup" : "duplicates.similarGroup")}
                  </span>
                  <span className="dp-cardcount">{group.uids.length}</span>
                  <div className="g-spacer" />
                  {tab !== "ignored" ? (
                    <>
                      <button className="g-chip" disabled={working} onClick={() => allButFirst(group)}>
                        {t("duplicates.allButFirst")}
                      </button>
                      <button className="g-chip" disabled={working} onClick={() => void ignore(group, true)}>
                        {t("duplicates.ignore")}
                      </button>
                      <button className="g-chip danger" disabled={working} onClick={() => setConfirm({ whole: group })}>
                        {t("duplicates.deleteGroup")}
                      </button>
                    </>
                  ) : (
                    <button className="g-chip" disabled={working} onClick={() => void ignore(group, false)}>
                      {t("duplicates.unignore")}
                    </button>
                  )}
                </header>
                <div className="dp-tiles">
                  {group.uids.map((uid, i) => {
                    const m = meta[uid];
                    const going = !!marked?.has(uid);
                    const src = thumbs[uid];
                    return (
                      <div key={uid} className={`dp-tile${going ? " going" : ""}`} data-uid={uid}>
                        <button
                          className="dp-thumb"
                          onClick={() => onTile(group, uid)}
                          onDoubleClick={() => onView(group.uids, uid)}
                          title={t("duplicates.tileHint")}
                          aria-pressed={tab !== "ignored" ? going : undefined}
                        >
                          {src ? <img src={src} alt="" draggable={false} loading="lazy" /> : <span className="dp-thumbph" />}
                          {m?.mediaType?.startsWith("video/") && (
                            <span className="dp-video">
                              <PlayArrowIcon size={16} />
                            </span>
                          )}
                          {tab !== "ignored" && (
                            <span className={`dp-mark${going ? " going" : ""}`}>
                              {t(going ? "duplicates.remove" : "duplicates.keep")}
                            </span>
                          )}
                        </button>
                        <div className="dp-name" title={m?.name}>
                          {m?.name ?? " "}
                        </div>
                        <div className="dp-sub">
                          {[m?.size ? formatBytes(m.size) : null, group.times[i] ? new Date(group.times[i]).toLocaleDateString(locale) : null]
                            .filter(Boolean)
                            .join(" · ") || " "}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
          {list.length > shownCount && (
            <button className="g-chip dp-more" onClick={() => setShownCount((n) => n + PAGE)}>
              {tn("duplicates.showMore", list.length - shownCount, { count: (list.length - shownCount).toLocaleString(locale) })}
            </button>
          )}
        </div>
      )}

      {tab !== "ignored" && (
        <SelectionBar
          count={markedCount}
          busy={working}
          onCancel={() => {
            if (!working) setMarks(new Map());
          }}
          onTrash={() => setConfirm({ whole: null })}
        />
      )}

      {confirm && (
        <Confirm
          title={t(confirm.whole ? "duplicates.confirmWholeTitle" : "duplicates.confirmTitle")}
          message={
            confirm.whole
              ? t("duplicates.confirmWholeMessage")
              : sizesKnown
                ? tn("duplicates.confirmMessage", markedCount, { size: formatBytes(markedBytes) })
                : tn("duplicates.confirmMessageCount", markedCount, {
                    count: markedCount.toLocaleString(locale),
                    groups: marks.size.toLocaleString(locale),
                  })
          }
          confirmLabel={t("selection.trash")}
          danger
          onConfirm={() => void trash(confirm.whole)}
          onCancel={() => setConfirm(null)}
        />
      )}

      {toast && <div className="g-toast">{toast}</div>}
    </div>
  );
}
