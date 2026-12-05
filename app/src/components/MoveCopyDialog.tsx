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

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { NameDialog } from "./AlbumDialogs";
import { TooltipLayer } from "./Tooltip";
import { ChevronRightIcon, CloseIcon, FolderIcon, NewFolderIcon } from "./icons";
import { ancestorsOf, canLandIn, isBlocked, PICKER_ROOT, type PickerLimits } from "../lib/myFilesPanes";
import { errorKey, type Crumb } from "../lib/myFiles";
import { backdropClose } from "../lib/backdrop";
import type { TFunc } from "../lib/i18n";
import "../styles/Confirm.css";
import "../styles/AlbumDialogs.css";
import "../styles/MyFilesPicker.css";
import "../styles/MyFilesPanes.css";

type Tn = (key: string, n: number, vars?: Record<string, string | number>) => string;

/** A folder of My files as the picker lists it. */
export type PickerFolder = { uid: string; name: string; hasChildren: boolean };

/** Where the items go: the folder's uid, undefined for the top of My files, and the way down to it. */
export type PickedDestination = { uid: string | undefined; path: Crumb[] };

type Loaded = PickerFolder[] | "loading" | { failed: string };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const SKELETON_ROWS = [0, 1, 2, 3, 4];
const uidOf = (key: string): string | undefined => (key === PICKER_ROOT ? undefined : key);

/**
 * Picks the folder of My files that items are moved or copied into: the folders as a tree opened
 * one level at a time, the place picked shown as a path, and a new folder made where it is
 * needed. The items themselves and what is under them cannot be picked, nor, for a move, the
 * folder they are already in.
 */
