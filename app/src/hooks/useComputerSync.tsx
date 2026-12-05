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

import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Confirm } from "../components/Confirm";
import { ConflictsDialog, SyncBanners, type Keep } from "../components/SyncAttention";
import { SyncFolderDialog } from "../components/SyncFolderDialog";
import { CheckIcon, CloudIcon, InfoIcon, PauseIcon, RefreshIcon, ScheduleIcon } from "../components/icons";
import { showAppToast } from "../lib/appToast";
import {
  addFolderErrorKey,
  anyMoving,
  computersApi,
  folderSyncLine,
  isPortalPath,
  shownFolderPath,
  type ComputerSyncOverview,
  type SyncConflict,
  type SyncedFolder,
} from "../lib/computers";
import { useT } from "../lib/i18n";
import { isWindows } from "../lib/platform";

const POLL_MS = 1000;
/** How often the folders are read while nothing moves: a run the watcher or Drive started shows within this. */
const IDLE_POLL_MS = 5000;
const ATTENTION = "computer-sync-attention";

type Dialog = { mode: "add"; path: string; hostPath?: string } | { mode: "edit"; folder: SyncedFolder } | null;

/** Whether a folder is held, so its action brings it back rather than holding it. */
export const resumable = (folder: SyncedFolder) => folder.state === "paused" || folder.state === "error";

/**
 * This computer's sync with Proton Drive as a page shows it: the computers and synced folders,
 * read again while a folder syncs, and the dialogs that add a folder, change what it leaves out
 * or stop syncing it.
 */
export function useComputerSync({
  enabled,
  reloadKey,
  onAdded,
}: {
  enabled: boolean;
  reloadKey: number;
  /** A folder was added and its first run started. */
  onAdded?: (folder: SyncedFolder) => void;
}) {
  const t = useT();
  const [overview, setOverview] = useState<ComputerSyncOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [stopping, setStopping] = useState<SyncedFolder | null>(null);

  useEffect(() => {
    if (!enabled) return;
    setFailed(false);
    const stop = new AbortController();
    computersApi.overview(stop.signal).then(
      (next) => !stop.signal.aborted && setOverview(next),
      () => {
        if (stop.signal.aborted) return;
        setOverview(null);
        setFailed(true);
      },
    );
    return () => stop.abort();
  }, [enabled, reloadKey, round]);

  const readStatus = useCallback(
    () =>
      void computersApi.status().then(
        (folders) => setOverview((now) => (now ? { ...now, folders } : now)),
        () => {},
      ),
    [],
  );
  const moving = enabled && !!overview && anyMoving(overview.folders);
  const watching = enabled && !!overview;
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(readStatus, moving ? POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [watching, moving, readStatus]);
  useEffect(() => {
    if (!watching) return;
    let off: (() => void) | undefined;
    let gone = false;
    listen(ATTENTION, readStatus).then(
      (stop) => (gone ? stop() : (off = stop)),
      () => {},
    );
    return () => {
      gone = true;
      off?.();
    };
  }, [watching, readStatus]);

  const setFolder = useCallback(
    (folder: SyncedFolder | null, id: string) =>
      setOverview((now) =>
        now ? { ...now, folders: folder ? now.folders.map((f) => (f.id === id ? folder : f)) : now.folders.filter((f) => f.id !== id) } : now,
      ),
    [],
  );

  // A folder added before its real path was asked for gets it now, so it is shown and watched there.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const f of overview?.folders ?? []) {
      if (f.hostPath || !isPortalPath(f.localPath) || asked.current.has(f.id)) continue;
      asked.current.add(f.id);
      void computersApi.hostPathOf(f.localPath).then((hostPath) => {
        if (hostPath) void computersApi.setHostPath(f.id, hostPath).then((next) => next && setFolder(next, f.id), () => {});
      });
    }
  }, [overview, setFolder]);

  const retry = useCallback(() => setRound((r) => r + 1), []);

  const addThisPc = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      await computersApi.addThisPc();
      setRound((r) => r + 1);
    } catch {
      setError(t(isWindows ? "computers.addThisPcFailed" : "computers.addThisPcFailedLinux"));
    } finally {
      setBusy(false);
    }
  }, [t]);

  const pickFolder = useCallback(async () => {
    setError("");
    const picked = await open({ directory: true, multiple: false, title: t("computers.pickFolder") }).catch(() => null);
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    const hostPath = await computersApi.hostPathOf(path);
    setDialog({ mode: "add", path, ...(hostPath ? { hostPath } : {}) });
  }, [t]);

  const pauseOrResume = useCallback(
    (folder: SyncedFolder) => {
      const call = resumable(folder) ? computersApi.resume : computersApi.pause;
      void call(folder.id).then((next) => setFolder(next, folder.id), () => {});
    },
    [setFolder],
  );

  const confirmDialog = async (rules: string | null) => {
    if (!dialog) return;
    if (dialog.mode === "add") {
      const folder = await computersApi.addFolder(dialog.path, rules, dialog.hostPath);
      setOverview((now) => (now ? { ...now, folders: [...now.folders, folder] } : now));
      setDialog(null);
      onAdded?.(folder);
    } else {
      const next = await computersApi.setRules(dialog.folder.id, rules ?? "");
      setFolder(next, dialog.folder.id);
      setDialog(null);
    }
  };

  const [conflictsOpen, setConflictsOpen] = useState(false);

  const resolve = async (folder: SyncedFolder, conflict: SyncConflict, keep: Keep) => {
    const next = await computersApi.resolve(folder.id, conflict.rel, keep);
    setFolder(next, folder.id);
  };

  const answerHeld = (folder: SyncedFolder, apply: boolean) =>
    void computersApi.held(folder.id, apply).then(
      (next) => setFolder(next, folder.id),
      () => setError(t("computers.conflictFailed")),
    );

  /** Keeps another computer's folder in sync with an empty folder picked here; answers the words for why not, or null. */
  const keepForeign = useCallback(
    async (deviceUid: string, driveFolderUid: string, name: string): Promise<string | null> => {
      const picked = await open({ directory: true, multiple: false, title: t("computers.pickEmptyFolder", { name }) }).catch(() => null);
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (!path) return null;
      try {
        const hostPath = (await computersApi.hostPathOf(path)) ?? undefined;
        const folder = await computersApi.addForeign(deviceUid, driveFolderUid, path, hostPath);
        setOverview((now) => (now ? { ...now, folders: [...now.folders, folder] } : now));
        return null;
      } catch (e) {
        return t(addFolderErrorKey(e));
      }
    },
    [t],
  );

  /** Syncs a folder of this computer on Drive, one no longer synced, with a folder picked here; a problem comes back in words. */
  const keepOwn = useCallback(
    async (driveFolderUid: string, name: string): Promise<string | null> => {
      const picked = await open({ directory: true, multiple: false, title: t(isWindows ? "computers.pickOwnFolder" : "computers.pickOwnFolderLinux", { name }) }).catch(() => null);
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (!path) return null;
      try {
        const hostPath = (await computersApi.hostPathOf(path)) ?? undefined;
        const folder = await computersApi.addOwn(driveFolderUid, path, hostPath);
        setOverview((now) => (now ? { ...now, folders: [...now.folders, folder] } : now));
        return null;
      } catch (e) {
        return t(addFolderErrorKey(e));
      }
    },
    [t],
  );

  const confirmStop = () => {
    const folder = stopping;
    setStopping(null);
    if (folder) void computersApi.remove(folder.id).then(() => setFolder(null, folder.id), () => {});
  };

  const byDriveUid = useMemo(() => new Map((overview?.folders ?? []).map((f) => [f.driveFolderUid, f])), [overview]);

  const dialogs: ReactNode = (
    <>
      {dialog && (
        <SyncFolderDialog
          key={dialog.mode === "add" ? dialog.path : dialog.folder.id}
          mode={dialog.mode}
          path={dialog.mode === "add" ? dialog.path : dialog.folder.localPath}
          shownPath={dialog.mode === "add" ? shownFolderPath(dialog.path, dialog.hostPath) : shownFolderPath(dialog.folder.localPath, dialog.folder.hostPath)}
          onConfirm={confirmDialog}
          onCancel={() => setDialog(null)}
        />
      )}
      {conflictsOpen && overview && (
        <ConflictsDialog folders={overview.folders} onKeep={resolve} onClose={() => setConflictsOpen(false)} />
      )}
      {stopping && (
        <Confirm
          title={t("computers.stopTitle", { name: stopping.name })}
          message={t(isWindows ? "computers.removeMessage" : "computers.removeMessageLinux")}
          confirmLabel={t("computers.stopSyncing")}
          onConfirm={confirmStop}
          onCancel={() => setStopping(null)}
        />
      )}
    </>
  );

  return {
    overview,
    failed,
    busy,
    error,
    retry,
    addThisPc,
    pickFolder,
    pauseOrResume,
    leaveOut: (folder: SyncedFolder) => setDialog({ mode: "edit", folder }),
    stop: (folder: SyncedFolder) => setStopping(folder),
    syncedAt: (driveUid: string) => byDriveUid.get(driveUid),
    keepForeign,
    keepOwn,
    banners: overview ? <SyncBanners folders={overview.folders} onConflicts={() => setConflictsOpen(true)} onHeld={answerHeld} /> : null,
    dialogs,
  };
}

