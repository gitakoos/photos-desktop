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
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { isWindows } from "../lib/platform";
import {
  IMPORT_ARCHIVE_DAMAGED,
  IMPORT_FAILED,
  IMPORT_NOTHING_FOUND,
  IMPORT_SOURCE_UNREADABLE,
  IMPORT_STORAGE_FULL,
  type UploadItem,
  type UploadStatus,
} from "../hooks/useUploads";
import { useT, useTn } from "../lib/i18n";
import { formatBytes, locale } from "../lib/format";
import { importFraction, importOwnsBar } from "../lib/importProgress";
import { ContextMenu, type MenuAt } from "./ContextMenu";
import { CheckIcon, ChevronLeftIcon, SpinnerIcon, UploadArrowIcon } from "./icons";
import type { SyncInfo } from "../lib/mountActivity";
import { myFilesApi } from "../lib/myFilesApi";
import type { MyFilesUploadInto, MyFilesUploadStatus } from "../lib/myFiles";
import { computersApi, type SyncedFolder } from "../lib/computers";
import { myFilesPlace, rowShown, UPLOAD_FILTERS, uploadRows, uploadTotals, type UploadFilter, type UploadRow } from "../lib/uploadRows";
import { countUploading, NO_SPEED, queuesFraction, sampleSpeed, speedOf, type SpeedRow } from "../lib/uploadProgress";
import { UPLOAD_EXTENSIONS } from "../lib/fileTypes";
import "../styles/Upload.css";

export const MEDIA_EXTENSIONS = [...UPLOAD_EXTENSIONS];

/**
 * The paths picked to upload: files, or one folder. On Windows the app's own picker, which also
 * reads a camera or phone over USB: what it picks there has no path, and the plugin's picker
 * reported it as nothing.
 */