export function MoveCopyDialog({
  t,
  tn,
  mode,
  count,
  itemName,
  limits,
  root: rootFolder,
  loadFolders,
  createFolder,
  onConfirm,
  onCancel,
}: {
  t: TFunc;
  tn: Tn;
  mode: "move" | "copy";
  /** How many items go. */
  count: number;
  /** The name of the one item that goes, said in place of the count. */
  itemName?: string;
  limits: PickerLimits;
  /** The folder the tree starts at in place of My files, named as given. */
  root?: { uid: string; name: string };
  /** The folders straight inside one, undefined for the top of the tree; the caller leaves out the folders that cannot be shown. */
  loadFolders: (parentUid?: string) => Promise<PickerFolder[]>;
  createFolder: (parentUid: string | undefined, name: string) => Promise<{ uid: string; name: string }>;
  /** Moves or copies the items; a failure it throws is shown in the dialog, which stays open. */
  onConfirm: (destination: PickedDestination) => void | Promise<void>;
  onCancel: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const topName = rootFolder?.name ?? t("myFilesView.title");
  const treeRef = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([PICKER_ROOT]));
  const [parentOf, setParentOf] = useState<Map<string, string>>(() => new Map());
  const [names, setNames] = useState<Map<string, string>>(() => new Map());
  const [chosen, setChosen] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [creating, setCreating] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const load = useCallback(
    (key: string) => {
      setLoaded((now) => ({ ...now, [key]: "loading" }));
      loadFolders(uidOf(key))
        .then((list) => {
          if (!live.current) return;
          const sorted = [...list].sort((a, b) => collator.compare(a.name, b.name));
          setLoaded((now) => ({ ...now, [key]: sorted }));
          setParentOf((now) => new Map([...now, ...sorted.map((f) => [f.uid, key] as const)]));
          setNames((now) => new Map([...now, ...sorted.map((f) => [f.uid, f.name] as const)]));
        })
        .catch((e) => live.current && setLoaded((now) => ({ ...now, [key]: { failed: t(errorKey(e)) } })));
    },
    [loadFolders, t],
  );

  useEffect(() => load(PICKER_ROOT), [load]);

  const landable = (key: string) => canLandIn(key, parentOf, limits);
  const blocked = (key: string) => key !== PICKER_ROOT && isBlocked(key, parentOf, limits);

  useEffect(() => {
    if (chosen === null && canLandIn(PICKER_ROOT, parentOf, limits)) setChosen(PICKER_ROOT);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = (key: string) => {
    if (blocked(key)) return;
    const opening = !expanded.has(key);
    const state = loaded[key];
    if (opening && (state === undefined || (typeof state === "object" && "failed" in state))) load(key);
    setExpanded((now) => {
      const next = new Set(now);
      if (opening) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const path: Crumb[] = useMemo(() => {
    if (chosen === null) return [];
    const top: Crumb = { uid: PICKER_ROOT, name: topName };
    if (chosen === PICKER_ROOT) return [top];
    return [top, ...[...ancestorsOf(chosen, parentOf), chosen].map((uid) => ({ uid, name: names.get(uid) ?? "" }))];
  }, [chosen, parentOf, names, topName]);

  const confirm = async () => {
    if (chosen === null || !landable(chosen) || working) return;
    setWorking(true);
    setError("");
    try {
      await onConfirm({ uid: uidOf(chosen), path: path.slice(1) });
    } catch (e) {
      if (live.current) setError(t(errorKey(e)));
    } finally {
      if (live.current) setWorking(false);
    }
  };

  const makeFolder = async (name: string) => {
    const parent = chosen ?? PICKER_ROOT;
    setCreating(true);
    setError("");
    try {
      const made = await createFolder(uidOf(parent), name);
      if (!live.current) return;
      const folder: PickerFolder = { uid: made.uid, name: made.name || name, hasChildren: false };
      setLoaded((now) => {
        const here = now[parent];
        const list = Array.isArray(here) ? here.filter((f) => f.uid !== folder.uid) : [];
        return { ...now, [parent]: [...list, folder].sort((a, b) => collator.compare(a.name, b.name)) };
      });
      setParentOf((now) => new Map(now).set(folder.uid, parent));
      setNames((now) => new Map(now).set(folder.uid, folder.name));
      setExpanded((now) => new Set(now).add(parent));
      setChosen(folder.uid);
      setNaming(false);
    } catch (e) {
      if (live.current) {
        setError(t(errorKey(e)));
        setNaming(false);
      }
    } finally {
      if (live.current) setCreating(false);
    }
  };

  useEffect(() => {
    if (naming) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onCancel();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [naming, onCancel]);

  /** The arrow keys walk the rows as they are drawn; Right opens a folder, Left closes it, Enter and Space pick it. */
  const rowKey = (key: string, e: ReactKeyboardEvent) => {
    const step = (by: number) => {
      const rows = [...(treeRef.current?.querySelectorAll<HTMLElement>(".mfp-mv-pick") ?? [])];
      const at = rows.indexOf(e.currentTarget as HTMLElement);
      rows[Math.max(0, Math.min(rows.length - 1, at + by))]?.focus();
    };
    let handled = true;
    if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") step(-1);
    else if (e.key === "ArrowRight") {
      if (!expanded.has(key)) toggle(key);
      else step(1);
    } else if (e.key === "ArrowLeft") {
      if (expanded.has(key) && key !== PICKER_ROOT) toggle(key);
      else {
        const parent = parentOf.get(key);
        if (parent !== undefined) treeRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(parent)}"]`)?.focus();
      }
    } else if (e.key === "Enter" && chosen === key && landable(key)) void confirm();
    else if (e.key === "Enter" || e.key === " ") {
      if (landable(key)) setChosen(key);
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const row = (key: string, name: string, depth: number, hasChildren: boolean) => {
    const isBlockedRow = blocked(key);
    const open = expanded.has(key) && !isBlockedRow;
    const canPick = landable(key);
    const here = loaded[key];
    const reason = isBlockedRow ? t("myFilesPanes.cannotIntoItself") : !canPick ? t("myFilesPanes.alreadyHere") : undefined;
    return (
      <div role="none" key={key || "root"}>
        <div
          className={`mfp-mv-row${chosen === key ? " on" : ""}${canPick ? "" : " off"}`}
          style={{ paddingLeft: 6 + depth * 20 }}
        >
          {hasChildren && !isBlockedRow ? (
            <button
              className={`mfp-mv-twist${open ? " open" : ""}`}
              tabIndex={-1}
              aria-label={t(open ? "myFilesPanes.collapse" : "myFilesPanes.expand")}
              onClick={() => toggle(key)}
            >
              <ChevronRightIcon size={18} />
            </button>
          ) : (
            <span className="mfp-mv-twist" aria-hidden />
          )}
          <button
            className="mfp-mv-pick"
            role="treeitem"
            data-key={key}
            autoFocus={key === PICKER_ROOT}
            aria-level={depth + 1}
            aria-selected={chosen === key}
            aria-expanded={hasChildren && !isBlockedRow ? open : undefined}
            aria-disabled={!canPick}
            data-tip={reason}
            onClick={() => canPick && setChosen(key)}
            onDoubleClick={() => hasChildren && toggle(key)}
            onKeyDown={(e) => rowKey(key, e)}
          >
            <FolderIcon size={18} />
            <span className="mfp-mv-name">{name}</span>
          </button>
        </div>
        {open && (
          <div role="group">
            {here === "loading" || here === undefined
              ? SKELETON_ROWS.slice(0, key === PICKER_ROOT ? 5 : 2).map((i) => (
                  <div className="mfp-mv-row skel" key={`s${i}`} style={{ paddingLeft: 6 + (depth + 1) * 20 }} aria-hidden>
                    <span className="mfp-mv-twist" />
                    <span className="g-skel mfp-mv-skelicon" />
                    <span className="g-skel mfp-skelline" />
                  </div>
                ))
              : "failed" in here
                ? (
                    <div className="mfp-mv-row failed" style={{ paddingLeft: 6 + (depth + 1) * 20 }}>
                      <span className="mfp-mv-twist" aria-hidden />
                      <span className="mfp-mv-error">{here.failed}</span>
                      <button className="mf-all" onClick={() => load(key)}>
                        {t("myFilesView.retry")}
                      </button>
                    </div>
                  )
                : here.length === 0 && key === PICKER_ROOT
                  ? (
                      <div className="mfp-mv-row empty" style={{ paddingLeft: 6 + (depth + 1) * 20 }}>
                        <span className="mfp-mv-twist" aria-hidden />
                        <span className="mfp-mv-note">{t("myFilesPanes.noFolders")}</span>
                      </div>
                    )
                  : here.map((f) => row(f.uid, f.name, depth + 1, f.hasChildren))}
          </div>
        )}
      </div>
    );
  };

  const canConfirm = chosen !== null && landable(chosen) && !working;

  if (naming) {
    return (
      <NameDialog
        title={t("myFilesView.newFolder")}
        confirmLabel={t("myFilesView.create")}
        placeholder={t("myFilesPanes.folderName")}
        busy={creating}
        onConfirm={(name) => void makeFolder(name)}
        onCancel={() => setNaming(false)}
      />
    );
  }

  return (
    <div className="cf-backdrop" ref={root} {...backdropClose(onCancel)}>
      <TooltipLayer within={root} />
      <div
        className="cf-panel ad-picker mfp-mv"
        role="dialog"
        aria-label={t(mode === "move" ? "myFilesPanes.moveTitle" : "myFilesPanes.copyTitle")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ad-picker-head">
          <div className="ad-picker-titles">
            <h3 className="cf-title">{t(mode === "move" ? "myFilesPanes.moveTitle" : "myFilesPanes.copyTitle")}</h3>
            <p className="cf-msg mfp-mv-what">{itemName ?? tn("myFilesView.selectedCount", count)}</p>
          </div>
          <button className="ad-close" onClick={onCancel} data-tip={t("common.cancel")} aria-label={t("common.cancel")}>
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="mfp-mv-tree" role="tree" ref={treeRef} aria-label={topName}>
          {row(PICKER_ROOT, topName, 0, true)}
        </div>

        <nav className="mf-path mfp-mv-path" aria-label={t("myFilesPanes.destination")}>
          <span className="mfp-mv-pathlabel">{t("myFilesPanes.destination")}</span>
          {path.length === 0 ? (
            <span className="mfp-mv-note">{t("myFilesPanes.pickFolder")}</span>
          ) : (
            path.map((c, i) => (
              <span className="mf-crumbwrap" key={c.uid || "root"}>
                {i > 0 && <ChevronRightIcon size={14} />}
                <button
                  className="mf-crumb"
                  disabled={i === path.length - 1 || !landable(c.uid)}
                  onClick={() => setChosen(c.uid)}
                >
                  {c.name}
                </button>
              </span>
            ))
          )}
        </nav>

        {error && <div className="ad-error mfp-mv-fail">{error}</div>}

        <div className="mfp-mv-foot">
          <button
            className="cf-btn mfp-mv-new"
            disabled={creating || working || (chosen !== null && blocked(chosen))}
            onClick={() => setNaming(true)}
          >
            <NewFolderIcon size={16} />
            <span>{t("myFilesView.newFolder")}</span>
          </button>
          <div className="cf-actions">
            <button className="cf-btn" onClick={onCancel}>
              {t("common.cancel")}
            </button>
            <button className="cf-btn primary" disabled={!canConfirm} onClick={() => void confirm()}>
              {t(mode === "move" ? "myFilesPanes.moveHere" : "myFilesPanes.copyHere")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
