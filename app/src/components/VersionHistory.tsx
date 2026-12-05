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

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { Confirm } from "./Confirm";
import { ContextMenu, type MenuAction, type MenuAt } from "./ContextMenu";
import { ContentCopyIcon, DownloadIcon, MoreHorizIcon, OpenInNewIcon, RestoreIcon } from "./icons";
import { myFilesApi, type FileVersion } from "../lib/myFilesApi";
import { errorKey, type MyFilesEntry } from "../lib/myFiles";
import { formatBytes, formatDate } from "../lib/format";
import { useT } from "../lib/i18n";
import { backdropClose } from "../lib/backdrop";
import "../styles/Confirm.css";
import "../styles/VersionHistory.css";

type Props = {
  entry: MyFilesEntry;
  /** Shows an older version in the viewer, read only. */
  onOpen: (version: FileVersion) => void;
  /** An older version became the current one. */
  onRestored: (revisionUid: string) => void;
  /** A short word on what was done, or what went wrong. */
  onNote: (text: string) => void;
};

type RowProps = {
  version: FileVersion;
  openable: boolean;
  busy: boolean;
  onOpen: () => void;
  /** Opens the version's menu with its right edge at `x`. */
  onMenu: (x: number, y: number) => void;
};

/** One version: its date and the Current mark, its size and uploader under them, its menu at the end. */
function VersionRow({ version, openable, busy, onOpen, onMenu }: RowProps) {
  const t = useT();
  const sub = [formatBytes(version.size), version.author ? t("versions.by", { author: version.author }) : ""].filter(Boolean).join(" · ");
  return (
    <li
      className={`vh-row${version.current ? " current" : ""}${openable ? " openable" : ""}`}
      onClick={() => openable && onOpen()}
      onContextMenu={(e) => {
        if (!openable) return;
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <div className="vh-text">
        <div className="vh-line">
          <span className="vh-date">{formatDate(version.createdMs)}</span>
          {version.current && <span className="vh-badge">{t("versions.current")}</span>}
        </div>
        <div className="vh-sub">{sub}</div>
      </div>
      {!version.current && (
        <button
          className="vh-more"
          aria-label={t("selection.more")}
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            const box = e.currentTarget.getBoundingClientRect();
            onMenu(box.right, box.bottom + 4);
          }}
        >
          <MoreHorizIcon size={17} />
        </button>
      )}
    </li>
  );
}

/** The versions Drive keeps of a file, newest first, and what can be done with an older one. */
export function VersionList({ entry, onOpen, onRestored, onNote }: Props) {
  const t = useT();
  const [versions, setVersions] = useState<FileVersion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<FileVersion | null>(null);
  const [reload, setReload] = useState(0);
  const [menuAt, setMenuAt] = useState<MenuAt<FileVersion> | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    setVersions(null);
    setFailed(false);
    myFilesApi
      .versions(entry.uid, stop.signal)
      .then((got) => !stop.signal.aborted && setVersions(got))
      .catch(() => !stop.signal.aborted && setFailed(true));
    return () => stop.abort();
  }, [entry.uid, entry.revisionUid, reload]);

  async function act(version: FileVersion, run: () => Promise<string>) {
    setBusy(version.uid);
    try {
      onNote(await run());
    } catch (e) {
      onNote(t(errorKey(e)));
    } finally {
      setBusy(null);
    }
  }

  const restore = (version: FileVersion) =>
    act(version, async () => {
      setRestoring(null);
      await myFilesApi.restoreVersion(entry.uid, version.uid);
      onRestored(version.uid);
      setReload((n) => n + 1);
      return t("versions.restored");
    });
  const copy = (version: FileVersion) =>
    act(version, async () => t("versions.copied", { name: (await myFilesApi.copyVersion(entry.uid, version.uid)).name }));
  const download = async (version: FileVersion) => {
    const dir = await invoke<string | null>("pick_save_folder").catch(() => null);
    if (typeof dir !== "string") return;
    await act(version, async () => t("versions.downloaded", { path: (await myFilesApi.downloadVersion(entry.uid, version.uid, dir)).path }));
  };

  const actionsFor = (v: FileVersion): MenuAction[] => [
    { key: "open", label: t("versions.open"), icon: <OpenInNewIcon size={16} />, onSelect: () => onOpen(v) },
    { key: "restore", label: t("versions.restore"), icon: <RestoreIcon size={16} />, onSelect: () => setRestoring(v) },
    { key: "copy", label: t("versions.saveCopy"), icon: <ContentCopyIcon size={16} />, onSelect: () => void copy(v) },
    { key: "download", label: t("selection.download"), icon: <DownloadIcon size={16} />, onSelect: () => void download(v) },
  ];
  const openable = (v: FileVersion) => !v.current && busy === null;

  if (failed) return <p className="vh-note">{t("versions.failed")}</p>;
  if (!versions) {
    return (
      <ul className="vh-list" aria-hidden>
        {[0, 1, 2].map((i) => (
          <li key={i} className="vh-row">
            <div className="vh-text">
              <div className="vh-line">
                <span className="g-skel vh-skel date" />
              </div>
              <div className="vh-sub">
                <span className="g-skel vh-skel sub" />
              </div>
            </div>
            <span className="vh-more" />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <>
      <ul className="vh-list">
        {versions.map((v) => (
          <VersionRow
            key={v.uid}
            version={v}
            openable={openable(v)}
            busy={busy !== null}
            onOpen={() => onOpen(v)}
            onMenu={(x, y) => setMenuAt({ x, y, target: v })}
          />
        ))}
      </ul>
      {versions.length <= 1 && <p className="vh-note">{t("versions.none")}</p>}
      {menuAt && (
        <ContextMenu x={menuAt.x} y={menuAt.y} align="end" actions={actionsFor(menuAt.target)} onClose={() => setMenuAt(null)} />
      )}
      {restoring && (
        <Confirm
          title={t("versions.restoreTitle")}
          message={t("versions.restoreBody", { date: formatDate(restoring.createdMs) })}
          confirmLabel={t("versions.restore")}
          onCancel={() => setRestoring(null)}
          onConfirm={() => void restore(restoring)}
        />
      )}
    </>
  );
}

/** The version history of a file in a dialog of its own, as the file's menu opens it. */
export function VersionDialog({ onClose, ...list }: Props & { onClose: () => void }) {
  const t = useT();
  const [note, setNote] = useState("");
  return createPortal(
    <div className="cf-backdrop" {...backdropClose(onClose)}>
      <div className="cf-panel vh-panel" role="dialog" aria-label={t("versions.title")} onClick={(e) => e.stopPropagation()}>
        <h3 className="cf-title">{t("versions.title")}</h3>
        <p className="vh-file">{list.entry.name}</p>
        <VersionList
          {...list}
          onNote={(text) => {
            setNote(text);
            list.onNote(text);
          }}
        />
        {note && <p className="vh-note">{note}</p>}
        <div className="cf-actions">
          <button className="cf-btn" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
