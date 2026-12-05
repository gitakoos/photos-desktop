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

import { useEffect, useMemo, useRef, useState } from "react";
import { TooltipLayer } from "./Tooltip";
import { ChevronRightIcon, CloseIcon, FileIcon, FolderIcon } from "./icons";
import { addFolderErrorKey, computersApi, type FolderInspect, type LocalEntry } from "../lib/computers";
import { backdropClose } from "../lib/backdrop";
import { formatBytes } from "../lib/format";
import { useT } from "../lib/i18n";
import { isMac, isWindows } from "../lib/platform";
import { ALWAYS_LEFT_OUT, isPickedOut, rulesToSave, splitRules, togglePickedText } from "../lib/syncRules";
import "../styles/Confirm.css";
import "../styles/AlbumDialogs.css";
import "../styles/MyFilesPanes.css";
import "../styles/Settings.css";
import "../styles/Computers.css";

const IGNORE_FILE = ".protonignore";
const SKELETON_ROWS = [0, 1, 2];
const RULES_SETTLE_MS = 400;

const EXAMPLES: readonly [string, string][] = [
  ["*.psd", "computers.exType"],
  ["node_modules/", "computers.exFolder"],
  ["/Archive/2019/", "computers.exPath"],
  ["!cover.psd", "computers.exKeep"],
];

type Level = LocalEntry[] | "loading" | "failed";

const childRel = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
/** Names on the disks of Windows and macOS match whatever their letter case. */
const CASELESS = isWindows || isMac;

/**
 * Sets what a synced folder leaves out before it syncs, or later: the folder's size, a tree of
 * it where an unticked item stays on this computer, and its rules as text. Both show the one
 * `.protonignore` text: unticking writes the item's line into it, a line written there unticks
 * the item, and the text is what is saved.
 */
