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

import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { rpc } from "../lib/rpc";
import { thumbKnownMissing, thumbMissed } from "../lib/thumbStore";
import { useThumbnails } from "../hooks/useThumbnails";
import { useMyFilesThumbs } from "../hooks/useMyFilesThumbs";
import { PhotoGrid, PhotoGridSkeleton } from "../components/PhotoGrid";
import { VirtualSections } from "../components/VirtualSections";
import { Marquee, SelectionBar, useSelection } from "../hooks/useSelection";
import { Confirm } from "../components/Confirm";
import { SelectDot } from "../components/SelectDot";
import { ContextMenu, type MenuAction, type MenuAt } from "../components/ContextMenu";
import { contextTarget, menuPoint } from "../lib/contextTarget";
import {
  AppsIcon,
  ChevronDownIcon,
  FileTypeIcon,
  FilterIcon,
  FolderIcon,
  ListIcon,
  RefreshIcon,
  SortIcon,
  TrashIcon,
} from "../components/icons";
import { fileIconOf, fileTypeLabel } from "../lib/filePreview";
import { formatBytes, locale } from "../lib/format";
import { locationPath } from "../lib/myFilesLocation";
import {
  TRASH_FILTER_LABELS,
  TRASH_SORT_KEYS,
  TRASH_SORT_LABELS,
  isContainer,
  shownTrash,
  trashFiltersFor,
  type TrashFilter,
  type TrashPrefs,
  type TrashSortKey,
} from "../lib/trashView";
import "../styles/MyFiles.css";
import { useT, useTn } from "../lib/i18n";
import { dropPreview } from "../lib/previewStore";

export type TrashItem = {
  uid: string;
  name: string;
  type: string;
  mediaType: string | null;
  captureTime: number;
  tags: number[];
  /** Bytes of a file; 0 for a folder or an album. */
  size?: number;
  /** For an item of a computer: the computer's name, then the folders it was in. */
  origin?: string[];
  /** False when Drive holds no thumbnail for it, which is then never asked for. */
  thumb?: boolean | null;
};

/**
 * The trash, served by the SDK (`iterateTrashedNodeUids` + `iterateNodes`).
 *
 * Restore is the ordinary action here, so a click selects rather than opens: what
 * is highlighted is exactly what the buttons act on. Deleting for good is the one
 * thing neither the app nor Proton can undo, so it is the only action in the app
 * behind a confirmation that names the finality outright.
 *
 * Names are always shown. Thumbnails are fetched the same way every other grid
 * fetches them, and a node that will not yield one still reads as itself rather
 * than as a blank tile.
 */
/** What an action works on: the standing selection, or one node a menu was opened on outside it. */
type Acting = string[] | "selection";

