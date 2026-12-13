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

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { pauseMedia } from "../lib/singlePlayback";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useT, useTn } from "../lib/i18n";
import { formatBytes, locale } from "../lib/format";
import { contextTarget, fromKeyboard, keyboardTarget, menuPoint } from "../lib/contextTarget";
import { myFilesApi } from "../lib/myFilesApi";
import {
  FILE_FILTERS,
  FILE_SORT_KEYS,
  errorKey,
  holdsMedia,
  crumbsOf,
  inOffline,
  intoOneAlbum,
  isOfflineView,
  OFFLINE_FOLDER,
  isVideoEntry,
  nameEnds,
  pathFromSearch,
  pathTo,
  type Crumb,
  shownEntries,
  viewerIndex,
  type ChosenMyFile,
  type FileFilter,
  type FileSort,
  type MyFilesEntry,
  type MyFilesListing,
  type MyFilesOfflineStatus,
  type MyFilesTransferStatus,
  type PendingEdit,
  downloadSource,
  currentEntry,
  showsLocalMark, type MyFilesUploadInto,
  isTheirs,
  itemRights,
  placeOf,
  placeRights,
  selectionRights,
  sharedPlace,
  sharedUid,
  type MyFilesPlace,
  type SharedSide,
} from "../lib/myFiles";
import type { AlbumLayout } from "../lib/albumView";
import { useMyFilesThumbs } from "../hooks/useMyFilesThumbs";
import { resumable, SyncMark, useComputerSync } from "../hooks/useComputerSync";
import { folderSyncLine, shownFolderPath, type SyncedFolder } from "../lib/computers";
import { isWindows } from "../lib/platform";
import { Marquee, SelectionHead, useSelection, type BarAction } from "../hooks/useSelection";
import { menuOf } from "../lib/menuGroups";
import { dragSelection, dropPlan, pastDragStart, pressStart, type DropSpot } from "../lib/myFilesDrag";
import { locationPath } from "../lib/myFilesLocation";
import { ContextMenu, type MenuAction } from "../components/ContextMenu";
import { Confirm } from "../components/Confirm";
import { SelectDot } from "../components/SelectDot";
import { TooltipLayer } from "../components/Tooltip";
import { VersionDialog } from "../components/VersionHistory";
import type { FileVersion } from "../lib/myFilesApi";
import { AlbumPicker, NameDialog } from "../components/AlbumDialogs";
import { Lightbox } from "../components/Lightbox";
import { MyFilesToPhotos } from "../components/MyFilesToPhotos";
import { LightboxDocument } from "../components/LightboxDocument";
import { MoveCopyDialog } from "../components/MoveCopyDialog";
import { PreviewBoundary } from "../components/PreviewBoundary";
import { ShareDialog } from "../components/ShareDialog";
import {
  PICKER_ROOT,
  loadPanePrefs,
  opensBeside,
  paneWithSplit,
  newDocumentUrl,
  refreshOnFocus,
  paneAfterClick,
  clickAction,
  namePlaceholderKey,
  renameTargets,
  savePanePrefs,
  stepItem,
  type PaneContent,
  type PanePrefs,
} from "../lib/myFilesPanes";
import { MyFilesSplitPane } from "../components/MyFilesSplitPane";
import { MyFilesItemDetails, MyFilesPanePreview } from "../components/MyFilesSidePane";
import { EntryIcon, PaneActionBar, type PaneAction } from "../components/MyFilesDetailsPane";
import { fileIconOf, fileTypeLabel, hasContent, hasPicture, opensInBrowser, previewKindOf } from "../lib/filePreview";
import {
  AppsIcon,
  CallMadeIcon,
  CallReceivedIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudUploadIcon,
  ContentCopyIcon,
  DownloadIcon,
  FileTypeIcon,
  FileIcon,
  FilterIcon,
  FolderIcon,
  FolderMoveIcon,
  InfoIcon,
  LibraryAddIcon,
  ListIcon,
  OfflinePinIcon,
  OpenInNewIcon,
  PencilIcon,
  RestoreIcon,
  ShareIcon,
  SplitViewIcon,
  BlockIcon,
  PauseIcon,
  PlayArrowIcon,
  TuneIcon,
  NewFolderIcon,
  SortIcon,
  SwapHorizIcon,
  TrashIcon,
  RefreshIcon,
} from "../components/icons";
import type { Invitation } from "./Shared";
import "../styles/MyFilesPicker.css";
import "../styles/MyFiles.css";
import "../styles/Computers.css";
import { closestTo } from "../lib/eventTarget";

/** A My files item to show: the folder it is in, and the item to select there. */
/** `device` is set, to the computer's name, when the folder is a computer's root folder from the Computers page. */
export type MyFilesFocus = { folderUid: string; uid: string; folderPath?: string; device?: string };

/** What a transfer is: an upload into the folder shown, or a download to this computer. */
type Transfer = { kind: "upload" | "download" | "offline" | "move" | "copy"; status: MyFilesTransferStatus };

const TRANSFER_WORDS: Record<Transfer["kind"], string> = {
  upload: "myFilesView.uploading",
  download: "myFilesView.downloading",
  offline: "myFilesView.offlineSaving",
  move: "myFilesView.moving",
  copy: "myFilesView.copying",
};

const asTransfer = (s: MyFilesOfflineStatus): MyFilesTransferStatus => ({
  running: s.running,
  total: s.total,
  done: s.done - s.failed,
  failed: s.failed,
  bytesTotal: s.bytesTotal,
  bytesDone: s.bytesDone,
  cancelled: false,
});

const POLL_MS = 500;
const FINAL_COUNT_MS = 1500;
const PENDING_POLL_MS = 5000;
const SKELETON_ITEMS = Array.from({ length: 12 }, (_, i) => i);
/** How many times a folder's look for photos is asked again before it is taken as holding some. */
const CHECK_TRIES = 20;
/** The dialogs that own the keys while they are up. */
const DIALOG_SELECTOR = ".cf-backdrop, .up-page, .st-backdrop, .lbx, .ap-veil";

const SORT_LABELS: Record<FileSort["by"], string> = {
  name: "myFilesView.sortName",
  modified: "myFilesView.sortModified",
  size: "myFilesView.sortSize",
  type: "myFilesView.sortType",
};
const PANE_KIND_LABELS = {
  documents: "myFilesPanes.paneDocuments",
  photos: "myFilesPanes.panePhotos",
  videos: "myFilesPanes.paneVideos",
} as const;
const SHARED_LABELS: Record<SharedSide, string> = { by: "shared.byMe", with: "shared.withMe" };
const FILTER_LABELS: Record<FileFilter, string> = {
  all: "myFilesView.filterAll",
  photos: "myFilesView.filterPhotos",
  videos: "myFilesView.filterVideos",
  other: "myFilesView.filterOther",
};

const dateOf = (ms?: number) =>
  ms ? new Date(ms).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" }) : "\u2014";

/**
 * Proton Drive's My files as a file browser: the folders and files of one folder, its way back
 * up, and what can be done with them there (open, rename, download, trash, upload into it, and
 * copy or move the photos and videos into Photos). Its selection and its uids are its own and
 * never reach the Photos library's state.
 */