export function SyncFolderDialog({
  mode,
  path,
  shownPath = path,
  onConfirm,
  onCancel,
}: {
  mode: "add" | "edit";
  path: string;
  /** The path as the person knows it, when `path` is the document portal's view of the folder. */
  shownPath?: string;
  /** Called with the folder's new rules, or null to leave a folder without them as it is. */
  onConfirm: (rules: string | null) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<FolderInspect | "failed" | null>(null);
  const [leaveOut, setLeaveOut] = useState(false);
  const [text, setText] = useState("");
  const { picked, other } = useMemo(() => splitRules(text), [text]);
  const [advanced, setAdvanced] = useState(false);
  const [levels, setLevels] = useState<Record<string, Level>>({});
  const levelsNow = useRef(levels);
  levelsNow.current = levels;
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    computersApi.inspect(path).then(
      (found) => {
        if (!live) return;
        setInfo(found);
        const rules = splitRules(found.rules);
        setText(found.rules ?? "");
        const any = rules.picked.length > 0 || !!rules.other.trim();
        setLeaveOut(any);
        setAdvanced(!!rules.other.trim());
        if (any) load("");
      },
      () => live && setInfo("failed"),
    );
    return () => {
      live = false;
    };
  }, [path]);

  const written = leaveOut ? other : "";
  const writtenNow = useRef(written);
  writtenNow.current = written;

  const load = (rel: string, quiet = false) => {
    if (!quiet) setLevels((now) => ({ ...now, [rel]: "loading" }));
    computersApi.listLocal(path, rel, writtenNow.current).then(
      (entries) => setLevels((now) => ({ ...now, [rel]: rel ? entries : entries.filter((e) => e.name !== IGNORE_FILE) })),
      () => setLevels((now) => ({ ...now, [rel]: "failed" })),
    );
  };

  useEffect(() => {
    const again = setTimeout(() => {
      for (const [rel, here] of Object.entries(levelsNow.current)) if (Array.isArray(here)) load(rel, true);
    }, RULES_SETTLE_MS);
    return () => clearTimeout(again);
  }, [written]);

  const toggleOpen = (rel: string) => {
    setOpen((now) => {
      const next = new Set(now);
      if (next.has(rel)) next.delete(rel);
      else {
        next.add(rel);
        if (levels[rel] === undefined || levels[rel] === "failed") load(rel);
      }
      return next;
    });
  };

  const hadRules = info !== null && info !== "failed" && info.rules !== null;

  async function confirm() {
    setError("");
    setWorking(true);
    try {
      await onConfirm(rulesToSave(leaveOut, text, hadRules));
    } catch (e) {
      setError(t(addFolderErrorKey(e)));
      setWorking(false);
    }
  }

  const level = (rel: string, depth: number, inRuled = false) => {
    const here = levels[rel];
    const indent = { paddingLeft: 6 + depth * 20 };
    if (here === undefined || here === "loading") {
      return SKELETON_ROWS.map((i) => (
        <div className="mfp-mv-row skel" key={`s${i}`} style={indent} aria-hidden>
          <span className="mfp-mv-twist" />
          <span className="g-skel mfp-mv-skelicon" />
          <span className="g-skel mfp-skelline" />
        </div>
      ));
    }
    if (here === "failed") {
      return (
        <div className="mfp-mv-row failed" style={indent}>
          <span className="mfp-mv-twist" aria-hidden />
          <span className="mfp-mv-error">{t("computers.errNotFound")}</span>
          <button className="mf-all" onClick={() => load(rel)}>
            {t("myFilesView.retry")}
          </button>
        </div>
      );
    }
    return here.map((entry) => {
      const itemRel = childRel(rel, entry.name);
      const dir = entry.kind === "dir";
      const isOpen = dir && open.has(itemRel);
      const ruled = !!entry.ruled || !!inRuled;
      const out = ruled || isPickedOut(picked, itemRel, CASELESS);
      const underOut = ruled || (out && !picked.some((p) => (CASELESS ? p.rel.toLowerCase() === itemRel.toLowerCase() : p.rel === itemRel)));
      return (
        <div role="none" key={itemRel}>
          <div className={`mfp-mv-row cmp-tree-row${out ? " off" : ""}${ruled ? " ruled" : ""}`} style={indent} data-tip={ruled ? t("computers.ruledHint") : undefined}>
            {dir ? (
              <button
                className={`mfp-mv-twist${isOpen ? " open" : ""}`}
                tabIndex={-1}
                aria-label={t(isOpen ? "myFilesPanes.collapse" : "myFilesPanes.expand")}
                onClick={() => toggleOpen(itemRel)}
              >
                <ChevronRightIcon size={18} />
              </button>
            ) : (
              <span className="mfp-mv-twist" aria-hidden />
            )}
            <label className="cmp-tree-pick" role="treeitem" aria-level={depth + 1} aria-expanded={dir ? isOpen : undefined}>
              <input
                type="checkbox"
                className="cmp-check"
                checked={!out}
                disabled={underOut || working}
                onChange={() => setText((now) => togglePickedText(now, { rel: itemRel, dir }, CASELESS))}
              />
              {dir ? <FolderIcon size={18} /> : <FileIcon size={18} />}
              <span className="mfp-mv-name">{entry.name}</span>
              {!dir && entry.size !== undefined && <span className="cmp-tree-size">{formatBytes(entry.size)}</span>}
            </label>
          </div>
          {isOpen && <div role="group">{level(itemRel, depth + 1, ruled)}</div>}
        </div>
      );
    });
  };

  const title = t(mode === "add" ? "computers.addTitle" : "computers.leaveOut");
  const sizeLine =
    info === null
      ? t("computers.counting")
      : info === "failed"
        ? t("computers.errNotFound")
        : t(info.complete ? "computers.folderSize" : "computers.folderSizeMore", { count: info.files, size: formatBytes(info.bytes) });

  return (
    <div className="cf-backdrop" ref={root} {...backdropClose(onCancel)}>
      <TooltipLayer within={root} />
      <div className="cf-panel ad-picker mfp-mv cmp-dlg" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="ad-picker-head">
          <div className="ad-picker-titles">
            <h3 className="cf-title">{title}</h3>
            <p className="cf-msg mfp-mv-what cmp-dlg-path" title={shownPath}>
              {shownPath}
            </p>
            <p className="cmp-dlg-size">{sizeLine}</p>
          </div>
          <button className="ad-close" onClick={onCancel} data-tip={t("common.cancel")} aria-label={t("common.cancel")}>
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="cmp-dlg-body">
          <label className="cmp-dlg-switch">
            <input
              type="checkbox"
              className="st-switch"
              checked={leaveOut}
              disabled={info === null || working}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                setLeaveOut(on);
                if (on && levels[""] === undefined) load("");
              }}
            />
            <span>{t("computers.leaveOutSwitch")}</span>
          </label>

          {leaveOut && (
            <>
              <p className="cmp-dlg-hint">{t("computers.leaveOutHint")}</p>
              <div className="mfp-mv-tree cmp-tree" role="tree" aria-label={t("computers.leaveOutSwitch")}>
                {level("", 0)}
              </div>

              <button className={`cmp-dlg-more${advanced ? " open" : ""}`} aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>
                <ChevronRightIcon size={18} />
                <span>{t("computers.advanced")}</span>
              </button>
              {advanced && (
                <div className="cmp-rules">
                  <p className="cmp-dlg-hint">{t("computers.rulesHelp")}</p>
                  <textarea
                    className="cmp-rules-text"
                    value={text}
                    spellCheck={false}
                    rows={5}
                    disabled={working}
                    aria-label={t("computers.advanced")}
                    onChange={(e) => setText(e.currentTarget.value)}
                  />
                  <dl className="cmp-examples">
                    {EXAMPLES.map(([rule, key]) => (
                      <div key={rule} className="cmp-example">
                        <dt>
                          <code>{rule}</code>
                        </dt>
                        <dd>{t(key)}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="cmp-dlg-hint">
                    {t("computers.alwaysOut")} {ALWAYS_LEFT_OUT.join(", ")}
                  </p>
                </div>
              )}
              <p className="cmp-dlg-hint">{t("computers.rulesWhere")}</p>
            </>
          )}
        </div>

        {error && <div className="ad-error mfp-mv-fail">{error}</div>}
        <div className="cf-actions cmp-dlg-foot">
          <button className="cf-btn" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button className="cf-btn primary" disabled={working || info === null || info === "failed"} onClick={() => void confirm()}>
            {t(mode === "add" ? "computers.startSyncing" : "computers.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