export function Trash({
  cellSize,
  reloadKey,
  initial,
  onListed,
  onRestored,
  onData,
  onFilesData,
  initialFiles,
  myFiles = false,
  prefs,
  onPrefs,
  toolsSlot,
  bandStart,
}: {
  cellSize: number;
  /** Bumped from above after an empty, so the view refetches. */
  reloadKey: number;
  /** What the shell warmed, for the first paint only; the read below still runs. */
  initial?: TrashItem[] | null;
  /** What the view lists (null while loading), which Empty trash destroys, and how many of them the filter shows. */
  onListed?: (uids: string[] | null, shown: number) => void;
  /** A restored photo is back in the timeline, so the shell reloads its data. */
  onRestored?: () => void;
  /** The fresh read, so the shell's snapshot keeps up with this view. */
  onData?: (rows: TrashItem[]) => void;
  /** My files is on: what was trashed out of it is listed too, in a section of its own. */
  myFiles?: boolean;
  /** What the shell warmed of the trash of My files, for the first paint only. */
  initialFiles?: TrashItem[] | null;
  /** The fresh read of the trash of My files, so the shell's snapshot keeps up with it. */
  onFilesData?: (rows: TrashItem[]) => void;
  /** How the page sorts, filters and draws, and where its tools go in the page head. */
  prefs: TrashPrefs;
  onPrefs: (prefs: TrashPrefs) => void;
  toolsSlot?: HTMLElement | null;
  /** Filled with this page's band start, which the shell hands every press on its scroll area, empty space included. */
  bandStart?: { current: ((e: React.MouseEvent) => void) | null };
}) {
  const t = useT();
  const tn = useTn();
  const [items, setItems] = useState<TrashItem[]>(initial ?? []);
  /** What was trashed out of My files, kept apart from the photos: its uids never reach a Photos call's own lists. */
  const [fileItems, setFileItems] = useState<TrashItem[]>(myFiles ? (initialFiles ?? []) : []);
  // Warmed means there is something to show, so the shimmer is not the first thing
  // the user sees. The read still goes out and still replaces this.
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<Acting | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuAt<string> | null>(null);
  const [toolMenu, setToolMenu] = useState<{ x: number; y: number; which: "sort" | "filter" } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const sel = useSelection(gridRef, true, undefined, (uid, at) => setMenu({ ...at, target: uid }));
  useEffect(() => {
    if (!bandStart) return;
    bandStart.current = sel.containerProps.onMouseDown;
    return () => {
      bandStart.current = null;
    };
  });
  // Whether restore or delete is still working, so the bar can stand down instead of
  // taking a second click on work already in flight. The ref is what actually bars it:
  // the right-click menu offers the same two and does not wait for a render to know.
  const [selectionBusy, setSelectionBusy] = useState(false);
  const selectionRunning = useRef(false);

  /** Runs one selection action, holding the bar down for as long as it takes. */
  const runSelection = useCallback(async (action: () => Promise<void>) => {
    if (selectionRunning.current) return;
    selectionRunning.current = true;
    setSelectionBusy(true);
    try {
      await action();
    } finally {
      selectionRunning.current = false;
      setSelectionBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  // Always re-reads on arrival, warmed or not: what the shell handed over is a
  // first paint, never the answer.
  useEffect(() => {
    let cancelled = false;
    setError("");
    // Both asked at once, the photos first: the host answers one call at a time, and each list
    // is drawn as soon as its own answer comes.
    const photos = rpc<TrashItem[]>("listTrashed").then(
      (list) => {
        if (cancelled) return;
        setItems(list);
        onData?.(list);
        sel.clear();
      },
      (e) => {
        if (!cancelled) setError(String(e));
      },
    );
    const files = myFiles
      ? rpc<TrashItem[]>("myFilesTrashed").then(
          (list) => {
            if (cancelled) return;
            setFileItems(list);
            onFilesData?.(list);
          },
          (e) => {
            if (!cancelled) setError(String(e));
          },
        )
      : Promise.resolve(setFileItems([]));
    void Promise.all([photos, files]).then(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey, myFiles]);

  const { sort, filter, layout } = prefs;
  const photoUids = useMemo(() => items.map((i) => i.uid), [items]);
  const fileUids = useMemo(() => new Set(fileItems.map((i) => i.uid)), [fileItems]);
  /** Everything listed, whatever the filter: what the count and Empty trash go by. */
  const uids = useMemo(() => [...fileItems.map((i) => i.uid), ...photoUids], [photoUids, fileItems]);
  const filters = useMemo(() => {
    const offered = trashFiltersFor([...fileItems, ...items]);
    return offered.includes(filter) ? offered : [...offered, filter];
  }, [fileItems, items, filter]);
  const shownFiles = useMemo(() => shownTrash(fileItems, filter, sort), [fileItems, filter, sort]);
  const shownPhotos = useMemo(() => shownTrash(items, filter, sort), [items, filter, sort]);
  const shownUids = useMemo(() => [...shownFiles, ...shownPhotos].map((i) => i.uid), [shownFiles, shownPhotos]);

  const sections = useMemo(
    () =>
      [
        { key: "files", items: shownFiles },
        { key: "trash", items: shownPhotos },
      ].filter((s) => s.items.length > 0),
    [shownFiles, shownPhotos],
  );

  const setPrefs = (next: Partial<TrashPrefs>) => {
    // What a filter hides cannot stay chosen: the actions would reach items not on screen.
    if (next.filter !== undefined && next.filter !== filter) sel.clear();
    onPrefs({ ...prefs, ...next });
  };

  // Report what is listed up to the top bar (null while loading), which owns the
  // count badge and the empty-trash button.
  useEffect(() => {
    onListed?.(loading ? null : uids, shownUids.length);
  }, [loading, uids, shownUids.length, onListed]);
  const thumbedUids = useMemo(() => items.filter((i) => i.thumb !== false).map((i) => i.uid), [items]);
  const photoThumbs = useThumbnails(thumbedUids);
  const fileThumbs = useMyFilesThumbs();
  const { want } = fileThumbs;
  useEffect(() => {
    want(fileItems.filter((i) => /^(image|video)\//.test(i.mediaType ?? "")).map((i) => i.uid));
  }, [fileItems, want]);
  const thumbs = useMemo(() => ({ ...photoThumbs, ...fileThumbs.thumbs }), [photoThumbs, fileThumbs.thumbs]);
  /** Draws the rows again once a row's picture turned out to be missing, so it shows its icon. */
  const [, noteMissed] = useReducer((n: number) => n + 1, 0);

  // A My files item with no picture of its own shows its type's icon and its name instead.
  const fileFaces = useMemo(
    () => new Map(fileItems.filter((i) => !/^(image|video)\//.test(i.mediaType ?? "")).map((i) => [i.uid, i])),
    [fileItems],
  );

  // A trashed album is restorable like anything else here, so it is listed and
  // badged rather than hidden. Resolved once: the overlay runs per tile.
  const albumUids = useMemo(
    () => new Set(items.filter((i) => i.type === "album").map((i) => i.uid)),
    [items],
  );

  /** Drop the nodes an action succeeded on, and say how it went. */
  function applyResults(results: { uid: string; ok: boolean }[], doneKey: string, acting: Acting) {
    const gone = new Set(results.filter((r) => r.ok).map((r) => r.uid));
    gone.forEach(dropPreview);
    setItems((prev) => prev.filter((i) => !gone.has(i.uid)));
    setFileItems((prev) => prev.filter((i) => !gone.has(i.uid)));
    if (acting === "selection") sel.clear();
    const failed = results.length - gone.size;
    setToast(
      failed > 0
        ? t("trash.partial", { ok: gone.size, failed })
        : tn(doneKey, gone.size),
    );
    return gone.size;
  }

  async function restoreSelected(acting: Acting = "selection") {
    const picked = uidsOf(acting);
    if (picked.length === 0) return;
    try {
      const results = await rpc<{ uid: string; ok: boolean }[]>("restorePhotos", { uids: picked });
      if (applyResults(results, "trash.restored", acting) > 0) onRestored?.();
    } catch (e) {
      setError(String(e));
    }
  }

  async function deleteSelectedForever(acting: Acting) {
    const picked = uidsOf(acting);
    if (picked.length === 0) return;
    try {
      const results = await rpc<{ uid: string; ok: boolean }[]>("deletePhotosForever", {
        uids: picked,
      });
      applyResults(results, "trash.deleted", acting);
    } catch (e) {
      setError(String(e));
    }
  }

  sel.order.current = shownUids;

  /** Nothing opens from the trash: a click selects, so the actions stay honest. */
  function onCellClick(uid: string, e?: { shiftKey: boolean }) {
    if (sel.wasDragging()) return;
    sel.toggle(uid, e);
  }

  function onCellContext(uid: string, e: React.MouseEvent) {
    setMenu({ ...menuPoint(e, (e.currentTarget as HTMLElement | null)?.getBoundingClientRect()), target: uid });
  }
  const uidsOf = (acting: Acting) => (acting === "selection" ? [...sel.selected] : acting);
  const menuTarget = menu ? contextTarget(sel.selected, menu.target) : null;
  const acting: Acting = !menuTarget || menuTarget.fromSelection ? "selection" : menuTarget.uids;

  // The two things the trash is for. Deleting for good keeps the confirmation
  // that names the finality, because the menu is a shorter way to reach it, not
  // a way around it.
  const actions: MenuAction[] = menu
    ? [
        {
          key: "restore",
          label: t("selection.restore"),
          icon: <RefreshIcon />,
          onSelect: () => void runSelection(() => restoreSelected(acting)),
        },
        {
          key: "delete",
          label: t("selection.deleteForever"),
          icon: <TrashIcon />,
          separator: true,
          danger: true,
          onSelect: () => setConfirmDelete(acting),
        },
      ]
    : [];

  const toolActions: MenuAction[] =
    toolMenu?.which === "sort"
      ? [
          ...TRASH_SORT_KEYS.map((by) => ({
            key: by,
            label: t(TRASH_SORT_LABELS[by]),
            checked: sort.by === by,
            onSelect: () => setPrefs({ sort: { ...sort, by } }),
          })),
          {
            key: "asc",
            label: t("myFilesView.ascending"),
            separator: true,
            checked: sort.asc,
            onSelect: () => setPrefs({ sort: { ...sort, asc: true } }),
          },
          { key: "desc", label: t("myFilesView.descending"), checked: !sort.asc, onSelect: () => setPrefs({ sort: { ...sort, asc: false } }) },
        ]
      : filters.map((f: TrashFilter) => ({
          key: f,
          label: t(TRASH_FILTER_LABELS[f]),
          checked: filter === f,
          onSelect: () => setPrefs({ filter: f }),
        }));
  const openTool = (which: "sort" | "filter") => (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setToolMenu({ x: r.right, y: r.bottom + 6, which });
  };
  const tools = (
    <>
      <button className="g-tool" onClick={openTool("sort")} title={t("sort.title")} aria-expanded={toolMenu?.which === "sort"}>
        <SortIcon size={18} />
        <ChevronDownIcon size={15} />
      </button>
      {filters.length > 1 && (
        <button
          className={`g-tool${filter !== "all" || toolMenu?.which === "filter" ? " on" : ""}`}
          onClick={openTool("filter")}
          title={t("filter.title")}
          aria-expanded={toolMenu?.which === "filter"}
        >
          <FilterIcon size={16} />
          <ChevronDownIcon size={15} />
        </button>
      )}
      <div className="mfv-seg" role="group">
        <button
          className={layout === "grid" ? "on" : ""}
          aria-pressed={layout === "grid"}
          title={t("myFilesView.grid")}
          aria-label={t("myFilesView.grid")}
          onClick={() => setPrefs({ layout: "grid" })}
        >
          <AppsIcon size={16} />
        </button>
        <button
          className={layout === "list" ? "on" : ""}
          aria-pressed={layout === "list"}
          title={t("myFilesView.list")}
          aria-label={t("myFilesView.list")}
          onClick={() => setPrefs({ layout: "list" })}
        >
          <ListIcon size={16} />
        </button>
      </div>
    </>
  );

  const sortByColumn = (by: TrashSortKey) =>
    setPrefs({ sort: sort.by === by ? { ...sort, asc: !sort.asc } : { by, asc: by !== "date" } });
  const sectionHead = (key: string, count: number) =>
    fileItems.length > 0 ? (
      <div className="g-monthhdr">
        <span className="g-monthtitle">{t(key === "files" ? "myFilesView.title" : "nav.photos")}</span>
        <span className="g-monthcount">{key === "files" ? tn("myFilesView.selectedCount", count) : tn("common.photoCount", count)}</span>
      </div>
    ) : null;
  const typeOfRow = (item: TrashItem) =>
    item.type === "folder" ? t("myFilesView.folder") : item.type === "album" ? t("shared.album") : fileTypeLabel({ name: item.name, mediaType: item.mediaType ?? undefined }, t);
  const rowOf = (item: TrashItem) => {
    const chosen = sel.selected.has(item.uid);
    const thumb = thumbs[item.uid];
    return (
      <div
        key={item.uid}
        role="row"
        tabIndex={0}
        data-uid={item.uid}
        className={`mfv-row${chosen ? " sel" : ""}${menuTarget?.outlined === item.uid ? " ctx" : ""}`}
        onClick={(e) => onCellClick(item.uid, e)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onCellContext(item.uid, e);
        }}
      >
        <span className="mfv-cell nm">
          <span className="mfv-th">
            {thumb && !fileFaces.has(item.uid) && !thumbKnownMissing(thumb) ? (
              <img
                src={thumb}
                alt=""
                draggable={false}
                data-ok="1"
                onError={() => {
                  if (thumb.startsWith("http")) thumbMissed(thumb);
                  noteMissed();
                }}
              />
            ) : (
              <RowIcon item={item} />
            )}
            <SelectDot
              checked={chosen}
              title={t(chosen ? "grid.deselect" : "grid.select")}
              onClick={(e) => {
                e.stopPropagation();
                sel.toggle(item.uid, e);
              }}
            />
          </span>
          <span className="mfv-name">{item.name}</span>
          {item.origin && (
            <span className="mfv-name" style={{ fontWeight: 400, color: "var(--fg-mute)" }}>
              {locationPath(
                item.origin.map((name) => ({ name })),
                { label: t("computers.title"), device: { unnamed: t("computers.unnamed") } },
              )}
            </span>
          )}
        </span>
        <span className="mfv-cell">{dateOf(item.captureTime)}</span>
        <span className="mfv-cell">{isContainer(item) ? "\u2014" : formatBytes(item.size ?? null)}</span>
        <span className="mfv-cell">{typeOfRow(item)}</span>
      </div>
    );
  };

  const selectedUids = [...sel.selected];
  const itemsSelected = selectedUids.some((uid) => fileUids.has(uid) || albumUids.has(uid));
  const videoUids = new Set(items.filter((i) => i.mediaType?.startsWith("video/")).map((i) => i.uid));
  const selectedVideos = itemsSelected ? 0 : selectedUids.filter((uid) => videoUids.has(uid)).length;

  return (
    <div ref={gridRef} {...(bandStart ? {} : sel.containerProps)}>
      {toolsSlot &&
        createPortal(
          // A press here is not one on the grid: React carries it up the portal to the marquee.
          <div className="g-tools" onMouseDown={(e) => e.stopPropagation()}>
            {tools}
          </div>,
          toolsSlot,
        )}
      {error && <div className="g-error">{error}</div>}

      {loading && items.length === 0 && <PhotoGridSkeleton count={18} cellSize={cellSize} />}

      {!loading && uids.length === 0 && !error && (
        <div className="g-empty">
          <p className="g-empty-title">{t("trash.emptyTitle")}</p>
          <p className="g-empty-sub">{t(myFiles ? "trash.emptySubFiles" : "trash.emptySub")}</p>
        </div>
      )}

      {uids.length > 0 && shownUids.length === 0 && (
        <div className="g-empty">
          <p className="g-empty-title">{t("photos.noMatches")}</p>
        </div>
      )}

      {layout === "list" && shownUids.length > 0 && (
        <div className="mfv-list" role="grid">
          <div className="mfv-row head" role="row">
            {TRASH_SORT_KEYS.map((by) => (
              <button
                key={by}
                className={`mfv-col${sort.by === by && sort.asc ? " asc" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  sortByColumn(by);
                }}
              >
                {t(TRASH_SORT_LABELS[by])}
                {sort.by === by && <ChevronDownIcon size={14} />}
              </button>
            ))}
          </div>
          {sections.map((s) => (
            <Fragment key={s.key}>
              {sectionHead(s.key, s.items.length)}
              {s.items.map(rowOf)}
            </Fragment>
          ))}
        </div>
      )}

      {layout === "grid" && shownUids.length > 0 && (
        <VirtualSections
          sections={sections}
          cellSize={cellSize}
          header={fileItems.length > 0 ? (s) => sectionHead(s.key, s.items.length) : undefined}
          grid={(_, items) => (
            <PhotoGrid
              items={items}
              thumbs={thumbs}
              cellSize={cellSize}
              selected={sel.selected}
              outlined={menuTarget?.outlined}
              onToggle={sel.toggle}
              onOpen={onCellClick}
              onContext={onCellContext}
              cellClass={(uid) => (fileFaces.has(uid) ? "g-facecell" : "")}
              showName
              renderOverlay={(item) =>
                fileFaces.has(item.uid) ? (
                  <FileFace item={fileFaces.get(item.uid)!} />
                ) : albumUids.has(item.uid) ? (
                  <div className="g-shared-badges">
                    <span className="g-badge" title={t("shared.album")}>
                      ▤
                    </span>
                  </div>
                ) : null
              }
            />
          )}
        />
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} actions={actions} onClose={() => setMenu(null)} />
      )}
      {toolMenu && <ContextMenu x={toolMenu.x} y={toolMenu.y} actions={toolActions} onClose={() => setToolMenu(null)} />}

      <Marquee rect={sel.marquee} />
      <SelectionBar
        count={sel.selected.size}
        countKey={itemsSelected ? "myFilesView.selectedCount" : "common.photoCount"}
        videoCount={selectedVideos}
        busy={selectionBusy}
        onCancel={sel.clear}
        onRestore={() => void runSelection(restoreSelected)}
        onDeleteForever={() => setConfirmDelete("selection")}
      />

      {confirmDelete && (
        <Confirm
          title={t("confirm.deleteTitle")}
          message={tn(
            uidsOf(confirmDelete).some((uid) => fileUids.has(uid)) ? "confirm.deleteItemCount" : "confirm.deleteCount",
            uidsOf(confirmDelete).length,
          )}
          confirmLabel={t("confirm.deleteConfirm")}
          danger
          irreversible
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            setConfirmDelete(null);
            void runSelection(() => deleteSelectedForever(confirmDelete));
          }}
        />
      )}

      {toast && <div className="g-toast">{toast}</div>}
    </div>
  );
}

const dateOf = (ms: number) =>
  ms ? new Date(ms).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" }) : "\u2014";

function RowIcon({ item }: { item: TrashItem }) {
  const kind = isContainer(item) ? null : fileIconOf({ name: item.name, mediaType: item.mediaType ?? undefined });
  return <span className={`mfv-ico ${kind ?? "folder"}`}>{kind ? <FileTypeIcon kind={kind} size={18} /> : <FolderIcon size={18} />}</span>;
}

function FileFace({ item }: { item: TrashItem }) {
  const kind = item.type === "folder" ? null : fileIconOf({ name: item.name, mediaType: item.mediaType ?? undefined });
  return (
    <div className="g-fileface">
      <span className={`mfv-ico ${kind ?? "folder"}`}>{kind ? <FileTypeIcon kind={kind} size={40} /> : <FolderIcon size={40} />}</span>
      <span className="g-fileface-name">{item.name}</span>
    </div>
  );
}
