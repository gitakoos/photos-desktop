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

import { useEffect, useRef, useState } from "react";
import { TooltipLayer } from "./Tooltip";
import { CloseIcon, FileIcon, InfoIcon } from "./icons";
import { needsAttention, type SyncConflict, type SyncedFolder } from "../lib/computers";
import { backdropClose } from "../lib/backdrop";
import { formatDate } from "../lib/format";
import { useT } from "../lib/i18n";
import { isWindows } from "../lib/platform";
import "../styles/Confirm.css";
import "../styles/AlbumDialogs.css";
import "../styles/Computers.css";

export type Keep = "drive" | "local" | "both";

/** The synced folders' conflicts and held deletes, one line each above the folders. */
export function SyncBanners({
  folders,
  onConflicts,
  onHeld,
}: {
  folders: readonly SyncedFolder[];
  onConflicts: () => void;
  onHeld: (folder: SyncedFolder, apply: boolean) => void;
}) {
  const t = useT();
  const { conflicts, held } = needsAttention(folders);
  if (conflicts === 0 && held.length === 0) return null;
  const sideWord = (side: "here" | "drive") => t(side === "drive" ? "computers.sideDrive" : isWindows ? "computers.sideHere" : "computers.sideHereLinux");
  return (
    <div className="cmp-banners">
      {conflicts > 0 && (
        <div className="cmp-banner" role="status">
          <InfoIcon size={18} />
          <span className="cmp-banner-text">{t("computers.conflictsBanner", { count: conflicts })}</span>
          <button className="mfv-btn" onClick={onConflicts}>
            {t("computers.reviewConflicts")}
          </button>
        </div>
      )}
      {held.map((f) => (
        <div className="cmp-banner warn" role="alert" key={f.id}>
          <InfoIcon size={18} />
          <span className="cmp-banner-text">{t("computers.heldBanner", { count: f.held!.count, name: f.name, side: sideWord(f.held!.side) })}</span>
          <button className="mfv-btn" onClick={() => onHeld(f, false)}>
            {t("computers.heldRestore")}
          </button>
          <button className="mfv-btn danger" onClick={() => onHeld(f, true)}>
            {t("computers.heldApply")}
          </button>
        </div>
      ))}
    </div>
  );
}

/** Every conflict of the synced folders, each with its three ways out. */
export function ConflictsDialog({
  folders,
  onKeep,
  onClose,
}: {
  folders: readonly SyncedFolder[];
  onKeep: (folder: SyncedFolder, conflict: SyncConflict, keep: Keep) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const rows = folders.flatMap((f) => f.conflicts.map((c) => ({ folder: f, conflict: c })));

  useEffect(() => {
    if (rows.length === 0) onClose();
  }, [rows.length, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const keep = async (folder: SyncedFolder, conflict: SyncConflict, choice: Keep) => {
    setError("");
    setWorking(`${folder.id}/${conflict.rel}`);
    try {
      await onKeep(folder, conflict, choice);
    } catch {
      setError(t("computers.conflictFailed"));
    } finally {
      setWorking(null);
    }
  };

  return (
    <div className="cf-backdrop" ref={root} {...backdropClose(onClose)}>
      <TooltipLayer within={root} />
      <div className="cf-panel ad-picker cmp-dlg cmp-conflicts" role="dialog" aria-label={t("computers.conflictsTitle")} onClick={(e) => e.stopPropagation()}>
        <div className="ad-picker-head">
          <div className="ad-picker-titles">
            <h3 className="cf-title">{t("computers.conflictsTitle")}</h3>
            <p className="cf-msg">{t(isWindows ? "computers.conflictsHelp" : "computers.conflictsHelpLinux")}</p>
          </div>
          <button className="ad-close" onClick={onClose} data-tip={t("common.close")} aria-label={t("common.close")}>
            <CloseIcon size={18} />
          </button>
        </div>
        <ul className="cmp-conflict-list">
          {rows.map(({ folder, conflict }) => {
            const busy = working === `${folder.id}/${conflict.rel}`;
            return (
              <li className="cmp-conflict" key={`${folder.id}/${conflict.rel}`}>
                <FileIcon size={20} />
                <span className="cmp-conflict-main">
                  <span className="cmp-conflict-name" title={`${folder.name}/${conflict.rel}`}>
                    {conflict.rel}
                  </span>
                  <span className="cmp-conflict-sub" title={conflict.copy}>
                    {t("computers.conflictWhere", { folder: folder.name, when: formatDate(conflict.atMs) })}
                  </span>
                </span>
                <span className="cmp-conflict-acts">
                  <button className="mfv-btn" disabled={!!working} onClick={() => void keep(folder, conflict, "drive")}>
                    {t("computers.keepDrive")}
                  </button>
                  <button className="mfv-btn" disabled={!!working} onClick={() => void keep(folder, conflict, "local")}>
                    {t(isWindows ? "computers.keepLocal" : "computers.keepLocalLinux")}
                  </button>
                  <button className="mfv-btn" disabled={!!working} aria-busy={busy} onClick={() => void keep(folder, conflict, "both")}>
                    {t("computers.keepBoth")}
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
        {error && <div className="ad-error">{error}</div>}
      </div>
    </div>
  );
}