export function MyFiles({
  active,
  layout,
  onLayout,
  reloadKey,
  focus,
  divertDrops,
  claimUpload,
  onImport,
  onToast,
  onTransfer,
  onPlace,
  onComputers,
  offline = false,
}: {
  /** Nothing is over the page, so the keys and a drop on the window are its own. */
  active: boolean;
  layout: AlbumLayout;
  onLayout: (layout: AlbumLayout) => void;
  /** Changes when the library was read again, after which the folder is read from Drive. */
  reloadKey: number;
  focus: MyFilesFocus | null;
  divertDrops: (to: ((paths: string[]) => void) | null) => void;
  /** Takes the top strip's Upload for this page while it is up, so it uploads into the folder shown. */
  /** Offers the open folder to the Upload page the top strip opens; null where nothing can be uploaded. */
  claimUpload: (to: MyFilesUploadInto | null) => void;
  onImport: (files: ChosenMyFile[], move: boolean) => void;
  onToast: (message: string) => void;
  /** An upload, download or offline run under way, shown where the app shows its transfers; null once none is. */
  onTransfer?: (line: ReactNode | null) => void;
  /** Told where the folder shown stands: My files, Offline files or the Shared place. */
  onPlace?: (place: MyFilesPlace) => void;
  /** Goes back to the Computers page, from a computer's synced folders. */
  onComputers?: () => void;
  /** Open with Proton out of reach: what needs it is turned off. */
  offline?: boolean;
}) {
  const t = useT();
  const tn = useTn();
  const [folderUid, setFolderUid] = useState<string | undefined>(focus?.folderUid || undefined);
  /** The page was sent to a computer's folders, which says so before their first listing does. */
  const [deviceHint, setDeviceHint] = useState(focus?.device !== undefined);
  const [listing, setListing] = useState<MyFilesListing | null>(null);
  /** The folder left, still shown while the one opened is read, so the page never goes blank. */
  const [previous, setPrevious] = useState<MyFilesListing | null>(null);
  const view = listing ?? previous;
  const [failed, setFailed] = useState(false);
  const [readKey, setReadKey] = useState(0);
  const fresh = useRef(false);
  const [filter, setFilter] = useState<FileFilter>("all");
  const [sort, setSort] = useState<FileSort>({ by: "name", asc: true });
  const [sortAt, setSortAt] = useState<{ x: number; y: number } | null>(null);
  const [filterAt, setFilterAt] = useState<{ x: number; y: number } | null>(null);
  /** The item a search led to, marked until the next click; not a selection, so a click on it still opens. */
  const [marked, setMarked] = useState<string | null>(null);
  const [folderHolds, setFolderHolds] = useState<Record<string, boolean | undefined>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; uid: string } | null>(null);
  const [naming, setNaming] = useState<{ kind: "new" } | { kind: "rename"; entry: MyFilesEntry } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState<MyFilesEntry[] | null>(null);
  const [toPhotos, setToPhotos] = useState<{ uids: string[]; move: boolean } | null>(null);
  const [toAlbum, setToAlbum] = useState<string[] | null>(null);
  const [preview, setPreview] = useState<{ uid: string; at: number } | null>(null);
  const [doc, setDoc] = useState<{ uid: string; at: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tipRoot = useRef<HTMLDivElement>(null);
  /** The file whose versions are listed in their dialog. */
  const [versionsOf, setVersionsOf] = useState<MyFilesEntry | null>(null);
  /** An older version shown in the viewer in place of the file's current one. */
  const [viewVersion, setViewVersion] = useState<{ uid: string; version: FileVersion } | null>(null);
  const shownFolder = listing?.folderUid ?? folderUid;
  const onDevice = listing ? !!listing.onDevice : deviceHint;
  const rights = placeRights(shownFolder, listing?.role, onDevice);
  const sharedHere = sharedPlace(shownFolder);
  const ownSync = useComputerSync({ enabled: onDevice && (!listing || listing.path.length <= 1), reloadKey: readKey, onAdded: () => refresh() });
  const ownRoot = ownSync.overview?.thisPc?.rootFolderUid;
  /** The folders of this computer synced with Drive, shown at its own computer's top. */
  const atOwnRoot = onDevice && !!ownRoot && listing?.folderUid === ownRoot;
  /** Another computer, at its top: its folders can be kept in sync on this one. */
  const otherDevice =
    onDevice && !atOwnRoot && listing && listing.path.length <= 1 ? ownSync.overview?.devices.find((d) => d.rootFolderUid === listing.folderUid) : undefined;
  const syncOf = (entry: MyFilesEntry) => ((atOwnRoot || otherDevice) && entry.kind === "folder" ? ownSync.syncedAt(entry.uid) : undefined);
  const foreignFolders = atOwnRoot ? (ownSync.overview?.folders ?? []).filter((f) => f.foreign) : [];
  const [foreignMenu, setForeignMenu] = useState<{ x: number; y: number; folder: SyncedFolder } | null>(null);
  /** The Drive folder shown, without the Shared place's prefix. */
  const driveFolder = sharedHere?.uid ?? listing?.folderUid;
  /** The item shared with the account that the folder shown lies in, which a move inside it is kept to. */
  const shareTop =
    sharedHere?.side === "with" && listing && listing.path.length > 1
      ? { uid: sharedPlace(listing.path[1].uid)?.uid ?? "", name: listing.path[1].name }
      : null;
  const sel = useSelection(
    scrollRef,
    active && preview === null && doc === null,
    offline || (rights.readOnly && !onDevice) ? undefined : () => selectionRights(selection).trash && setConfirmTrash(selection),
    (uid, at) => setMenu({ ...at, uid }),
  );
  const { selected, setSelected } = sel;
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const busyMoving = transfer?.kind === "move" || transfer?.kind === "copy";
  const pendingFocus = useRef<string | null>(focus?.uid ?? null);
  const { thumbs, missing, observe, want, renew } = useMyFilesThumbs();
  /** What the side pane shows, apart from the selection: a plain click shows an item there without selecting it. */
  const [pane, setPane] = useState<PaneContent>(null);
  const [sharing, setSharing] = useState<MyFilesEntry | null>(null);
  /** A right-click on the folder itself, off any item. */
  const [emptyMenu, setEmptyMenu] = useState<{ x: number; y: number } | null>(null);
  const [prefs, setPrefsNow] = useState<PanePrefs>(loadPanePrefs);
  const [splitAt, setSplitAt] = useState<{ x: number; y: number } | null>(null);
  const setPrefs = useCallback((change: (now: PanePrefs) => PanePrefs) => {
    setPrefsNow((now) => {
      const next = change(now);
      savePanePrefs(next);
      return next;
    });
  }, []);
  useEffect(() => setPane((now) => paneWithSplit(now, prefs.split)), [prefs.split]);

  const refresh = useCallback(() => {
    fresh.current = true;
    setReadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (!focus) return;
    pendingFocus.current = focus.uid;
    setDeviceHint(focus.device !== undefined);
    if (focus.device !== undefined) setPathHint([{ uid: focus.folderUid, name: focus.device }]);
    else if (focus.folderPath !== undefined) setPathHint((now) => pathFromSearch(now, focus.folderUid, focus.folderPath ?? ""));
    else if (sharedPlace(focus.folderUid)) setPathHint([{ uid: focus.folderUid, name: "" }]);
    setFolderUid(focus.folderUid || undefined);
    setFilter("all");
    refresh();
  }, [focus, refresh]);

  // Something made in the browser, as a new Proton document, shows once the window is back.
  const lastFocusRead = useRef(0);
  const quiet = active && !offline && preview === null && doc === null;
  useEffect(() => {
    if (!quiet) return;
    const onFocus = () => {
      const now = Date.now();
      if (!refreshOnFocus(lastFocusRead.current, now)) return;
      lastFocusRead.current = now;
      refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [quiet, refresh]);

  const firstReload = useRef(reloadKey);
  useEffect(() => {
    if (reloadKey !== firstReload.current) refresh();
  }, [reloadKey, refresh]);

  useEffect(() => {
    const stop = new AbortController();
    const asFresh = fresh.current;
    fresh.current = false;
    setFailed(false);
    let read = false;
    // The folder as last read shows at once, then Drive's answer takes its place.
    myFilesApi
      .kept(folderUid, stop.signal)
      .then((l) => {
        if (read || stop.signal.aborted) return;
        if (l) setListing((now) => (now && now.folderUid === l.folderUid ? now : l));
        else setPrevious(null);
      })
      .catch(() => {});
    myFilesApi
      .browse(folderUid, asFresh, stop.signal)
      .then((l) => {
        read = true;
        setListing(l);
        const sought = pendingFocus.current;
        pendingFocus.current = null;
        const here = new Set(l.items.map((i) => i.uid));
        setSelected((before) => new Set([...before].filter((uid) => here.has(uid))));
        if (sought && here.has(sought)) {
          setMarked(sought);
        }
      })
      .catch((e) => {
        if (stop.signal.aborted) return;
        // A folder gone while it was open: back to the top, or to the list of the Shared place it was opened from.
        const shared = sharedPlace(folderUid);
        if (shared?.uid && String(e).includes("NOT_FOUND")) setFolderUid(sharedUid(shared.side));
        else if (folderUid && !shared && String(e).includes("NOT_FOUND")) setFolderUid(undefined);
        else setFailed(true);
        setPrevious(null);
      });
    return () => stop.abort();
  }, [folderUid, readKey]);

  // The path above the folder shows in full the moment it is opened; its listing's own path replaces it once read.
  const [pathHint, setPathHint] = useState<Crumb[]>([]);
  const openFolder = (uid: string | undefined, name?: string) => {
    sel.clear();
    setMarked(null);
    setPane(null);
    // The tile that opened it keeps the keyboard otherwise, and the next folder's tile in its place shows the ring.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && tipRoot.current?.contains(focused)) focused.blur();
    setPathHint(pathTo(listing?.path ?? pathHint, uid, name));
    if (listing) setPrevious(listing);
    setListing((l) => (l && l.folderUid === uid ? l : null));
    setFolderUid(uid);
  };

  useEffect(() => {
    if (listing) setPrevious(null);
  }, [listing]);

  const shown = useMemo(() => (view ? shownEntries(view.items, filter, sort) : []), [view, filter, sort]);
  const order = useMemo(() => shown.map((e) => e.uid), [shown]);
  sel.order.current = active ? order : [];
  const media = useMemo(() => shown.filter((e) => e.kind === "file" && e.isMedia), [shown]);
  const docs = useMemo(() => shown.filter((e) => e.kind === "file" && !e.isMedia && !opensInBrowser(previewKindOf(e))), [shown]);
  const selection = useMemo(() => shown.filter((e) => selected.has(e.uid)), [shown, selected]);
  const paneEntry = pane ? (view?.items.find((i) => i.uid === pane.uid) ?? null) : null;
  useEffect(() => {
    if (pane && listing && !listing.items.some((i) => i.uid === pane.uid)) setPane(null);
  }, [pane, listing]);

  // Scrolls an item picked from the search into view once it is drawn.
  useEffect(() => {
    if (!marked) return;
    const item = document.querySelector<HTMLElement>(`[data-entry="${CSS.escape(marked)}"]`);
    item?.scrollIntoView({ block: "nearest" });
    item?.focus({ preventScroll: true });
  }, [listing, marked]);

  // The folders in the selection, or the one a menu is open on outside it, are looked into for photos until each is known.
  const lookedInto = useMemo(
    () => (menu && !selected.has(menu.uid) ? shown.filter((e) => e.uid === menu.uid) : selection),
    [menu, selected, shown, selection],
  );
  useEffect(() => {
    const open = lookedInto.filter((e) => e.kind === "folder" && folderHolds[e.uid] === undefined).map((e) => e.uid);
    if (open.length === 0) return;
    const stop = new AbortController();
    void (async () => {
      let left = open;
      for (let tries = 0; left.length > 0 && tries < CHECK_TRIES && !stop.signal.aborted; tries++) {
        const got = await myFilesApi.check(left, stop.signal).catch(() => ({}) as Record<string, boolean>);
        if (stop.signal.aborted) return;
        if (Object.keys(got).length > 0) setFolderHolds((before) => ({ ...before, ...got }));
        left = left.filter((uid) => !(uid in got));
      }
      if (left.length > 0 && !stop.signal.aborted) {
        setFolderHolds((before) => ({ ...before, ...Object.fromEntries(left.map((uid) => [uid, true])) }));
      }
    })();
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookedInto]);

  const withMedia = holdsMedia(selection, folderHolds) === true;

  const onlyFiles = selection.length > 0 && selection.every((e) => e.kind === "file");

  const toggle = (uid: string, shift: boolean) => {
    setMarked(null);
    sel.toggle(uid, { shiftKey: shift });
  };
  const click = (entry: MyFilesEntry, e: ReactMouseEvent) => {
    e.stopPropagation();
    if (sel.wasDragging()) return;
    const does = clickAction({
      split: prefs.split,
      paneOpen: pane !== null,
      selecting: selected.size > 0,
      ctrl: e.ctrlKey || e.metaKey,
      shift: e.shiftKey,
      detail: e.detail,
    });
    if (does.select === "toggle") toggle(entry.uid, e.shiftKey);
    else if (does.select === "only") selectOnly(entry.uid);
    if (does.pane) showInPane(entry);
  };
  const selectOnly = (uid: string) => {
    setMarked(null);
    sel.clear();
    sel.toggle(uid);
  };
  const inPane = (entry: MyFilesEntry) => opensBeside(entry, prefs);
  const showInPane = (entry: MyFilesEntry) => {
    setMarked(null);
    setPane((now) => paneAfterClick(now, entry.uid, inPane(entry)));
  };
  const open = (entry: MyFilesEntry) => {
    setMarked(null);
    if (inPane(entry)) setPane({ uid: entry.uid, mode: "preview" });
    else openFull(entry);
  };
  /** The uid a folder of the list opens under: inside Offline files or the Shared place, it stays there. */
  const folderOpened = (uid: string) =>
    isOfflineView(listing?.folderUid) ? inOffline(uid) : sharedHere ? sharedUid(sharedHere.side, uid) : uid;
  /** Opens the item in its own place: a folder in the list, a file in the full viewer or the browser. */
  const openFull = (entry: MyFilesEntry) => {
    setMarked(null);
    pauseMedia();
    if (entry.kind === "folder") openFolder(folderOpened(entry.uid), entry.name);
    else if (entry.isMedia) setPreview({ uid: entry.uid, at: Math.max(0, media.findIndex((m) => m.uid === entry.uid)) });
    else if (opensInBrowser(previewKindOf(entry))) void openInBrowser(entry);
    else setDoc({ uid: entry.uid, at: Math.max(0, docs.findIndex((d) => d.uid === entry.uid)) });
  };
  const openInBrowser = async (entry: MyFilesEntry) => {
    try {
      const url = await myFilesApi.webUrl(entry.uid);
      await invoke("open_web_link", { url });
    } catch (e) {
      onToast(t(errorKey(e)));
    }
  };
  const itemKey = (entry: MyFilesEntry, e: ReactKeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      open(entry);
    } else if (e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      toggle(entry.uid, e.shiftKey);
    }
  };
  const contextMenu = (entry: MyFilesEntry, e: ReactMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ ...menuPoint(e, (e.currentTarget as HTMLElement).getBoundingClientRect()), uid: entry.uid });
  };

  // ---- Transfers ----
  const poll = useCallback(
    (kind: Transfer["kind"]) => {
      const read =
        kind === "upload"
          ? myFilesApi.uploadStatus
          : kind === "download"
            ? myFilesApi.downloadStatus
            : kind === "move" || kind === "copy"
              ? myFilesApi.moveStatus
              : () => myFilesApi.offlineStatus().then(asTransfer);
      let seen: MyFilesTransferStatus | null = null;
      const id = window.setInterval(() => {
        void read()
          .then((status) => {
            if (status.running) {
              setTransfer({ kind, status });
              seen = status;
              return;
            }
            window.clearInterval(id);
            if (kind !== "download") refresh();
            const last = kind === "offline" && status.total === 0 && seen ? seen : status;
            const final: Transfer = { kind, status: { ...last, running: false } };
            const words =
              kind === "upload"
                ? tn("myFilesView.uploaded", last.done)
                : kind === "download"
                  ? tn("myFilesView.downloaded", last.done)
                  : kind === "move"
                    ? tn("myFilesView.moved", last.done)
                    : kind === "copy"
                      ? tn("myFilesView.copied", last.done)
                      : t("myFilesView.offlineDone");
            const intoItself = (status as { results?: { ok: boolean; error?: string }[] }).results?.some((r) => !r.ok && r.error === "INTO_ITSELF");
            const tell = () =>
              onToast(intoItself ? t("myFilesView.errorIntoItself") : last.failed > 0 ? `${words} ${tn("myFilesView.failedCount", last.failed)}` : words);
            if (last.total === 0) {
              setTransfer(null);
              return tell();
            }
            // The final count stays up a moment before the line gives way to the toast.
            setTransfer(final);
            window.setTimeout(() => {
              setTransfer((now) => (now === final ? null : now));
              tell();
            }, FINAL_COUNT_MS);
          })
          .catch(() => {});
      }, POLL_MS);
      return id;
    },
    [refresh, onToast, t, tn],
  );
  const pollIds = useRef<number[]>([]);
  useEffect(() => () => pollIds.current.forEach((id) => window.clearInterval(id)), []);

  // A transfer started before the page was left is followed again on the way back.
  useEffect(() => {
    void myFilesApi.uploadStatus().then((s) => s.running && pollIds.current.push(poll("upload"))).catch(() => {});
    void myFilesApi.downloadStatus().then((s) => s.running && pollIds.current.push(poll("download"))).catch(() => {});
    void myFilesApi.offlineStatus().then((s) => s.running && pollIds.current.push(poll("offline"))).catch(() => {});
    void myFilesApi.moveStatus().then((s) => s.running && s.op && pollIds.current.push(poll(s.op))).catch(() => {});
  }, [poll]);

  // ---- Move and copy inside My files ----
  const [moving, setMoving] = useState<{ mode: "move" | "copy"; entries: MyFilesEntry[] } | null>(null);
  /** Moves or copies the items into a folder, the top of My files when none; the transfer line follows it. */
  const moveInto = useCallback(
    async (mode: "move" | "copy", uids: string[], targetUid: string | undefined) => {
      if (uids.length === 0) return;
      await (mode === "move" ? myFilesApi.move(uids, targetUid) : myFilesApi.copy(uids, targetUid));
      sel.settleAfter(uids);
      setTransfer({ kind: mode, status: { running: true, total: uids.length, done: 0, failed: 0, bytesTotal: 0, bytesDone: 0, cancelled: false } });
      pollIds.current.push(poll(mode));
    },
    [poll],
  );
  const loadPickerFolders = useCallback(
    async (parentUid?: string) => (await myFilesApi.folderTree(parentUid)).folders.map((f) => ({ ...f, hasChildren: f.hasChildren ?? true })),
    [],
  );

  const upload = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      if (offline || isOfflineView(listing?.folderUid ?? folderUid)) {
        onToast(t("offlineMode.unavailable"));
        return;
      }
      const into = listing?.folderUid ?? folderUid;
      if (!placeRights(into, listing?.role, onDevice).addHere) {
        onToast(t(onDevice || sharedPlace(into)?.uid ? "myFilesView.errorReadOnly" : "myFilesShared.noUploadHere"));
        return;
      }
      try {
        await myFilesApi.upload(listing?.folderUid ?? folderUid, paths);
        setTransfer({ kind: "upload", status: { running: true, total: paths.length, done: 0, failed: 0, bytesTotal: 0, bytesDone: 0, cancelled: false } });
        pollIds.current.push(poll("upload"));
      } catch (e) {
        onToast(t(errorKey(e)));
      }
    },
    [listing?.folderUid, listing?.role, onDevice, folderUid, poll, onToast, t, offline],
  );
  const pickUpload = async (folders: boolean) => {
    const picked = await openDialog({ multiple: true, directory: folders }).catch(() => null);
    await upload(Array.isArray(picked) ? picked : picked ? [picked] : []);
  };

  useEffect(() => {
    if (!active) return;
    divertDrops((paths) => void upload(paths));
    return () => divertDrops(null);
  }, [active, divertDrops, upload]);

  const uploadPath = listing && placeRights(listing.folderUid, listing.role, onDevice).addHere ? listing.path.slice(1).map((p) => p.name).join("/") : null;
  useEffect(() => {
    claimUpload(uploadPath === null || offline ? null : { path: uploadPath, upload });
    return () => claimUpload(null);
  }, [claimUpload, uploadPath, upload, offline]);

  // ---- Edits made with no network ----
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const pendingOf = useMemo(() => new Map(pendingEdits.map((p) => [p.uid, p])), [pendingEdits]);
  const pendingUids = useMemo(() => new Set(pendingOf.keys()), [pendingOf]);
  const readPending = useCallback(async () => {
    try {
      const { edits, outcomes } = await myFilesApi.pendingList();
      setPendingEdits(edits);
      for (const o of outcomes) if (o.kind === "conflictCopy") onToast(t("myFilesView.editedOfflineCopy", { name: o.name }));
      if (outcomes.length > 0) refresh();
    } catch {
      /* read again on the next tick */
    }
  }, [onToast, refresh, t]);
  useEffect(() => {
    if (!active) return;
    void readPending();
    const id = window.setInterval(() => void readPending(), PENDING_POLL_MS);
    const back = () => void myFilesApi.pendingRetry().then(readPending, () => {});
    window.addEventListener("online", back);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", back);
    };
  }, [active, offline, readPending]);
  /** The file whose waiting edit the user asked to discard, while the dialog asks first. */
  const [discarding, setDiscarding] = useState<MyFilesEntry | null>(null);
  const discardPending = (entry: MyFilesEntry) => setDiscarding(entry);
  const discardNow = (entry: MyFilesEntry) =>
    void run(async () => {
      setDiscarding(null);
      await myFilesApi.pendingDiscard(entry.uid);
      renew(entry.uid);
      await readPending();
    });
  /** The edit written to a folder the user picks; it is discarded only once that copy is saved. */
  const saveThenDiscard = async (entry: MyFilesEntry) => {
    const dest = await invoke<string | null>("pick_save_folder").catch(() => null);
    if (!dest) return;
    try {
      const [result] = await myFilesApi.offlineExport([entry.uid], dest);
      if (!result || !("path" in result)) throw new Error(result && "error" in result ? result.error : "NOT_FOUND");
      onToast(tn("myFilesView.downloaded", 1));
    } catch (e) {
      onToast(t(errorKey(e)));
      return;
    }
    discardNow(entry);
  };
  const retryPending = (entry: MyFilesEntry) => void myFilesApi.pendingRetry(entry.uid).then(readPending, () => {});
  /** The small mark of a file whose edit waits to upload; null for one with none. */
  const pendingMark = (f: MyFilesEntry, size: number) => {
    const p = pendingOf.get(f.uid);
    if (!p) return null;
    return (
      <span className={`mfv-pending${p.state === "failed" ? " failed" : ""}`} title={t(p.state === "failed" ? "myFilesView.pendingFailed" : "myFilesView.pendingUpload")}>
        <CloudUploadIcon size={size} />
      </span>
    );
  };

  /** Files kept offline written out of this computer's copies: with no network, or for an edit Drive has not got yet. */
  const exportLocal = async (entries: MyFilesEntry[], dest: string) => {
    try {
      const results = await myFilesApi.offlineExport(entries.map((e) => e.uid), dest);
      const done = results.filter((r) => "path" in r).length;
      const failed = results.length - done;
      const words = tn("myFilesView.downloaded", done);
      onToast(failed > 0 ? `${words} ${tn("myFilesView.failedCount", failed)}` : words);
    } catch (e) {
      onToast(t(errorKey(e)));
    }
  };

  const download = async (entries: MyFilesEntry[]) => {
    const from = downloadSource(entries, offline, pendingUids);
    if (!from) return onToast(t("offlineMode.unavailable"));
    const dest = await invoke<string | null>("pick_save_folder").catch(() => null);
    if (!dest) return;
    if (from === "local") return exportLocal(entries, dest);
    try {
      await myFilesApi.download(entries.map((e) => e.uid), dest);
      setTransfer({ kind: "download", status: { running: true, total: entries.length, done: 0, failed: 0, bytesTotal: 0, bytesDone: 0, cancelled: false } });
      pollIds.current.push(poll("download"));
    } catch (e) {
      onToast(t(errorKey(e)));
    }
  };

  // ---- Changes ----
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      onToast(t(errorKey(e)));
    } finally {
      setBusy(false);
    }
  };
  const submitName = (name: string) =>
    void run(async () => {
      if (!naming) return;
      if (naming.kind === "new") await myFilesApi.createFolder(listing?.folderUid ?? folderUid, name);
      else await myFilesApi.rename(naming.entry.uid, name);
      setNaming(null);
      refresh();
    });
  /** Sends items to the Drive trash and takes those that went off the page at once; the uids that went. */
  const sendToTrash = async (entries: MyFilesEntry[]): Promise<Set<string>> => {
    const results = await myFilesApi.trash(entries.map((e) => e.uid));
    const gone = new Set(results.filter((r) => r.ok).map((r) => r.uid));
    setListing((l) => (l ? { ...l, items: l.items.filter((i) => !gone.has(i.uid)) } : l));
    refresh();
    return gone;
  };
  const trash = (entries: MyFilesEntry[]) =>
    void run(async () => {
      setConfirmTrash(null);
      const gone = await sendToTrash(entries);
      sel.settleAfter(entries.map((e) => e.uid));
      const failedCount = entries.length - gone.size;
      if (failedCount > 0) onToast(tn("myFilesView.trashFailed", failedCount));
    });
  /** A text saved from the viewer: its new size and date shown at once, the folder read again behind it. */
  const savedShown = (entry: MyFilesEntry, saved: { size: number; modifiedMs: number; revisionUid?: string; pending?: true }) => {
    const { pending, ...change } = saved;
    setListing((l) => (l ? { ...l, items: l.items.map((i) => (i.uid === entry.uid ? { ...i, ...change } : i)) } : l));
    if (pending) onToast(t("myFilesView.pendingSaved"));
    void readPending();
    refresh();
  };
  /** A version restored: the file shows it at once, its picture is asked for again, the folder read again behind it. */
  const restoredShown = (entry: MyFilesEntry, revisionUid: string) => {
    setViewVersion(null);
    setListing((l) => (l ? { ...l, items: l.items.map((i) => (i.uid === entry.uid ? { ...i, revisionUid } : i)) } : l));
    renew(entry.uid);
    refresh();
  };
  const openVersion = (entry: MyFilesEntry, version: FileVersion) => {
    setVersionsOf(null);
    setViewVersion({ uid: entry.uid, version });
    if (entry.isMedia) setPreview({ uid: entry.uid, at: Math.max(0, media.findIndex((m) => m.uid === entry.uid)) });
    else setDoc({ uid: entry.uid, at: Math.max(0, docs.findIndex((d) => d.uid === entry.uid)) });
  };
  const versionOf = (uid: string | undefined) => (viewVersion && viewVersion.uid === uid ? viewVersion.version : null);
  /** A rename from the viewer: shown at once, the folder read again behind it. */
  const renameShown = async (entry: MyFilesEntry, name: string) => {
    const done = await myFilesApi.rename(entry.uid, name);
    setListing((l) => (l ? { ...l, items: l.items.map((i) => (i.uid === entry.uid ? { ...i, name: done.name } : i)) } : l));
    refresh();
  };
  const copyToAlbum = (uids: string[], albumUid: string, album: string) =>
    void run(async () => {
      setToAlbum(null);
      if (!album.trim()) {
        onToast(t("myFilesView.albumNoName"));
        return;
      }
      const plan = await myFilesApi.plan(uids);
      const chosen = intoOneAlbum(plan, album, albumUid);
      if (chosen.length === 0) {
        onToast(t("myFilesView.noMedia"));
        return;
      }
      onImport(chosen, false);
    });

  const renameOne = (entries = selection) => {
    if (entries.length === 1 && !offline && itemRights(entries[0]).place) setNaming({ kind: "rename", entry: entries[0] });
  };

  // ---- Offline ----
  const inOfflineView = isOfflineView(listing?.folderUid ?? folderUid);
  const place = placeOf(shownFolder, onDevice);
  useEffect(() => onPlace?.(place), [place, onPlace]);

  // ---- Invitations to files and folders, over the list of what is shared with the account ----
  const inWithMeList = sharedHere?.side === "with" && !sharedHere.uid;
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [answering, setAnswering] = useState<string | null>(null);
  useEffect(() => {
    if (!inWithMeList || offline) {
      setInvitations([]);
      return;
    }
    let live = true;
    myFilesApi
      .invitations()
      .then((list) => live && setInvitations(list))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [inWithMeList, offline, readKey]);
  const answer = async (invitation: Invitation, accept: boolean) => {
    if (answering) return;
    setAnswering(invitation.uid);
    try {
      await myFilesApi.answerInvitation(invitation.uid, accept);
      setInvitations((now) => now.filter((i) => i.uid !== invitation.uid));
      if (accept) refresh();
    } catch (e) {
      onToast(t(errorKey(e)));
    } finally {
      setAnswering(null);
    }
  };
  const keepable = selection.filter(hasContent);
  const allOffline = keepable.length > 0 && keepable.every((e) => e.offline);
  const keepOffline = (entries: MyFilesEntry[], fromSelection = true) =>
    void run(async () => {
      await myFilesApi.offlinePin(entries.map((e) => e.uid));
      if (fromSelection) setSelected(new Set());
      setTransfer({ kind: "offline", status: { running: true, total: 0, done: 0, failed: 0, bytesTotal: 0, bytesDone: 0, cancelled: false } });
      pollIds.current.push(poll("offline"));
    });
  const dropOffline = (entries: MyFilesEntry[], fromSelection = true) =>
    void run(async () => {
      const before = (await myFilesApi.offlineStatus()).pinned.length;
      const after = (await myFilesApi.offlineUnpin(entries.map((e) => e.uid))).pinned.length;
      if (fromSelection) setSelected(new Set());
      onToast(before === after ? t("myFilesView.offlineHeldByFolder") : t("myFilesView.offlineRemoved"));
      refresh();
    });

  // ---- Keys ----
  /** Where the arrow keys step from: the one item selected without split view, else the item in the pane. */
  const arrowFrom = !prefs.split && selection.length === 1 ? selection[0].uid : selection.length === 0 ? pane?.uid : undefined;
  useEffect(() => {
    if (!active || preview !== null || doc !== null) return;
    function onKey(e: KeyboardEvent) {
      if (closestTo(e.target, "input, textarea, [contenteditable=true]")) return;
      if (document.querySelector(DIALOG_SELECTOR)) return;
      if (e.key === "Escape" && pane && selection.length === 0) {
        setPane(null);
      } else if (e.key === "F2") {
        e.preventDefault();
        renameOne([...renameTargets(selection, paneEntry)]);
      } else if (e.key === "Enter" && selection.length === 1) {
        e.preventDefault();
        open(selection[0]);
      } else if (e.key === "Enter" && selection.length === 0 && paneEntry) {
        e.preventDefault();
        open(paneEntry);
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && arrowFrom) {
        const next = stepItem(order, arrowFrom, e.key === "ArrowDown" ? 1 : -1);
        const entry = next ? shown.find((x) => x.uid === next) : undefined;
        if (!entry) return;
        e.preventDefault();
        if (!prefs.split) selectOnly(entry.uid);
        if (pane) showInPane(entry);
        document.querySelector<HTMLElement>(`[data-entry="${CSS.escape(entry.uid)}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Backspace" && listing && listing.path.length > 1) {
        e.preventDefault();
        openFolder(listing.path[listing.path.length - 2].uid);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---- Menus ----
  const single = selection.length === 1 ? selection[0] : null;
  const selectionTheirs = selection.some(isTheirs);
  const selRights = selectionRights(selection);
  /** A move of someone else's items stays in their share, so the picker starts there; a copy goes to My files. */
  const pickerTop = moving?.mode === "move" && moving.entries.some(isTheirs) ? shareTop : null;
  const pickerTopUid = pickerTop?.uid;
  const loadPickerFrom = useCallback((parentUid?: string) => loadPickerFolders(parentUid ?? pickerTopUid), [loadPickerFolders, pickerTopUid]);
  /** An item's tooltip: its name, and who shared it when someone else did. */
  const tipOf = (entry: MyFilesEntry) => {
    const synced = syncOf(entry);
    if (synced) return `${entry.name} · ${folderSyncLine(synced, t, isWindows)}`;
    return entry.sharedBy ? `${entry.name} · ${entry.sharedBy}` : entry.name;
  };
  /** What a synced folder of this computer offers: hold or go on, what it leaves out, and to stop syncing it. */
  const syncActions = (entry: MyFilesEntry | null, size: number) => {
    const synced = entry ? syncOf(entry) : undefined;
    if (!synced && entry && otherDevice && entry.kind === "folder") {
      return [
        {
          key: "syncKeep",
          label: t(isWindows ? "computers.keepInSync" : "computers.keepInSyncLinux"),
          icon: <RefreshIcon size={size} />,
          disabled: !!needsDrive,
          onSelect: () =>
            void ownSync.keepForeign(otherDevice.uid, entry.uid, entry.name).then((problem) => {
              if (problem) onToast(problem);
            }),
        },
      ];
    }
    if (!synced && entry && atOwnRoot && entry.kind === "folder") {
      return [
        {
          key: "syncKeep",
          label: t(isWindows ? "computers.keepInSync" : "computers.keepInSyncLinux"),
          icon: <RefreshIcon size={size} />,
          disabled: !!needsDrive,
          onSelect: () =>
            void ownSync.keepOwn(entry.uid, entry.name).then((problem) => {
              if (problem) onToast(problem);
            }),
        },
      ];
    }
    if (!synced) return [];
    return heldActions(synced, size);
  };
  /** What a synced folder offers: hold or go on, what it leaves out, and to stop syncing it. */
  const heldActions = (synced: SyncedFolder, size: number) => {
    const held = resumable(synced);
    return [
      {
        key: "syncPause",
        label: t(held ? "computers.resume" : "computers.pause"),
        icon: held ? <PlayArrowIcon size={size} /> : <PauseIcon size={size} />,
        disabled: synced.problem === "device_missing",
        onSelect: () => ownSync.pauseOrResume(synced),
      },
      { key: "syncLeaveOut", label: t("computers.leaveOut"), icon: <TuneIcon size={size} />, onSelect: () => ownSync.leaveOut(synced) },
      { key: "syncStop", label: t("computers.stopSyncing"), icon: <BlockIcon size={size} />, onSelect: () => ownSync.stop(synced) },
    ];
  };
  /** Where an item stands, as a path from the top of My files, of the list of the Shared place it came from, or of its computer. */
  const locationOf = (path: readonly Crumb[]) =>
    locationPath(
      path,
      onDevice
        ? { label: t("computers.title"), device: { unnamed: t("computers.unnamed") } }
        : { label: t(sharedHere ? SHARED_LABELS[sharedHere.side] : "myFilesView.title") },
    );
  /** Why an action that needs Drive, or the move under way, cannot run now; undefined when it can. */
  const needsDrive = offline ? t("offlineMode.unavailable") : undefined;
  const needsMoveFree = needsDrive ?? (busyMoving ? t("myFilesView.errorBusy") : undefined);
  /** Why a download cannot run now; undefined when it can, from Drive or from this computer. */
  const needsCopy = (entries: MyFilesEntry[]) => (downloadSource(entries, offline, pendingUids) ? undefined : needsDrive);
  const canToAlbum = onlyFiles && withMedia;
  // A right-click on an item outside the selection acts on that item alone and leaves the selection be.
  const menuTarget = menu ? contextTarget(selected, menu.uid) : null;
  const mFromSelection = !menuTarget || menuTarget.fromSelection;
  const mEntries = mFromSelection ? selection : shown.filter((e) => menuTarget!.uids.includes(e.uid));
  const mSingle = mEntries.length === 1 ? mEntries[0] : null;
  const mKeepable = mEntries.filter(hasContent);
  const mAllOffline = mKeepable.length > 0 && mKeepable.every((e) => e.offline);
  const mWithMedia = mFromSelection ? withMedia : holdsMedia(mEntries, folderHolds) === true;
  const mCanToAlbum = mEntries.length > 0 && mEntries.every((e) => e.kind === "file") && mWithMedia;
  /** Someone else's items here: never shared on, kept offline or taken to Photos. */
  const mTheirs = mEntries.some(isTheirs);
  const mRights = selectionRights(mEntries);
  const menuActions: MenuAction[] = menuOf<MenuAction>([
    [
      mSingle && { key: "open", label: t("myFilesView.open"), icon: <OpenInNewIcon size={17} />, onSelect: () => open(mSingle) },
      mSingle &&
        pane?.uid !== mSingle.uid && {
          key: "details",
          label: t("myFilesPanes.details"),
          icon: <InfoIcon size={17} />,
          onSelect: () => setPane({ uid: mSingle.uid, mode: "details" }),
        },
      mSingle &&
        opensInBrowser(previewKindOf(mSingle)) && {
          key: "browser",
          label: t("myFilesView.openInBrowser"),
          icon: <OpenInNewIcon size={17} />,
          onSelect: () => void openInBrowser(mSingle),
        },
      mSingle &&
        !mTheirs && {
          key: "share",
          label: t("share.title"),
          icon: <ShareIcon size={17} />,
          disabled: !!needsDrive,
          reason: needsDrive,
          onSelect: () => setSharing(mSingle),
        },
    ],
    syncActions(mSingle, 17),
    [
      mKeepable.length > 0 &&
        !mTheirs &&
        (mAllOffline
          ? { key: "offline", label: t("myFilesView.offlineRemove"), icon: <OfflinePinIcon />, onSelect: () => dropOffline(mKeepable, mFromSelection) }
          : {
              key: "offline",
              label: t("myFilesView.offlineAdd"),
              icon: <OfflinePinIcon />,
              disabled: !!needsDrive,
              reason: needsDrive,
              onSelect: () => keepOffline(mKeepable.filter((e) => !e.offline), mFromSelection),
            }),
    ],
    [
      mWithMedia &&
        !mTheirs && {
        key: "copy",
        label: t("myFilesView.copyToPhotos"),
        icon: <ContentCopyIcon />,
        disabled: !!needsDrive,
        reason: needsDrive,
        onSelect: () => setToPhotos({ uids: mEntries.map((e) => e.uid), move: false }),
      },
      mWithMedia &&
        !mTheirs && {
        key: "move",
        label: t("myFilesView.moveToPhotos"),
        icon: <SwapHorizIcon />,
        disabled: !!needsDrive,
        reason: needsDrive,
        onSelect: () => setToPhotos({ uids: mEntries.map((e) => e.uid), move: true }),
      },
      mCanToAlbum &&
        !mTheirs && {
        key: "album",
        label: t("myFilesView.copyToAlbum"),
        icon: <LibraryAddIcon />,
        disabled: !!needsDrive,
        reason: needsDrive,
        onSelect: () => setToAlbum(mEntries.map((e) => e.uid)),
      },
    ],
    [
      mRights.place && {
        key: "moveTo",
        label: t("myFilesPanes.moveTo"),
        icon: <FolderMoveIcon />,
        disabled: !!needsMoveFree,
        reason: needsMoveFree,
        onSelect: () => setMoving({ mode: "move", entries: mEntries }),
      },
      mRights.copy && {
        key: "copyTo",
        label: t("myFilesPanes.copyTo"),
        icon: <ContentCopyIcon />,
        disabled: !!needsMoveFree,
        reason: needsMoveFree,
        onSelect: () => setMoving({ mode: "copy", entries: mEntries }),
      },
    ],
    [
      mSingle &&
        mRights.place && {
        key: "rename",
        label: t("myFilesView.rename"),
        icon: <PencilIcon />,
        disabled: !!needsDrive,
        reason: needsDrive,
        hint: "F2",
        onSelect: () => renameOne(mEntries),
      },
      mSingle &&
        mRights.place &&
        mSingle.kind !== "folder" &&
        hasContent(mSingle) && {
          key: "versions",
          label: t("versions.title"),
          icon: <RestoreIcon size={17} />,
          disabled: !!needsDrive,
          reason: needsDrive,
          onSelect: () => setVersionsOf(mSingle),
        },
      mKeepable.length > 0 && {
        key: "download",
        label: t("selection.download"),
        icon: <DownloadIcon />,
        disabled: !!needsCopy(mKeepable),
        reason: needsCopy(mKeepable),
        onSelect: () => void download(mKeepable),
      },
    ],
    [
      mRights.trash && {
        key: "trash",
        label: t("selection.trash"),
        icon: <TrashIcon />,
        danger: true,
        disabled: !!needsDrive,
        reason: needsDrive,
        onSelect: () => setConfirmTrash(mEntries),
      },
    ],
  ]);
  const sortActions: MenuAction[] = [
    ...FILE_SORT_KEYS.map((by) => ({
      key: by,
      label: t(SORT_LABELS[by]),
      checked: sort.by === by,
      onSelect: () => setSort((s) => ({ ...s, by })),
    })),
    {
      key: "asc",
      label: t("myFilesView.ascending"),
      separator: true,
      checked: sort.asc,
      onSelect: () => setSort((s) => ({ ...s, asc: true })),
    },
    { key: "desc", label: t("myFilesView.descending"), checked: !sort.asc, onSelect: () => setSort((s) => ({ ...s, asc: false })) },
  ];
  const filterActions: MenuAction[] = FILE_FILTERS.map((f) => ({
    key: f,
    label: t(FILTER_LABELS[f]),
    checked: filter === f,
    onSelect: () => setFilter(f),
  }));
  const sortByColumn = (by: FileSort["by"]) => setSort((s) => (s.by === by ? { ...s, asc: !s.asc } : { by, asc: true }));

  // ---- Drawing ----
  const icon = (entry: MyFilesEntry, size: number) =>
    entry.kind === "folder" ? (
      <span className="mfv-ico folder">
        <FolderIcon size={size} />
      </span>
    ) : (
      <span className={`mfv-ico ${fileIconOf(entry)}`}>
        <FileTypeIcon kind={fileIconOf(entry)} size={size} />
      </span>
    );
  // ---- Dragging items onto a folder ----
  const [dragged, setDragged] = useState<{ x: number; y: number; items: MyFilesEntry[]; drop: string | null; copy: boolean } | null>(null);
  /** The place under the pointer that takes a drop, if any. */
  const spotAt = (x: number, y: number): DropSpot | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]");
    if (!el) return null;
    return { uid: el.dataset.drop ?? "", kind: el.dataset.dropKind === "crumb" ? "crumb" : "folder" };
  };
  /** A press in the list: on an item it arms a drag of it, on the space around the items it starts the band. */
  const press = (e: ReactMouseEvent) => {
    const target = e.target as HTMLElement;
    const item = target.closest<HTMLElement>("[data-entry]");
    const does = pressStart({
      button: e.button,
      onItem: !!item,
      onDot: !!target.closest(".g-seldot"),
      shift: e.shiftKey,
      canDrag: !offline && !inOfflineView && !sharedHere && !onDevice && !busyMoving && !!listing,
    });
    if (does === "marquee") sel.containerProps.onMouseDown(e);
    else if (does === "drag" && item?.dataset.entry) {
      // Taking the press keeps text from being selected; the item still gets the keyboard.
      e.preventDefault();
      item.focus({ preventScroll: true });
      startDrag(e, item.dataset.entry);
    }
  };
  /** Arms a drag from a press on `pressed`; it starts once the pointer moves past `DRAG_START_PX`. */
  const startDrag = (e: ReactMouseEvent, pressed: string) => {
    if (!listing) return;
    const uids = dragSelection(pressed, selected);
    const items = shown.filter((i) => uids.has(i.uid));
    const here = listing.folderUid;
    const from = { x: e.clientX, y: e.clientY };
    let at = from;
    let started = false;
    const plan = (ctrl: boolean) => dropPlan(spotAt(at.x, at.y), uids, here, ctrl);
    const show = (ctrl: boolean) => {
      const p = plan(ctrl);
      setDragged({ ...at, items, drop: p ? (p.targetUid ?? "") : null, copy: ctrl });
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", onCancel);
      setDragged(null);
    };
    const onMove = (ev: MouseEvent) => {
      at = { x: ev.clientX, y: ev.clientY };
      if (!started && !pastDragStart(from, at)) return;
      if (!started && !selected.has(pressed)) selectOnly(pressed);
      started = true;
      show(ev.ctrlKey);
    };
    const onUp = (ev: MouseEvent) => {
      stop();
      if (!started) return;
      // The click a drag ends with is not a click on the item under it.
      const swallow = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      const p = plan(ev.ctrlKey);
      if (p) void moveInto(p.mode, [...uids], p.targetUid).catch((err) => onToast(t(errorKey(err))));
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        stop();
      } else if (ev.key === "Control" && started) show(ev.type === "keydown");
    };
    const onCancel = () => stop();
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("blur", onCancel);
  };
  /** The folder a drop would land in, named as the list or the path shows it. */
  const dropName = (uid: string) =>
    uid === "" ? t("myFilesView.title") : (shown.find((e) => e.uid === uid)?.name ?? path.find((p) => p.uid === uid)?.name ?? "");

  const entryProps = (entry: MyFilesEntry) => ({
    "data-entry": entry.uid,
    "data-uid": entry.uid,
    "data-drop": entry.kind === "folder" ? entry.uid : undefined,
    "aria-selected": selected.has(entry.uid),
    onClick: (e: ReactMouseEvent) => click(entry, e),
    onDoubleClick: (e: ReactMouseEvent) => {
      e.stopPropagation();
      if (!sel.wasDragging() && !e.ctrlKey && !e.metaKey && !e.shiftKey) open(entry);
    },
    onKeyDown: (e: ReactKeyboardEvent) => itemKey(entry, e),
    onContextMenu: (e: ReactMouseEvent) => contextMenu(entry, e),
  });
  const stateOf = (entry: MyFilesEntry) =>
    `${selected.has(entry.uid) ? " sel" : ""}${menuTarget?.outlined === entry.uid ? " ctx" : ""}${marked === entry.uid || pane?.uid === entry.uid ? " hl" : ""}${dragged?.drop === entry.uid ? " drop" : ""}${
      dragged?.items.some((i) => i.uid === entry.uid) ? " dragged" : ""
    }`;
  const check = (entry: MyFilesEntry) => (
    <SelectDot
      checked={selected.has(entry.uid)}
      title={t(selected.has(entry.uid) ? "grid.deselect" : "grid.select")}
      onClick={(e) => {
        e.stopPropagation();
        toggle(entry.uid, e.shiftKey);
      }}
    />
  );
  const thumbOf = (entry: MyFilesEntry, size: number) =>
    !hasPicture(entry) || missing.has(entry.uid) ? (
      icon(entry, size)
    ) : thumbs[entry.uid] ? (
      <img src={thumbs[entry.uid]} alt="" draggable={false} data-ok="1" />
    ) : (
      <span className="g-skel mfv-skelpic" />
    );

  const path = listing?.path ?? pathHint;
  const placeholders = !failed && !view;
  const listHead = (
    <div className="mfv-row head" role="row">
      {(["name", "modified", "size", "type"] as const).map((by) => (
        <button
          key={by}
          className={`mfv-col${sort.by === by && sort.asc ? " asc" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            sortByColumn(by);
          }}
        >
          {t(SORT_LABELS[by])}
          {sort.by === by && <ChevronDownIcon size={14} />}
        </button>
      ))}
    </div>
  );
  const transferLine = useMemo(() => {
    if (!transfer) return null;
    const { status, kind } = transfer;
    const share =
      status.running && status.bytesTotal > 0
        ? status.bytesDone / status.bytesTotal
        : status.total > 0
          ? (status.done + status.failed) / status.total
          : 0;
    const pct = Math.round(share * 100);
    const waiting = kind === "offline" && status.total === 0;
    const cancel =
      kind === "upload"
        ? myFilesApi.uploadCancel
        : kind === "download"
          ? myFilesApi.downloadCancel
          : kind === "move" || kind === "copy"
            ? myFilesApi.moveCancel
            : myFilesApi.offlineCancel;
    return (
      <div className="g-toast-save cc-toast">
        <span>
          {waiting
            ? t("myFilesView.offlineStarting")
            : t(TRANSFER_WORDS[kind], {
                done: status.done + status.failed,
                total: status.total,
                bytes: formatBytes(status.bytesDone),
              })}
        </span>
        {waiting ? (
          <div className="st-progress mfv-busy" role="progressbar">
            <div className="st-progress-fill" />
          </div>
        ) : (
          <div className="st-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="st-progress-fill" style={{ width: `${pct}%` }} />
          </div>
        )}
        {status.running && (
          <button className="cc-stop" onClick={() => void cancel().catch(() => {})}>
            {t("common.cancel")}
          </button>
        )}
      </div>
    );
  }, [transfer, t]);
  useEffect(() => onTransfer?.(transferLine), [transferLine, onTransfer]);
  useEffect(() => () => onTransfer?.(null), [onTransfer]);

  const createIn = (type: "doc" | "sheet") => {
    const url = driveFolder ? newDocumentUrl(driveFolder, type) : null;
    if (url) void invoke("open_web_link", { url }).catch((e) => onToast(t(errorKey(e))));
  };
  const here = listing && listing.path.length > 1 ? listing.path[listing.path.length - 1] : null;
  const emptyActions: MenuAction[] = menuOf<MenuAction>([
    [
      { key: "newFolder", label: t("myFilesView.newFolder"), icon: <NewFolderIcon size={17} />, disabled: !!needsDrive, reason: needsDrive, onSelect: () => setNaming({ kind: "new" }) },
      {
        key: "newDoc",
        label: t("myFilesView.newDocument"),
        icon: <FileTypeIcon kind="protonDoc" size={17} />,
        disabled: !!needsDrive,
        reason: needsDrive,
        onSelect: () => createIn("doc"),
      },
      {
        key: "newSheet",
        label: t("myFilesView.newSpreadsheet"),
        icon: <FileTypeIcon kind="protonSheet" size={17} />,
        disabled: !!needsDrive,
        reason: needsDrive,
        onSelect: () => createIn("sheet"),
      },
    ],
    [
      { key: "files", label: t("upload.files"), icon: <FileIcon size={17} />, disabled: !!needsDrive, reason: needsDrive, onSelect: () => void pickUpload(false) },
      { key: "folder", label: t("upload.folder"), icon: <FolderIcon size={17} />, disabled: !!needsDrive, reason: needsDrive, onSelect: () => void pickUpload(true) },
    ],
    [
      here &&
        !sharedHere && {
        key: "share",
        label: t("share.title"),
        icon: <ShareIcon size={17} />,
        disabled: !!needsDrive,
        reason: needsDrive,
        onSelect: () => setSharing({ uid: here.uid, name: here.name, kind: "folder", isMedia: false }),
      },
    ],
  ]);

  const splitActions: MenuAction[] = menuOf<MenuAction>([
    [
      {
        key: "split",
        label: t("myFilesPanes.splitView"),
        checked: prefs.split,
        toggle: true,
        keepOpen: true,
        onSelect: () => setPrefs((now) => ({ ...now, split: !now.split })),
      },
    ],
    (["documents", "photos", "videos"] as const).map(
      (kind) =>
        prefs.split && {
          key: kind,
          label: t(PANE_KIND_LABELS[kind]),
          checked: prefs.kinds[kind],
          toggle: true,
          keepOpen: true,
          onSelect: () => setPrefs((now) => ({ ...now, kinds: { ...now.kinds, [kind]: !now.kinds[kind] } })),
        },
    ),
  ]);

  const paneRights = paneEntry ? itemRights(paneEntry) : null;
  const paneActions: PaneAction[] = !paneEntry || !paneRights
    ? []
    : ([
        pane?.mode !== "preview" && { key: "open", label: t("myFilesView.open"), icon: <OpenInNewIcon size={18} />, onSelect: () => openFull(paneEntry) },
        ...syncActions(paneEntry, 18).map(({ disabled, ...a }) => ({ ...a, reason: disabled ? t(isWindows ? "computers.problemDeviceMissing" : "computers.problemDeviceMissingLinux") : undefined })),
        paneRights.manage && { key: "share", label: t("share.title"), icon: <ShareIcon size={18} />, reason: needsDrive, onSelect: () => setSharing(paneEntry) },
        hasContent(paneEntry) && {
          key: "download",
          label: t("selection.download"),
          icon: <DownloadIcon size={18} />,
          reason: needsCopy([paneEntry]),
          onSelect: () => void download([paneEntry]),
        },
        paneRights.place && { key: "rename", label: t("myFilesView.rename"), icon: <PencilIcon size={18} />, reason: needsDrive, onSelect: () => setNaming({ kind: "rename", entry: paneEntry }) },
        paneRights.place && { key: "move", label: t("myFilesPanes.moveTo"), icon: <FolderMoveIcon size={18} />, reason: needsMoveFree, onSelect: () => setMoving({ mode: "move", entries: [paneEntry] }) },
        paneRights.copy && { key: "copy", label: t("myFilesPanes.copyTo"), icon: <ContentCopyIcon size={18} />, reason: needsMoveFree, onSelect: () => setMoving({ mode: "copy", entries: [paneEntry] }) },
        paneRights.manage &&
          hasContent(paneEntry) &&
          (paneEntry.offline
            ? { key: "offline", label: t("myFilesView.offlineRemove"), icon: <OfflinePinIcon size={18} filled />, onSelect: () => dropOffline([paneEntry]) }
            : {
                key: "offline",
                label: t("myFilesView.offlineAdd"),
                icon: <OfflinePinIcon size={18} />,
                reason: needsDrive,
                onSelect: () => keepOffline([paneEntry]),
              }),
        paneRights.trash && { key: "trash", label: t("selection.trash"), icon: <TrashIcon size={18} />, danger: true, reason: needsDrive, onSelect: () => setConfirmTrash([paneEntry]) },
      ] as (PaneAction | false)[]).filter((a): a is PaneAction => !!a);

  const paneNode = !paneEntry ? null : pane?.mode === "preview" && paneEntry.kind === "file" ? (
    <PreviewBoundary key={paneEntry.uid} onFailed={() => setPane({ uid: paneEntry.uid, mode: "details" })}>
      <MyFilesPanePreview
        entry={paneEntry}
        thumb={thumbs[paneEntry.uid]}
        t={t}
        onDownload={hasContent(paneEntry) && !needsCopy([paneEntry]) ? () => void download([paneEntry]) : undefined}
        onOpenInBrowser={offline ? undefined : () => void openInBrowser(paneEntry)}
      />
    </PreviewBoundary>
  ) : (
    <PreviewBoundary key={paneEntry.uid} onFailed={() => setPane(null)}>
      <MyFilesItemDetails
        t={t}
        tn={tn}
        entry={paneEntry}
        thumb={hasPicture(paneEntry) ? (missing.has(paneEntry.uid) ? null : thumbs[paneEntry.uid]) : null}
        location={locationOf(listing?.path ?? pathHint)}
        busy={busy}
        offline={offline}
        actions={{ onDownload: hasContent(paneEntry) && !needsCopy([paneEntry]) ? () => void download([paneEntry]) : undefined }}
        pending={pendingOf.get(paneEntry.uid)}
        onDiscardPending={() => discardPending(paneEntry)}
        onRetryPending={() => retryPending(paneEntry)}
        onOpenInBrowser={offline ? undefined : () => void openInBrowser(paneEntry)}
        onClose={() => setPane(null)}
        onVersion={(version) => openVersion(paneEntry, version)}
        onRestored={(revisionUid) => restoredShown(paneEntry, revisionUid)}
        onNote={onToast}
        showFile={prefs.split}
      />
    </PreviewBoundary>
  );

  return (
    <div className="mfv-page" ref={tipRoot}>
      <TooltipLayer within={tipRoot} />
      <div className="g-topbar">
        <div className="g-pagehead">
          <nav className="mfv-crumbs" aria-label={t(onDevice ? "computers.title" : "myFilesView.title")}>
            {onDevice && onComputers && (
              <span className="mfv-crumbpart">
                <button className="mfv-crumb" onClick={onComputers}>
                  {t("computers.title")}
                </button>
              </span>
            )}
            {crumbsOf(path, inOfflineView).map((p, i, all) => {
              const last = i === all.length - 1;
              const label =
                p.uid === OFFLINE_FOLDER
                  ? t("myFilesView.offlineFiles")
                  : i === 0 && onDevice
                    ? p.name || t("computers.unnamed")
                  : i === 0 && sharedHere
                    ? t("nav.shared")
                    : i === 0
                      ? t("myFilesView.title")
                      : p.name;
              return (
                <span className="mfv-crumbpart" key={p.uid || "root"}>
                  {(i > 0 || (onDevice && onComputers)) && <ChevronRightIcon size={24} />}
                  {last ? (
                    <h1 className="g-pagetitle">{label}</h1>
                  ) : (
                    <button
                      className={`mfv-crumb${dragged?.drop === p.uid && p.uid !== OFFLINE_FOLDER ? " drop" : ""}`}
                      disabled={i > 0 && !p.uid}
                      data-drop={inOfflineView || sharedHere || onDevice || (i > 0 && !p.uid) ? undefined : p.uid}
                      data-drop-kind="crumb"
                      onClick={() => openFolder(p.uid || undefined)}
                    >
                      {label}
                    </button>
                  )}
                </span>
              );
            })}
          </nav>
          <span className="g-pagesub">{listing ? tn("myFilesView.selectedCount", shown.length) : "\u00a0"}</span>
        </div>
        <div className="g-spacer" data-tauri-drag-region="" />
        <div className="g-tools">
          {sharedHere && (
            <button
              className="g-filterpill g-sharedpill"
              onClick={() => openFolder(sharedUid(sharedHere.side === "with" ? "by" : "with"))}
              title={t("shared.flip")}
            >
              <span className="g-shareway">{sharedHere.side === "with" ? <CallReceivedIcon /> : <CallMadeIcon />}</span>
              <span>{t(SHARED_LABELS[sharedHere.side])}</span>
              <span className="g-shareswap">
                <SwapHorizIcon />
              </span>
            </button>
          )}
          <button
            className="g-tool"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setSortAt({ x: r.right, y: r.bottom + 6 });
            }}
            title={t("sort.title")}
          >
            <SortIcon size={18} />
            <ChevronDownIcon size={15} />
          </button>
          <button
            className={`g-tool${filter !== "all" || filterAt ? " on" : ""}`}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setFilterAt({ x: r.right, y: r.bottom + 6 });
            }}
            title={t("filter.title")}
            aria-expanded={!!filterAt}
          >
            <FilterIcon size={16} />
            <ChevronDownIcon size={15} />
          </button>
          <div className={`mfv-splitbtn${prefs.split ? " on" : ""}`} role="group">
            <button
              className="mfv-splitmain"
              aria-pressed={prefs.split}
              title={t("myFilesPanes.splitView")}
              aria-label={t("myFilesPanes.splitView")}
              onClick={() => setPrefs((now) => ({ ...now, split: !now.split }))}
            >
              <SplitViewIcon size={18} />
            </button>
            <button
              className="mfv-splitmore"
              title={t("myFilesPanes.splitView")}
              aria-label={t("myFilesPanes.splitView")}
              aria-haspopup="menu"
              aria-expanded={!!splitAt}
              onClick={(e) => {
                const r = e.currentTarget.parentElement!.getBoundingClientRect();
                setSplitAt({ x: r.right, y: r.bottom + 6 });
              }}
            >
              <ChevronDownIcon size={15} />
            </button>
          </div>
          <div className="mfv-seg" role="group">
            <button
              className={layout === "grid" ? "on" : ""}
              aria-pressed={layout === "grid"}
              title={t("myFilesView.grid")}
              aria-label={t("myFilesView.grid")}
              onClick={() => onLayout("grid")}
            >
              <AppsIcon size={16} />
            </button>
            <button
              className={layout === "list" ? "on" : ""}
              aria-pressed={layout === "list"}
              title={t("myFilesView.list")}
              aria-label={t("myFilesView.list")}
              onClick={() => onLayout("list")}
            >
              <ListIcon size={16} />
            </button>
          </div>
          {atOwnRoot && (
            <button className="mfv-btn" onClick={() => void ownSync.pickFolder()} disabled={offline} aria-label={t("computers.addFolder")}>
              <NewFolderIcon size={16} />
              <span>{t("computers.addFolder")}</span>
            </button>
          )}
          {((!sharedHere && !onDevice) || rights.addHere) && (
            <button
              className="mfv-btn"
              onClick={() => setNaming({ kind: "new" })}
              disabled={!listing || offline || inOfflineView}
              title={offline ? t("offlineMode.unavailable") : t("myFilesView.newFolder")}
              aria-label={t("myFilesView.newFolder")}
            >
              <NewFolderIcon size={16} />
              <span>{t("myFilesView.newFolder")}</span>
            </button>
          )}
        </div>
        {selection.length > 0 && (
          <SelectionHead
            inline
            sub={tn("myFilesView.selectedCount", selection.length)}
            busy={busy}
            onCancel={() => setSelected(new Set())}
            actions={(selectionTheirs ? [
              selRights.place && {
                key: "moveTo",
                labelKey: "myFilesPanes.moveTo",
                icon: <FolderMoveIcon size={18} />,
                disabled: !!needsMoveFree,
                reason: needsMoveFree,
                onSelect: () => setMoving({ mode: "move", entries: selection }),
              },
              selRights.copy && {
                key: "copyTo",
                labelKey: "myFilesPanes.copyTo",
                icon: <ContentCopyIcon size={18} />,
                disabled: !!needsMoveFree,
                reason: needsMoveFree,
                onSelect: () => setMoving({ mode: "copy", entries: selection }),
              },
              keepable.length > 0 && {
                key: "download",
                labelKey: "selection.download",
                icon: <DownloadIcon size={18} />,
                disabled: !!needsCopy(keepable),
                reason: needsCopy(keepable),
                onSelect: () => void download(keepable),
              },
              selRights.trash && {
                key: "trash",
                labelKey: "selection.trash",
                icon: <TrashIcon size={18} />,
                tone: "danger" as const,
                disabled: !!needsDrive,
                reason: needsDrive,
                onSelect: () => setConfirmTrash(selection),
              },
            ] : [
              single && {
                  key: "share",
                  labelKey: "share.title",
                  icon: <ShareIcon size={18} />,
                  disabled: !!needsDrive,
                  reason: needsDrive,
                  onSelect: () => setSharing(single),
                },
              withMedia && {
                key: "toPhotos",
                labelKey: "myFilesView.toPhotos",
                icon: <ContentCopyIcon size={18} />,
                disabled: !!needsDrive,
                reason: needsDrive,
                onSelect: () => setToPhotos({ uids: selection.map((e) => e.uid), move: false }),
              },
              canToAlbum && {
                key: "toAlbum",
                labelKey: "myFilesView.toAlbum",
                icon: <LibraryAddIcon size={18} />,
                disabled: !!needsDrive,
                reason: needsDrive,
                onSelect: () => setToAlbum(selection.map((e) => e.uid)),
              },
              keepable.length > 0 && {
                key: allOffline ? "offlineRemove" : "offlineAdd",
                labelKey: allOffline ? "myFilesView.offlineRemove" : "myFilesView.offlineAdd",
                icon: <OfflinePinIcon size={18} filled={allOffline} />,
                disabled: !allOffline && !!needsDrive,
                reason: allOffline ? undefined : needsDrive,
                onSelect: () => (allOffline ? dropOffline(keepable) : keepOffline(keepable.filter((e) => !e.offline))),
              },
              {
                key: "moveTo",
                labelKey: "myFilesPanes.moveTo",
                icon: <FolderMoveIcon size={18} />,
                disabled: !!needsMoveFree,
                reason: needsMoveFree,
                onSelect: () => setMoving({ mode: "move", entries: selection }),
              },
              {
                key: "copyTo",
                labelKey: "myFilesPanes.copyTo",
                icon: <ContentCopyIcon size={18} />,
                disabled: !!needsMoveFree,
                reason: needsMoveFree,
                onSelect: () => setMoving({ mode: "copy", entries: selection }),
              },
              keepable.length > 0 && {
                key: "download",
                labelKey: "selection.download",
                icon: <DownloadIcon size={18} />,
                disabled: !!needsCopy(keepable),
                reason: needsCopy(keepable),
                onSelect: () => void download(keepable),
              },
              {
                key: "trash",
                labelKey: "selection.trash",
                icon: <TrashIcon size={18} />,
                tone: "danger" as const,
                disabled: !!needsDrive,
                reason: needsDrive,
                onSelect: () => setConfirmTrash(selection),
              },
            ] as (BarAction | false)[]).filter((x): x is BarAction => !!x)}
          />
        )}
      </div>


      <MyFilesSplitPane
        t={t}
        pane={paneNode}
        title={paneEntry?.name}
        icon={paneEntry ? <EntryIcon entry={paneEntry} size={18} /> : undefined}
        actions={paneActions.length > 0 ? <PaneActionBar actions={paneActions} busy={busy} /> : undefined}
        width={prefs.width}
        onWidth={(width) => setPrefs((now) => ({ ...now, width }))}
        onFullScreen={paneEntry && paneEntry.kind === "file" && pane?.mode === "preview" ? () => openFull(paneEntry) : undefined}
        onClose={() => setPane(null)}
      >
      <div
        ref={scrollRef}
        className={`g-scroll mfv-scroll${selected.size > 0 ? " selecting" : ""}${!listing && previous ? " stale" : ""}`}
        onMouseDown={press}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setForeignMenu(null);
          const keyed = fromKeyboard(e) ? keyboardTarget(selected) : null;
          if (keyed) {
            const row = scrollRef.current?.querySelector(`[data-entry="${CSS.escape(keyed.uids[0])}"]`);
            setMenu({ ...menuPoint(e, row?.getBoundingClientRect()), uid: keyed.uids[0] });
          } else if (listing && rights.addHere) setEmptyMenu({ x: e.clientX, y: e.clientY });
        }}
        onClick={() => {
          if (sel.wasDragging()) return;
          setSelected(new Set());
          setMarked(null);
        }}
      >
        {(atOwnRoot || otherDevice) && ownSync.banners}
        {failed && !listing && (
          <div className="g-empty">
            <p className="g-empty-title">{t("myFiles.loadFailed")}</p>
            <button className="mfv-btn" onClick={refresh}>
              {t("myFilesView.retry")}
            </button>
          </div>
        )}
        {inWithMeList && invitations.length > 0 && (
          <section className="inv-box" onClick={(e) => e.stopPropagation()}>
            <div className="inv-head">{t("shared.pendingInvitations")}</div>
            {invitations.map((inv) => (
              <div className="inv-row" key={inv.uid}>
                <span className="inv-avatar" aria-hidden>
                  {(inv.from || "?").charAt(0).toUpperCase()}
                </span>
                <span className="inv-text">
                  <span className="inv-from">{inv.from || "?"}</span>
                  <span className="inv-what">
                    {t(inv.type === "folder" ? "myFilesShared.invitedToFolder" : "myFilesShared.invitedToFile")}
                    {inv.name && <b>{inv.name}</b>}
                  </span>
                  {!inv.verified && <span className="inv-warn">{t("shared.senderUnverified")}</span>}
                </span>
                <span className="inv-actions">
                  <button className="cf-btn inv-decline" disabled={answering !== null} onClick={() => void answer(inv, false)}>
                    {t("shared.decline")}
                  </button>
                  <button className="cf-btn primary" disabled={answering !== null} onClick={() => void answer(inv, true)}>
                    {t("shared.accept")}
                  </button>
                </span>
              </div>
            ))}
          </section>
        )}
        {listing && shown.length === 0 && !(inWithMeList && invitations.length > 0) && (
          <div className="g-empty">
            {atOwnRoot && listing.items.length === 0 ? (
              <>
                <p className="g-empty-title">{t("computers.deviceEmptyTitle")}</p>
                <p className="g-empty-sub">{t(isWindows ? "computers.deviceEmptySub" : "computers.deviceEmptySubLinux")}</p>
              </>
            ) : sharedHere && !sharedHere.uid && listing.items.length === 0 ? (
              <>
                <p className="g-empty-title">{t(sharedHere.side === "by" ? "shared.emptyByTitle" : "shared.emptyWithTitle")}</p>
                <p className="g-empty-sub">{t(sharedHere.side === "by" ? "myFilesShared.emptyBySub" : "myFilesShared.emptyWithSub")}</p>
              </>
            ) : (
              <>
                <p className="g-empty-title">{t(listing.items.length === 0 ? "myFilesView.emptyFolder" : "photos.noMatches")}</p>
                {listing.items.length === 0 && rights.addHere && <p className="g-empty-sub">{t("myFilesView.emptyFolderSub")}</p>}
              </>
            )}
          </div>
        )}

        {((view && shown.length > 0) || placeholders) && layout === "grid" && (
          <div className="g-grid mfv-cards">
            {shown.map((f) => (
              <div
                key={f.uid}
                role="button"
                tabIndex={0}
                className={`g-cell mfv-card${stateOf(f)}`}
                data-tip={tipOf(f)}
                data-thumb={hasPicture(f) ? f.uid : undefined}
                ref={hasPicture(f) ? observe : undefined}
                {...entryProps(f)}
              >
                <div className={`mfv-art${hasPicture(f) && thumbs[f.uid] ? " pic" : ""}`}>{thumbOf(f, 56)}</div>
                <div className="mfv-cardname">
                  <span className="mfv-cardname-start">{nameEnds(f.name).start}</span>
                  <span className="mfv-cardname-end">{nameEnds(f.name).end}</span>
                </div>
                {isVideoEntry(f) && (
                  <span className="mf-video" aria-hidden>
                    <PlayArrowIcon size={14} />
                  </span>
                )}
                {opensInBrowser(previewKindOf(f)) && (
                  <span className="mfv-web" title={t("myFilesView.openInBrowser")}>
                    <OpenInNewIcon size={12} />
                  </span>
                )}
                {syncOf(f) && <SyncMark folder={syncOf(f)!} />}
                {showsLocalMark(f, pendingUids) && hasContent(f) && (
                  <span className={`mfv-offbadge${isVideoEntry(f) || opensInBrowser(previewKindOf(f)) ? " second" : ""}`} title={f.offline ? t("photos.offline") : undefined}>
                    {pendingMark(f, 12) ?? <OfflinePinIcon size={11} filled />}
                  </span>
                )}
                {check(f)}
              </div>
            ))}
            {placeholders &&
              SKELETON_ITEMS.map((i) => (
                <div className="g-cell mfv-card mfv-skel" key={i} aria-hidden>
                  <div className="mfv-art">
                    <span className="g-skel mfv-skelart" />
                  </div>
                  <div className="mfv-cardname">
                    <span className="g-skel mfv-skelline" />
                  </div>
                </div>
              ))}
          </div>
        )}

        {((view && shown.length > 0) || placeholders) && layout === "list" && (
          <div className="mfv-list" role="grid">
            {listHead}
            {shown.map((f) => (
              <div
                key={f.uid}
                role="row"
                tabIndex={0}
                className={`mfv-row${stateOf(f)}`}
                data-tip={tipOf(f)}
                {...entryProps(f)}
              >
                <span className="mfv-cell nm">
                  <span className="mfv-th" data-thumb={hasPicture(f) ? f.uid : undefined} ref={hasPicture(f) ? observe : undefined}>
                    {thumbOf(f, 18)}
                    {check(f)}
                  </span>
                  <span className="mfv-name">{f.name}</span>
                  {syncOf(f) && <SyncMark folder={syncOf(f)!} inline />}
                  {syncOf(f) && (
                    <span className={`cmp-state${syncOf(f)!.state === "error" ? " error" : ""}`}>{folderSyncLine(syncOf(f)!, t, isWindows)}</span>
                  )}
                  {showsLocalMark(f, pendingUids) && hasContent(f) && (
                    <span className="mfv-offinline" title={f.offline ? t("photos.offline") : undefined}>
                      {pendingMark(f, 14) ?? <OfflinePinIcon size={13} filled />}
                    </span>
                  )}
                </span>
                <span className="mfv-cell">{dateOf(f.modifiedMs)}</span>
                <span className="mfv-cell">{f.kind === "folder" ? "\u2014" : formatBytes(f.size ?? null)}</span>
                <span className="mfv-cell">
                  {f.kind === "folder"
                    ? t("myFilesView.folder")
                    : fileTypeLabel(f, t)}
                </span>
              </div>
            ))}
            {placeholders &&
              SKELETON_ITEMS.map((i) => (
                <div className="mfv-row mfv-skel" key={i} aria-hidden>
                  <span className="mfv-cell nm">
                    <span className="mfv-th">
                      <span className="g-skel mfv-skelth" />
                    </span>
                    <span className="g-skel mfv-skelline" />
                  </span>
                  <span className="mfv-cell">
                    <span className="g-skel mfv-skelline short" />
                  </span>
                  <span className="mfv-cell">
                    <span className="g-skel mfv-skelline short" />
                  </span>
                  <span className="mfv-cell">
                    <span className="g-skel mfv-skelline short" />
                  </span>
                </div>
              ))}
          </div>
        )}
        {foreignFolders.length > 0 && (
          <section className="cmp-foreign" aria-label={t("computers.foreignTitle")}>
            <h2 className="cmp-foreign-title">{t("computers.foreignTitle")}</h2>
            {foreignFolders.map((f) => (
              <div
                key={f.id}
                className={`cmp-foreign-row${foreignMenu?.folder.id === f.id ? " ctx" : ""}`}
                title={shownFolderPath(f.localPath, f.hostPath)}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setForeignMenu({ x: e.clientX, y: e.clientY, folder: f });
                }}
              >
                <FolderIcon size={20} />
                <span className="cmp-foreign-name">{f.name}</span>
                <SyncMark folder={f} inline />
                <span className={`cmp-state${f.state === "error" ? " error" : ""}`}>{folderSyncLine(f, t, isWindows)}</span>
                <span className="g-spacer" />
                <span className="cmp-foreign-from">{t("computers.syncedFrom", { name: f.sourceName || t("computers.unnamed") })}</span>
              </div>
            ))}
          </section>
        )}
      </div>
      </MyFilesSplitPane>

      <Marquee rect={sel.marquee} />
      {dragged && (
        <div className="mfv-dragghost" style={{ left: dragged.x + 14, top: dragged.y + 14 }} aria-hidden>
          <span className="mfv-dragicon">{thumbOf(dragged.items[0], 18)}</span>
          <span className="mfv-dragname">{dragged.items.length === 1 ? dragged.items[0].name : tn("myFilesView.selectedCount", dragged.items.length)}</span>
          {dragged.drop !== null && (
            <span className="mfv-dragop">
              {t(dragged.copy ? "myFilesPanes.copyTo" : "myFilesPanes.moveTo")} {dropName(dragged.drop)}
            </span>
          )}
        </div>
      )}
      {ownSync.dialogs}
      {foreignMenu && (
        <ContextMenu x={foreignMenu.x} y={foreignMenu.y} actions={heldActions(foreignMenu.folder, 17)} onClose={() => setForeignMenu(null)} />
      )}
      {emptyMenu && <ContextMenu x={emptyMenu.x} y={emptyMenu.y} actions={emptyActions} onClose={() => setEmptyMenu(null)} />}
      {splitAt && <ContextMenu x={splitAt.x} y={splitAt.y} align="end" actions={splitActions} onClose={() => setSplitAt(null)} />}
      {menu && mEntries.length > 0 && (
        <ContextMenu x={menu.x} y={menu.y} actions={menuActions} onClose={() => setMenu(null)} />
      )}
      {sortAt && <ContextMenu x={sortAt.x} y={sortAt.y} align="end" actions={sortActions} onClose={() => setSortAt(null)} />}
      {filterAt && <ContextMenu x={filterAt.x} y={filterAt.y} align="end" actions={filterActions} onClose={() => setFilterAt(null)} />}
      {naming && (
        <NameDialog
          title={t(naming.kind === "new" ? "myFilesView.newFolder" : "myFilesView.rename")}
          confirmLabel={t(naming.kind === "new" ? "myFilesView.create" : "myFilesView.rename")}
          initial={naming.kind === "rename" ? naming.entry.name : ""}
          placeholder={t(namePlaceholderKey(naming))}
          busy={busy}
          onConfirm={submitName}
          onCancel={() => setNaming(null)}
        />
      )}
      {moving && (
        <MoveCopyDialog
          t={t}
          tn={tn}
          mode={moving.mode}
          count={moving.entries.length}
          itemName={moving.entries.length === 1 ? moving.entries[0].name : undefined}
          limits={{
            blocked: new Set(moving.entries.filter((e) => e.kind === "folder").map((e) => e.uid)),
            currentParent:
              moving.mode === "move" && pickerTop && listing
                ? listing.path.length <= 2 ? PICKER_ROOT : driveFolder
                : moving.mode === "move" && !inOfflineView && !sharedHere && listing ? (listing.path.length <= 1 ? PICKER_ROOT : listing.folderUid) : undefined,
          }}
          root={pickerTop ?? undefined}
          loadFolders={loadPickerFrom}
          createFolder={(parentUid, name) => myFilesApi.createFolder(parentUid ?? pickerTop?.uid, name)}
          onConfirm={async ({ uid }) => {
            await moveInto(moving.mode, moving.entries.map((e) => e.uid), uid ?? pickerTop?.uid);
            setMoving(null);
          }}
          onCancel={() => setMoving(null)}
        />
      )}
      {sharing && (
        <ShareDialog
          nodeUid={sharing.uid}
          name={sharing.name}
          kind={sharing.kind === "folder" ? "folder" : "file"}
          mediaType={sharing.mediaType}
          onClose={() => setSharing(null)}
          onChanged={refresh}
        />
      )}
      {discarding && (
        <Confirm
          title={t("myFilesView.pendingDiscardTitle")}
          message={t("myFilesView.pendingDiscardBody", { name: discarding.name })}
          confirmLabel={t("myFilesView.pendingDiscard")}
          altLabel={t("myFilesView.pendingSaveFirst")}
          onAlt={() => void saveThenDiscard(discarding)}
          danger
          irreversible
          onCancel={() => setDiscarding(null)}
          onConfirm={() => discardNow(discarding)}
        />
      )}
      {confirmTrash && (
        <Confirm
          title={t("myFilesView.trashTitle")}
          message={tn("myFilesView.trashMessage", confirmTrash.length)}
          confirmLabel={t("selection.trash")}
          danger
          onCancel={() => setConfirmTrash(null)}
          onConfirm={() => trash(confirmTrash)}
        />
      )}
      {toPhotos && (
        <MyFilesToPhotos
          uids={toPhotos.uids}
          move={toPhotos.move}
          thumbs={thumbs}
          observe={observe}
          onCancel={() => setToPhotos(null)}
          onStart={(chosen, move) => {
            setToPhotos(null);
            sel.settleAfter(toPhotos.uids);
            onImport(chosen, move);
          }}
        />
      )}
      {toAlbum && (
        <AlbumPicker
          count={toAlbum.length}
          busy={busy}
          onCancel={() => setToAlbum(null)}
          onPick={(uid, name) => copyToAlbum(toAlbum, uid, name)}
        />
      )}
      {doc !== null && docs.length > 0 && (
        <LightboxDocument
          source={{
            items: docs,
            index: viewerIndex(docs, doc),
            onIndex: (i) => setDoc({ uid: docs[i].uid, at: i }),
            onClose: () => {
              setDoc(null);
              setViewVersion(null);
            },
            onDownload: (entry) => void download([entry]),
            onRename: renameShown,
            onTrash: async (entry) => (await sendToTrash([entry])).has(entry.uid),
            onSaved: savedShown,
            version: versionOf(doc.uid),
            onVersion: (entry, version) => setViewVersion(version ? { uid: entry.uid, version } : null),
            onRestored: restoredShown,
          }}
        />
      )}
      {versionsOf && (
        <VersionDialog
          entry={currentEntry(versionsOf, shown)}
          onClose={() => setVersionsOf(null)}
          onOpen={(version) => openVersion(versionsOf, version)}
          onRestored={(revisionUid) => restoredShown(versionsOf, revisionUid)}
          onNote={() => {}}
        />
      )}
      {preview !== null && media.length > 0 && (
        <Lightbox
          myFile={{
            items: media,
            siblings: view?.items,
            index: viewerIndex(media, preview),
            thumbs,
            missing,
            wantThumbs: want,
            onIndex: (i) => setPreview({ uid: media[i].uid, at: i }),
            onClose: () => {
              setPreview(null);
              setViewVersion(null);
            },
            onDownload: (entry) => void download([entry]),
            onRename: renameShown,
            onTrash: async (entry) => (await sendToTrash([entry])).has(entry.uid),
            onToPhotos: (entry, move) => {
              setPreview(null);
              setToPhotos({ uids: [entry.uid], move });
            },
            onEdited: (entry, saved) => {
              savedShown(entry, saved);
              renew(entry.uid);
            },
            offline,
            onAdded: refresh,
            version: versionOf(preview.uid),
            onVersion: (entry, version) => setViewVersion(version ? { uid: entry.uid, version } : null),
            onRestored: restoredShown,
          }}
        />
      )}
    </div>
  );
}