export async function pickForUpload(directory: boolean, filterName: string): Promise<string[]> {
  const selected = isWindows
    ? await invoke<string[]>("pick_for_upload", { directory, filterName })
    : await open({
        multiple: !directory,
        directory,
        filters: directory ? undefined : [{ name: filterName, extensions: MEDIA_EXTENSIONS }],
      });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

/** A byte count in whole megabytes, for the unpacking line. */
function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024)).toLocaleString(locale)} MB`;
}

type Props = {
  status: UploadStatus;
  running: boolean;
  /** A refused upload, from here or from a drop anywhere else in the window. */
  error: string;
  /** The last drop held no photo or video. */
  nothingFound: boolean;
  /** How many files of the last drop, dropped or picked by name, were not a photo or video. */
  notMedia: number;
  start: (paths: string[]) => Promise<void>;
  /** Imports a Google Takeout or Ente export, from zips or a folder. */
  startImport: (paths: string[]) => Promise<void>;
  cancel: () => void;
  clear: () => void;
  /** What the app is syncing besides uploads, and why; null when nothing. */
  sync: SyncInfo | null;
  onClose: () => void;
  /** Opens a folder of My files an upload went into; its path under My files with "/" between names. */
  onOpenMyFilesFolder?: (folderUid: string, path: string) => void;
  /** Opened from My files: the folder the pickers and drops upload into, instead of Photos. */
  into?: MyFilesUploadInto | null;
};

const MY_FILES_POLL_MS = 700;
const FIRST_READ_MS = 300;
const SYNC_GAP_MS = 3000;

/** The upload into My files, read while the page is open; null when there is none to show, undefined before the first read. */
function useMyFilesUpload(): [MyFilesUploadStatus | null | undefined, () => void] {
  const [status, setStatus] = useState<MyFilesUploadStatus | null | undefined>(undefined);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const read = () =>
      void myFilesApi
        .uploadStatus()
        .then((s) => {
          const items = s.items ?? [];
          if (alive)
            setStatus(s.running || s.total > 0 || items.length > 0 ? { ...s, items, itemsTotal: s.itemsTotal ?? items.length } : null);
        })
        .catch(() => alive && setStatus(null));
    read();
    const id = window.setInterval(read, MY_FILES_POLL_MS);
    // A slow first answer never holds the page blank: past this it shows without My files.
    const wait = window.setTimeout(() => alive && setStatus((now) => (now === undefined ? null : now)), FIRST_READ_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
      window.clearTimeout(wait);
    };
  }, [tick]);
  return [status, () => setTick((n) => n + 1)];
}

/** The synced folders while one of them sends files to Drive, read while the page is open. */
function useSyncUploads(): SyncedFolder[] {
  const [folders, setFolders] = useState<SyncedFolder[]>([]);
  useEffect(() => {
    let alive = true;
    let lastSendMs = 0;
    const read = () =>
      void computersApi.status().then(
        (all) => {
          if (!alive) return;
          const sending = all.some((f) => f.current?.up);
          if (sending) lastSendMs = Date.now();
          // The gap between two files of one run keeps the list up rather than flashing the empty page.
          if (sending || Date.now() - lastSendMs > SYNC_GAP_MS) setFolders(sending ? all : []);
        },
        () => alive && setFolders([]),
      );
    read();
    const id = window.setInterval(read, MY_FILES_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  return folders;
}

const SPEED_READ_MS = 500;

const speedRowOf = (row: UploadRow): SpeedRow => ({
  id: `${row.key[0]}|${JSON.stringify(row.destination)}|${row.name}`,
  status: row.status,
  size: row.size,
  sent: row.compressing === undefined ? row.sent : undefined,
});

/** Bytes a second the shown files go up at, read twice a second; null while nothing is sending. */
function useUploadSpeed(rows: readonly UploadRow[], resetKey: string): number | null {
  const latest = useRef(rows);
  latest.current = rows;
  const [speed, setSpeed] = useState<number | null>(null);
  useEffect(() => {
    let state = NO_SPEED;
    const read = () => {
      state = sampleSpeed(state, latest.current.map(speedRowOf), Date.now());
      setSpeed(speedOf(state));
    };
    read();
    const id = window.setInterval(read, SPEED_READ_MS);
    return () => window.clearInterval(id);
  }, [resetKey]);
  return speed;
}

/** Which of the queue's rows are shown: all of them, or one kind picked from the summary. */
type Show = "all" | "done" | "uploading" | "skipped" | "failed" | "waiting";

/** What is moving first, then what needs a look, then what waits, then what is finished. */
const RANK: Record<UploadItem["status"], number> = {
  uploading: 0,
  failed: 1,
  pending: 2,
  done: 3,
  skipped: 3,
};

function itemShown(it: Pick<UploadItem, "status">, show: Show): boolean {
  if (show === "all") return true;
  if (show === "waiting") return it.status === "pending";
  return it.status === show;
}

/** How far an uploading file is, 0..1, or null before its first block is out; while its lighter
 *  copy is being made, how far that is. */
function itemProgress(it: Pick<UploadItem, "status" | "compressing" | "size" | "sent">): number | null {
  if (it.status === "uploading" && it.compressing !== undefined) return it.compressing;
  return it.status === "uploading" && it.size && it.sent ? Math.min(1, it.sent / it.size) : null;
}

const RING = 2 * Math.PI * 9;

/** The mark at the start of a row: a tick, a ring filling as the file goes, a warning, a dot. */
function StateMark({ item }: { item: Pick<UploadItem, "status" | "compressing" | "size" | "sent"> }) {
  if (item.status === "done" || item.status === "skipped") {
    return (
      <span className={`up-mark ${item.status}`}>
        <CheckIcon size={12} />
      </span>
    );
  }
  if (item.status === "failed") return <span className="up-mark failed">!</span>;
  if (item.status === "uploading") {
    const p = itemProgress(item);
    return (
      <span className="up-mark uploading">
        <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
          <circle cx="11" cy="11" r="9" className="up-ringtrack" />
          <circle
            cx="11"
            cy="11"
            r="9"
            className={`up-ringfill ${p === null ? "spin" : ""}`}
            strokeDasharray={RING}
            strokeDashoffset={p === null ? RING * 0.75 : RING * (1 - p)}
          />
        </svg>
      </span>
    );
  }
  return <span className="up-mark waiting" />;
}

/**
 * The upload screen. It takes the whole content area, over the view it was opened from,
 * which stays as it was underneath. Dropping is handled window-wide by `useUploads`, so
 * this is only the pickers plus the queue; it can be opened and left mid-upload.
 *
 * With nothing in the queue it is one large place to drop on, the import from another
 * service under it. Once files are in, the pickers move into the top bar and the screen
 * belongs to the queue: where the whole of it stands, whose counts also pick which rows
 * show, and the files, each with its state at the front.
 */
export function Upload({
  status,
  running,
  error,
  nothingFound,
  notMedia,
  start,
  startImport,
  cancel,
  clear,
  sync,
  onClose,
  onOpenMyFilesFolder,
  into,
}: Props) {
  const t = useT();
  const tn = useTn();
  const [myFilesRead, readMyFiles] = useMyFilesUpload();
  const syncUploads = useSyncUploads();
  const syncSending = syncUploads.length > 0;
  const myFiles = myFilesRead ?? null;
  const [source, setSource] = useState<UploadFilter>(into ? "myfiles" : "all");
  // Only the file picker's own failures. A refused upload belongs to `useUploads`,
  // which every way in shares, so both routes report through the one line below.
  const [pickError, setPickError] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [importMenu, setImportMenu] = useState<MenuAt<null> | null>(null);
  // Photos being copied off a camera or phone before they upload: how many of how many.
  const [deviceCopy, setDeviceCopy] = useState<{
    copied: number;
    total: number;
  } | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<{ copied: number; total: number }>("device-copy", (e) => {
      setDeviceCopy(e.payload.copied < e.payload.total ? e.payload : null);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Escape goes back, as the crumb does, unless a dialog or a menu of its own is up.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || document.querySelector(".cf-backdrop, .st-backdrop, .ap-veil, .cm")) return;
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function pick(directory: boolean) {
    setPickError("");
    try {
      if (into) {
        const picked = await open({ multiple: !directory, directory });
        const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
        if (paths.length > 0) await into.upload(paths);
        readMyFiles();
        return;
      }
      const selected = await pickForUpload(directory, t("upload.filterName"));
      if (selected.length === 0) return;
      await start(selected);
    } catch (e) {
      setPickError(String(e));
    } finally {
      setDeviceCopy(null);
    }
  }

  async function pickExport(directory: boolean) {
    setPickError("");
    try {
      const selected = await open({
        multiple: !directory,
        directory,
        filters: directory ? undefined : [{ name: t("upload.zipFilterName"), extensions: ["zip"] }],
      });
      if (!selected) return;
      await startImport(Array.isArray(selected) ? selected : [selected as string]);
    } catch (e) {
      setPickError(String(e));
    }
  }

  const importing = status.importing;
  const importLine = !importing
    ? ""
    : importing.phase === "downloading" && importing.parts > 0
      ? tn("upload.myFilesDownloading", importing.parts, {
          part: importing.part,
          parts: importing.parts,
          done: megabytes(importing.done),
          total: megabytes(importing.total),
        })
      : importing.phase === "unpacking" && importing.total > 0
      ? t("upload.importUnpacking", {
          part: importing.part,
          parts: importing.parts,
          done: megabytes(importing.done),
          total: megabytes(importing.total),
        })
      : importing.phase === "ready"
        ? t("upload.importVideos")
        : t("upload.importReading");

  const photosBusy = status.total > 0 || status.items.length > 0 || !!importing;
  // The filter is offered only while both queues have something to tell apart.
  const sourceShown: UploadFilter = (photosBusy && myFiles) || into ? source : "all";
  const totals = uploadTotals(status, myFiles, sourceShown);
  const myFilesRunning = sourceShown !== "photos" && !!myFiles?.running;
  const photosRunning = sourceShown !== "myfiles" && running;
  const anyRunning = photosRunning || myFilesRunning;
  const myFilesFailed =
    sourceShown !== "photos" &&
    !myFiles?.running &&
    (myFiles?.items.some((it) => (it.status === "failed" || it.status === "pending") && it.folderUid) ?? false);
  const settled = totals.done + totals.skipped + totals.failed;
  const queued = [...(sourceShown !== "myfiles" ? status.items : []), ...(sourceShown !== "photos" ? (myFiles?.items ?? []) : [])];
  const uploading = Math.min(countUploading(queued), Math.max(0, totals.total - settled));
  const waiting = Math.max(0, totals.total - settled - uploading);
  // Before anything is queued the bar belongs to the import, even over the totals of an
  // upload that finished earlier: its bytes while a zip downloads or unpacks, and a moving
  // bar, with no percentage, through the steps that have no count.
  const importOnly = sourceShown !== "myfiles" && importOwnsBar(importing, running) && !myFilesRunning;
  const importShare = importOnly ? importFraction(importing) : null;
  const importUncounted = importOnly && importShare === null;
  const progress =
    importShare ??
    queuesFraction([
      ...(sourceShown !== "myfiles"
        ? [{ files: status.total, settled: status.done + status.skipped + status.failed, weightTotal: status.weightTotal ?? 0, weightDone: status.weightDone ?? 0, moving: status.items }]
        : []),
      ...(sourceShown !== "photos" && myFiles
        ? [{ files: myFiles.total, settled: myFiles.done + myFiles.failed, weightTotal: myFiles.bytesTotal, weightDone: myFiles.bytesDone, moving: myFiles.items }]
        : []),
    ]);
  const moved = sourceShown !== "myfiles" ? status.moveResult : undefined;
  const busy = photosBusy || !!myFiles || syncSending;
  const importErrorKeys: Record<string, string> = {
    [IMPORT_NOTHING_FOUND]: "upload.nothingFound",
    [IMPORT_STORAGE_FULL]: "upload.importStorageFull",
    [IMPORT_ARCHIVE_DAMAGED]: "upload.importArchiveDamaged",
    [IMPORT_SOURCE_UNREADABLE]: "upload.importSourceUnreadable",
    [IMPORT_FAILED]: "upload.importFailed",
  };
  const importError = status.importError ? t(importErrorKeys[status.importError] ?? "upload.importFailed") : undefined;
  const message =
    error ||
    pickError ||
    (nothingFound ? t("upload.nothingFound") : "") ||
    (notMedia > 0 ? tn("upload.notMedia", notMedia) : "") ||
    importError;

  const counts: Record<Exclude<Show, "all">, number> = {
    done: totals.done,
    uploading,
    waiting,
    skipped: totals.skipped,
    failed: totals.failed,
  };
  // A count picked from the summary that has since gone to nothing shows everything again.
  const showing: Show = show !== "all" && counts[show] === 0 ? "all" : show;
  const chips: [Exclude<Show, "all">, string][] = [
    ["done", tn("upload.doneCount", totals.done)],
    ["uploading", tn("upload.uploadingCount", uploading)],
    ["waiting", tn("upload.waitingCount", waiting)],
    ["skipped", tn("upload.alreadyThere", totals.skipped)],
    ["failed", tn("upload.failedCount", totals.failed)],
  ];

  const sourceRows = useMemo(
    () => uploadRows(status.items, myFiles?.items ?? [], syncUploads).filter((it) => rowShown(it, sourceShown)),
    [status.items, myFiles?.items, syncUploads, sourceShown],
  );
  const speed = useUploadSpeed(sourceRows, sourceShown);
  const rows = useMemo(
    () =>
      sourceRows
        .map((it, i) => ({ it, i }))
        .filter(({ it }) => itemShown(it, showing))
        .sort((a, b) => RANK[a.it.status] - RANK[b.it.status] || a.i - b.i),
    [sourceRows, showing],
  );
  const shownRows = (sourceShown !== "myfiles" ? status.items.length : 0) + (sourceShown !== "photos" ? (myFiles?.items.length ?? 0) : 0);
  const allRows =
    (sourceShown !== "myfiles" ? (status.itemsTotal ?? status.items.length) : 0) +
    (sourceShown !== "photos" ? (myFiles?.itemsTotal ?? 0) : 0);

  const cancelShown = () => {
    if (photosRunning || (sourceShown !== "myfiles" && importing)) cancel();
    if (myFilesRunning) void myFilesApi.uploadCancel().catch(() => {});
  };
  const clearShown = () => {
    if (sourceShown !== "myfiles") clear();
    if (sourceShown !== "photos" && myFiles) void myFilesApi.uploadClear().then(readMyFiles, () => {});
  };
  const retryMyFiles = () => void myFilesApi.uploadRetry().then(readMyFiles, (e) => setPickError(String(e)));

  const destinationOf = (row: UploadRow) => {
    const d = row.destination;
    if (d.kind === "album") return <span className="up-album">{d.name}</span>;
    if (d.kind === "photos") return <span className="up-album">{t("nav.photos")}</span>;
    if (d.kind === "computer") return <span className="up-album">{myFilesPlace(d.folder, d.path)}</span>;
    const place = myFilesPlace(t("myFilesView.title"), d.path);
    return onOpenMyFilesFolder && d.folderUid ? (
      <button className="up-album up-place" title={place} onClick={() => onOpenMyFilesFolder(d.folderUid, d.path)}>
        {place}
      </button>
    ) : (
      <span className="up-album">{place}</span>
    );
  };

  const pickers = (
    <>
      <button className="up-btn ghost" onClick={() => pick(true)}>
        {t("upload.folder")}
      </button>
      <button className="up-btn" onClick={() => pick(false)}>
        {t("upload.files")}
      </button>
    </>
  );

  return (
    <section className="up-page" aria-label={t("upload.title")}>
      <header className="up-head" data-tauri-drag-region>
        <button className="g-back" onClick={onClose} title={t("common.back")}>
          <ChevronLeftIcon />
        </button>
        <h2 className="g-crumbtitle up-title">{t("upload.title")}</h2>
        <div className="up-spacer" data-tauri-drag-region />
        {busy && (
          <div className="up-headactions">
            {!into && (
              <button
                className="up-btn ghost"
                disabled={!!importing}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setImportMenu({ x: r.left, y: r.bottom + 6, target: null });
                }}
              >
                {t("upload.import")}
              </button>
            )}
            {pickers}
          </div>
        )}
      </header>

      {into && busy && (
        <p className="up-into">
          {t("upload.toPlace", {
            place: myFilesPlace(t("myFilesView.title"), into.path),
          })}
        </p>
      )}

      {/* What the app is doing besides uploads, so a "syncing" up top is never left unexplained. */}
      {sync && (
        <div className="up-sync" role="status">
          <span className="up-syncicon">
            <SpinnerIcon size={16} />
          </span>
          <div className="up-synctext">
            <p className="up-synctitle">{sync.title}</p>
            <p className="up-syncwhy">{sync.why}</p>
            {sync.total > 0 && (
              <div className="up-bar">
                <div
                  className="up-barfill"
                  style={{
                    width: `${Math.round((sync.done / sync.total) * 100)}%`,
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {!busy && myFilesRead === undefined ? null : !busy ? (
        <div className="up-stage">
          <div className="up-drop">
            <div className="up-dropicon">
              <UploadArrowIcon size={30} />
            </div>
            <p className="up-droptitle">{t(into ? "upload.myFilesDropHint" : "upload.dropHint")}</p>
            <p className="up-dropsub">
              {into
                ? t("upload.myFilesDropSub", {
                    place: myFilesPlace(t("myFilesView.title"), into.path),
                  })
                : t("upload.dropSub")}
            </p>
            <div className="up-actions">{pickers}</div>
            {deviceCopy && (
              <p className="up-dropsub">
                {t("upload.deviceCopying", {
                  copied: deviceCopy.copied,
                  total: deviceCopy.total,
                })}
              </p>
            )}
          </div>

          {message && <p className="up-error">{message}</p>}

          {/* An export from another service: its dates, places and albums come with it. */}
          {!into && (
            <div className="up-import">
              <p className="up-importtitle">{t("upload.importTitle")}</p>
              <p className="up-importsub">{t("upload.importSub")}</p>
              <div className="up-actions">
                <button className="up-btn ghost" onClick={() => pickExport(false)}>
                  {t("upload.importZip")}
                </button>
                <button className="up-btn ghost" onClick={() => pickExport(true)}>
                  {t("upload.importFolder")}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="up-body">
          {(photosBusy || !!myFiles) && (
            <div className="up-summary">
              <div className="up-sumtop">
                {!importUncounted && <span className="up-percent">{Math.floor(progress * 100)}%</span>}
                <span className="up-sumtext">
                  <span className="up-sumtitle">
                    {totals.total === 0
                      ? importLine
                      : status.albumStep && sourceShown !== "myfiles"
                        ? t("upload.albumStep", {
                            album: status.albumStep.album,
                            added: status.albumStep.added,
                            total: status.albumStep.total,
                          })
                        : tn(anyRunning ? "upload.progressRunning" : "upload.progressFinished", totals.total, {
                            settled,
                            total: totals.total,
                          })}
                  </span>
                  {status.albumStep && sourceShown !== "myfiles" && (
                    <span className="up-sumsub">
                      {tn(settled < totals.total ? "upload.progressRunning" : "upload.progressFinished", totals.total, {
                        settled,
                        total: totals.total,
                      })}
                    </span>
                  )}
                  {anyRunning && speed !== null && speed > 0 && <span className="up-sumsub">{`${formatBytes(speed)}/s`}</span>}
                  {sourceShown !== "myfiles" &&
                    status.albumNotes?.map((n, i) => (
                      <span key={i} className="up-sumsub">
                        {n.kind === "split"
                          ? t("upload.albumSplit", {
                              album: n.album,
                              part: n.part,
                              moved: n.moved,
                            })
                          : tn("upload.albumFailed", n.count, { album: n.album })}
                      </span>
                    ))}
                  {importing && sourceShown !== "myfiles" && totals.total > 0 && <span className="up-sumsub">{importLine}</span>}
                  {moved && !running && (
                    <span className="up-sumsub">
                      {t("upload.myFilesMoved", {
                        moved: moved.moved,
                        kept: moved.kept,
                      })}
                    </span>
                  )}
                  {sourceShown !== "myfiles" && !!status.saved && status.saved > 0 && (
                    <span className="up-sumsub">
                      {t("upload.compressSaved", {
                        size: formatBytes(status.saved),
                      })}
                    </span>
                  )}
                </span>
                <span className="up-spacer" />
                {myFilesFailed && !anyRunning && (
                  <button className="up-btn ghost small" onClick={retryMyFiles}>
                    {t("upload.retryFailed")}
                  </button>
                )}
                <button className="up-btn ghost small" onClick={anyRunning || importing ? cancelShown : clearShown}>
                  {t(anyRunning || importing ? "common.cancel" : "upload.clear")}
                </button>
              </div>
              <div className="up-bar">
                {importUncounted ? (
                  <div className="up-barfill up-barfill-moving" />
                ) : (
                  <div className="up-barfill" style={{ width: `${progress * 100}%` }} />
                )}
              </div>
              {photosBusy && (myFiles || into) && (
                <div className="up-sources" role="group">
                  {UPLOAD_FILTERS.map((f) => (
                    <button
                      key={f}
                      className={`g-chip ${sourceShown === f ? "sel" : ""}`}
                      aria-pressed={sourceShown === f}
                      onClick={() => setSource(f)}
                    >
                      {t(f === "all" ? "filter.mediaAll" : f === "photos" ? "nav.photos" : "myFilesView.title")}
                    </button>
                  ))}
                </div>
              )}
              {totals.total > 0 && (
                <div className="up-chips">
                  {chips
                    .filter(([key]) => counts[key] > 0)
                    .map(([key, label]) => (
                      <button
                        key={key}
                        className={`up-chip ${key} ${showing === key ? "on" : ""}`}
                        aria-pressed={showing === key}
                        onClick={() => setShow(showing === key ? "all" : key)}
                      >
                        <span className="up-chipdot" />
                        {label}
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}

          {/* Above the list and never inside its height: a long message scrolls in its
              own box, so it can never squeeze the files out of view. */}
          {message && <p className="up-error">{message}</p>}

          <div className="up-queue">
            <div className="up-queuehead">
              <h3 className="up-queuetitle">{t("upload.queue")}</h3>
              <span className="up-spacer" />
              {showing !== "all" ? (
                <button className="up-link" onClick={() => setShow("all")}>
                  {t("upload.showAll")}
                </button>
              ) : (
                allRows > shownRows && (
                  <span className="up-rows">
                    {tn("upload.showingRows", shownRows, {
                      shown: shownRows,
                      total: allRows,
                    })}
                  </span>
                )
              )}
            </div>
            {rows.length === 0 ? (
              <p className="up-empty">{t("upload.queueEmpty")}</p>
            ) : (
              <ul className="up-list">
                {rows.map(({ it }) => {
                  const p = itemProgress(it);
                  return (
                    <li className={`up-item ${it.status}`} key={it.key}>
                      <StateMark item={it} />
                      <span className="up-itemmain">
                        <span className="up-name" title={it.name}>
                          {it.name}
                        </span>
                        {it.status === "failed" && it.error ? <span className="up-reason">{it.error}</span> : destinationOf(it)}
                      </span>
                      <span className="up-state">
                        {it.status === "uploading"
                          ? it.compressing !== undefined
                            ? t("upload.statusCompressing", {
                                n: Math.floor(it.compressing * 100),
                              })
                            : p !== null
                              ? `${Math.floor(p * 100)}%`
                              : t("upload.statusUploading")
                          : it.status === "skipped"
                            ? t("upload.statusSkipped")
                            : it.status === "failed"
                              ? t("upload.statusFailed")
                              : it.status === "pending"
                                ? t("upload.statusQueued")
                                : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {importMenu && (
        <ContextMenu
          x={importMenu.x}
          y={importMenu.y}
          onClose={() => setImportMenu(null)}
          actions={[
            {
              key: "zip",
              label: t("upload.importZip"),
              onSelect: () => void pickExport(false),
            },
            {
              key: "folder",
              label: t("upload.importFolder"),
              onSelect: () => void pickExport(true),
            },
          ]}
        />
      )}
    </section>
  );
}