/** Says in a toast, wherever the window is, when a synced folder has new conflicts or holds deletes back. */
export function useComputerSyncNotice(): void {
  const t = useT();
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    listen<{ name?: string; conflicts?: number; held?: { side: "here" | "drive"; count: number } | null }>(ATTENTION, (e) => {
      const { name = "", held } = e.payload ?? {};
      if (held) {
        const side = t(held.side === "drive" ? "computers.sideDrive" : isWindows ? "computers.sideHere" : "computers.sideHereLinux");
        showAppToast(t("computers.noticeHeld", { name, count: held.count, side }));
      } else showAppToast(t("computers.noticeConflicts", { name }));
    }).then(
      (stop) => (gone ? stop() : (off = stop)),
      () => {},
    );
    return () => {
      gone = true;
      off?.();
    };
  }, [t]);
}

const MARK_ICONS: Record<SyncedFolder["state"], ReactNode> = {
  waiting: <ScheduleIcon size={12} />,
  syncing: <RefreshIcon size={12} />,
  synced: <CheckIcon size={12} />,
  paused: <PauseIcon size={12} />,
  error: <InfoIcon size={12} />,
  offline: <CloudIcon size={12} />,
  held: <InfoIcon size={12} />,
};

/** A synced folder's state as a small mark, in a tile's corner or after a row's name. */
export function SyncMark({ folder, inline = false }: { folder: SyncedFolder; inline?: boolean }) {
  const t = useT();
  return (
    <span className={`cmp-mark ${folder.state}${inline ? " inline" : ""}`} role="img" aria-label={folderSyncLine(folder, t, isWindows)}>
      {MARK_ICONS[folder.state]}
    </span>
  );
}
