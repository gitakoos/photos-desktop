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
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  CalendarIcon,
  CompressIcon,
  CollageIcon,
  GifIcon,
  PlaceIcon,
  CallMergeIcon,
  CloseIcon,
  DeleteForeverIcon,
  DownloadIcon,
  ZipIcon,
  ImageIcon,
  LabelIcon,
  LibraryAddIcon,
  LibraryRemoveIcon,
  MoreHorizIcon,
  OfflinePinIcon,
  PersonRemoveIcon,
  RefreshIcon,
  ShareIcon,
  SweepIcon,
  TrashIcon,
  VisibilityIcon,
  VisibilityOffIcon,
} from "../components/icons";
import { createPortal } from "react-dom";
import { actedOnSelection, isMenuKey, menuPoint } from "../lib/contextTarget";
import { ContextMenu, type MenuAction } from "../components/ContextMenu";
import { useActionFit } from "./useActionFit";
import { inBarOrder, type SelectionBarKey } from "../lib/selectionBarOrder";
import { useT, useTn } from "../lib/i18n";
import { joinPhotoVideoCounts } from "../lib/format";
import { clampRect, selectionKeyAction, takesTyping, type Box } from "../lib/selectionInput";

export type MarqueeRect = { x1: number; y1: number; x2: number; y2: number };

const DRAG_THRESHOLD_PX = 5;

/** Any open dialog or panel, which owns the keyboard while it is up. */
const DIALOG_SELECTOR =
  ".cf-backdrop, .up-page, .st-backdrop, .lbx, .ap-veil";
/** Everything over a grid that answers the selection keys itself: dialogs, menus, viewers, pages. */
const KEY_OWNER_SELECTOR = `${DIALOG_SELECTOR}, .cm, .st-page`;

/** Auto-scroll speed, in px per frame, from the moment the pointer clears the edge
 *  to the point where pulling further adds nothing. */
const AUTOSCROLL_MIN_PX = 4;
const AUTOSCROLL_MAX_PX = 28;
/** How far past the edge the pointer has to go for the scroll to reach full speed. */
const AUTOSCROLL_RAMP_PX = 120;

/** How fast to scroll for a pointer `over` px past the edge. */
function autoScrollSpeed(over: number): number {
  const ramp = Math.min(over / AUTOSCROLL_RAMP_PX, 1);
  return AUTOSCROLL_MIN_PX + (AUTOSCROLL_MAX_PX - AUTOSCROLL_MIN_PX) * ramp;
}

/**
 * The nearest thing that actually scrolls: the container itself, or an ancestor.
 * Photos binds this hook to the scroll area; Albums and the trash bind it to a
 * plain div inside that area, so the scroller has to be looked up rather than
 * assumed to be the element the hook was handed.
 */
function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

/** The visible box the band is drawn in: the nearest scroll area, scrollbar left out, whether or not it scrolls yet. */
function clipOf(el: HTMLElement | null): Box | null {
  let clip: HTMLElement | null = el;
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if (oy === "auto" || oy === "scroll") {
      clip = n;
      break;
    }
  }
  if (!clip) return null;
  const r = clip.getBoundingClientRect();
  const x1 = r.left + clip.clientLeft;
  const y1 = r.top + clip.clientTop;
  return { x1, y1, x2: x1 + clip.clientWidth, y2: y1 + clip.clientHeight };
}

type Drag = {
  /** The press point, in client space. Only the threshold and the band's x use it. */
  x: number;
  y: number;
  /**
   * The press point pinned to the content rather than to the window, so a band
   * that scrolls keeps growing from the photo it started on instead of dragging
   * its own origin along. Client-space y is this minus the live `scrollTop`.
   */
  contentY: number;
  active: boolean;
  base: Set<string>;
  scroller: HTMLElement | null;
  /** Where the band may be drawn; the selection itself still reaches past it while the view auto-scrolls. */
  clip: Box | null;
  /**
   * Every cell's box, measured once when the band starts and pinned to the
   * content the same way `contentY` is. Measuring them per frame instead meant a
   * layout read for every photo in the library on every mouse move and every
   * auto-scrolled frame, which is what made a band over a large library crawl.
   */
  cells: { uid: string; left: number; right: number; top: number; bottom: number }[] | null;
  /** How many tiles were in the document when `cells` was last brought up to date. */
  seen: number;
};

/**
 * Rubber-band selection over anything in `containerRef` carrying `data-uid`.
 *
 * Sweeping a cell flips it against the selection the drag started from, so
 * dragging back across an already selected photo clears it, as on Android. A
 * press that never moves stays a plain click, so cells can still be opened.
 *
 * Dragging past the top or bottom edge scrolls the view and keeps extending the
 * band, the way File Explorer does, faster the further past the edge the pointer
 * goes. The move and release are watched on the window, so the drag survives the
 * pointer leaving the grid. Ending it there would stop the band at the edge.
 *
 * Shift+click selects every photo between the last one picked and this one, and Ctrl+A
 * selects them all, the way File Explorer does. Both read the photos in the order they
 * are on screen from `order`, which the view fills; an empty one turns both off, which
 * is how a view that is mounted but not showing stays out of the way.
 *
 * Shared by every grid in the app: Photos, Albums, Shared.
 */
export function useSelection(
  containerRef: RefObject<HTMLElement | null>,
  keysEnabled = true,
  onTrash?: () => void,
  /** The menu key or Shift+F10 over a selection: its first photo on screen, and where its menu opens. */
  onMenuKey?: (uid: string, at: { x: number; y: number }) => void,
) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const pressedEmptyRef = useRef(false);
  const dragRef = useRef<Drag | null>(null);
  const draggedRef = useRef(false);
  /** The last pointer position, so a frame with a still pointer can re-test the band. */
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const rafRef = useRef<number | null>(null);
  // A drag is armed here rather than tracked in a ref, so React's own cleanup is
  // what detaches the window listeners and cancels the frame. Unmounting mid-drag
  // then cannot leave either behind.
  const [dragging, setDragging] = useState(false);

  /** The view's photos in screen order, for Shift+click ranges and Ctrl+A. */
  const order = useRef<string[]>([]);
  /** The photo a Shift+click range starts from: the last one picked. */
  const anchorRef = useRef<string | null>(null);

  const clear = useCallback(() => {
    anchorRef.current = null;
    setSelected(new Set());
  }, []);

  const toggle = useCallback((uid: string, e?: { shiftKey?: boolean }) => {
    const list = order.current;
    const from = e?.shiftKey && anchorRef.current ? list.indexOf(anchorRef.current) : -1;
    const to = list.indexOf(uid);
    anchorRef.current = uid;
    if (from >= 0 && to >= 0) {
      const [lo, hi] = from < to ? [from, to] : [to, from];
      setSelected((prev) => {
        const next = new Set(prev);
        for (let i = lo; i <= hi; i++) next.add(list[i]);
        return next;
      });
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }, []);

  const selectedCount = useRef(0);
  selectedCount.current = selected.size;
  const trashRef = useRef(onTrash);
  trashRef.current = onTrash;
  const menuKeyRef = useRef(onMenuKey);
  menuKeyRef.current = onMenuKey;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  /** After an action: the selection goes only if the action worked on it. */
  const settleAfter = useCallback(
    (uids: readonly string[]) => {
      if (actedOnSelection(selectedRef.current, uids)) clear();
    },
    [clear],
  );

  // Escape lets the selection go, Ctrl+A selects the whole view and Delete trashes, wherever the
  // focus sits short of a text field. Caught on the way down, so no element on the way can keep it.
  useEffect(() => {
    if (!keysEnabled) return;
    function onKey(e: KeyboardEvent) {
      if (isMenuKey(e) && menuKeyRef.current && selectedRef.current.size > 0) {
        if (takesTyping(document.activeElement as HTMLElement | null) || document.querySelector(KEY_OWNER_SELECTOR)) return;
        const uid = order.current.find((u) => selectedRef.current.has(u)) ?? [...selectedRef.current][0];
        const cell = containerRef.current?.querySelector(`[data-uid="${CSS.escape(uid)}"]`);
        const box = cell?.getBoundingClientRect() ?? containerRef.current?.getBoundingClientRect();
        e.preventDefault();
        menuKeyRef.current(uid, menuPoint({ clientX: 0, clientY: 0, button: 0, ctrlKey: false }, box));
        return;
      }
      const action = selectionKeyAction(
        { key: e.key, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey },
        {
          typing: takesTyping(document.activeElement as HTMLElement | null),
          blocked: !!document.querySelector(KEY_OWNER_SELECTOR),
          selected: selectedCount.current,
          selectable: order.current.length,
          canTrash: !!trashRef.current,
        },
      );
      if (!action) return;
      e.preventDefault();
      if (action === "clear") clear();
      else if (action === "selectAll") setSelected(new Set(order.current));
      else trashRef.current?.();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [keysEnabled, clear, containerRef]);

  /** Redraw the band and re-flip what it covers. Runs on a move and on every
   *  auto-scrolled frame, because scrolling moves the photos under a still pointer. */
  const applyDrag = useCallback(() => {
    const drag = dragRef.current;
    const p = pointerRef.current;
    if (!drag?.active || !p) return;

    const scrollTop = drag.scroller?.scrollTop ?? 0;
    const anchorY = drag.contentY - scrollTop;
    const rect: MarqueeRect = {
      x1: Math.min(drag.x, p.x),
      y1: Math.min(anchorY, p.y),
      x2: Math.max(drag.x, p.x),
      y2: Math.max(anchorY, p.y),
    };
    setMarquee(drag.clip ? clampRect(rect, drag.clip) : rect);

    // Measured on the first frame of the band rather than at the press, so a
    // press that turns out to be a plain click pays nothing. The timeline builds only the
    // months near the screen, so tiles keep appearing as the band scrolls: any not yet
    // measured are added as they come, and the ones already left behind keep their place.
    const nodes = containerRef.current?.querySelectorAll<HTMLElement>("[data-uid]");
    if (!drag.cells || (nodes && nodes.length !== drag.seen)) {
      const cells = drag.cells ?? [];
      const known = new Set(cells.map((c) => c.uid));
      nodes?.forEach((el) => {
        const uid = el.dataset.uid;
        if (!uid || known.has(uid)) return;
        const r = el.getBoundingClientRect();
        cells.push({
          uid,
          left: r.left,
          right: r.right,
          top: r.top + scrollTop,
          bottom: r.bottom + scrollTop,
        });
      });
      drag.cells = cells;
      drag.seen = nodes?.length ?? 0;
    }

    // Both sides in content space, so a band that auto-scrolls still lines up
    // with boxes measured before the scroll happened.
    const y1 = Math.min(drag.contentY, p.y + scrollTop);
    const y2 = Math.max(drag.contentY, p.y + scrollTop);
    const next = new Set(drag.base);
    for (const c of drag.cells) {
      if (!(c.left < rect.x2 && c.right > rect.x1 && c.top < y2 && c.bottom > y1)) continue;
      if (drag.base.has(c.uid)) next.delete(c.uid);
      else next.add(c.uid);
    }
    setSelected(next);
  }, [containerRef]);

  function onMouseDown(e: MouseEvent) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".g-seldot")) return; // the dot handles itself
    const scroller = scrollerOf(containerRef.current);
    dragRef.current = {
      x: e.clientX,
      y: e.clientY,
      contentY: e.clientY + (scroller?.scrollTop ?? 0),
      active: false,
      base: new Set(selected),
      scroller,
      clip: clipOf(containerRef.current),
      cells: null,
      seen: 0,
    };
    pointerRef.current = { x: e.clientX, y: e.clientY };
    draggedRef.current = false;
    pressedEmptyRef.current = pressedEmpty(e.target);
    setDragging(true);
  }

  useEffect(() => {
    if (!dragging) return;

    /** Scroll one step and re-test, for as long as the pointer stays past an edge. */
    function tick() {
      const drag = dragRef.current;
      const p = pointerRef.current;
      const el = drag?.scroller;
      if (!drag?.active || !p || !el) {
        rafRef.current = null;
        return;
      }
      const r = el.getBoundingClientRect();
      const above = r.top - p.y;
      const below = p.y - r.bottom;
      const dy = above > 0 ? -autoScrollSpeed(above) : below > 0 ? autoScrollSpeed(below) : 0;
      if (dy === 0) {
        rafRef.current = null; // back inside: a later move starts it again
        return;
      }
      const before = el.scrollTop;
      el.scrollTop = before + dy;
      // At either end there is nothing left to scroll, so the band has not moved
      // and there is nothing to re-test; the frames keep coming so that letting go
      // is what stops this, not running out of photos.
      if (el.scrollTop !== before) applyDrag();
      rafRef.current = requestAnimationFrame(tick);
    }

    function onMove(e: globalThis.MouseEvent) {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.active) {
        if (
          Math.abs(e.clientX - drag.x) < DRAG_THRESHOLD_PX &&
          Math.abs(e.clientY - drag.y) < DRAG_THRESHOLD_PX
        ) {
          return;
        }
        drag.active = true;
        draggedRef.current = true;
      }
      pointerRef.current = { x: e.clientX, y: e.clientY };
      applyDrag();
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(tick);
    }

    function onUp() {
      if (!draggedRef.current && pressedEmptyRef.current) clear();
      pressedEmptyRef.current = false;
      dragRef.current = null;
      pointerRef.current = null;
      setMarquee(null);
      setDragging(false);
      // Swallow the click a drag emits, then re-arm for the next real click.
      if (draggedRef.current) setTimeout(() => (draggedRef.current = false), 0);
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    // Releasing over another window never reaches us, so losing focus ends it too.
    window.addEventListener("blur", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [dragging, applyDrag, clear]);

  return {
    settleAfter,
    selected,
    setSelected,
    toggle,
    clear,
    order,
    marquee,
    wasDragging: () => draggedRef.current,
    containerProps: { onMouseDown },
  };
}

export function Marquee({ rect }: { rect: MarqueeRect | null }) {
  if (!rect) return null;
  return (
    <div
      className="g-marquee"
      style={{
        left: rect.x1,
        top: rect.y1,
        width: rect.x2 - rect.x1,
        height: rect.y2 - rect.y1,
      }}
    />
  );
}

/**
 * The selection bar every grid shares. Each action is opt-in, so a view offers
 * only what it can actually do: the timeline and albums trash, while the trash
 * restores. Deleting for good is the one action with no way back, so it sits
 * last, past a divider, well clear of where restore is about to be clicked.
 *
 * While one action is running the rest stand down with it. A large selection shows
 * nothing at all until its toast arrives, which reads as a click that missed and
 * invites a second one: the same photos downloaded twice, or trashed twice. Cancelling
 * the selection stays live throughout, because backing out is never the wrong answer.
 */
/** One action on the bar, in the one shape the row, the menu and the measuring share. */
export type BarAction = {
  key: string;
  labelKey: string;
  icon: ReactNode;
  onSelect: () => void;
  tone?: "primary" | "danger";
  /** Sits past a divider, apart from everything that can be taken back. */
  apart?: boolean;
  disabled?: boolean;
  /** Why it is disabled for now, shown in place of its name when the pointer rests on it. */
  reason?: string;
};

export function SelectionBar({
  count,
  busy,
  onCancel,
  onTrash,
  onDownload,
  onDownloadZip,
  onFreeUp,
  onOfflineAdd,
  onOfflineRemove,
  onRestore,
  onDeleteForever,
  onAddToAlbum,
  onShare,
  onLabels,
  onEditDate,
  onEditPlace,
  onCompress,
  onMakeGif,
  onMakeCollage,
  onRemoveFromAlbum,
  onRemoveFromPerson,
  onMergePeople,
  onRejectPeople,
  onSetCover,
  onHide,
  onUnhide,
  countKey = "common.photoCount",
  videoCount = 0,
}: {
  count: number;
  /** How many of the counted items are videos, so the count reads "9 photos, 1 video". */
  videoCount?: number;
  /** True while one of the actions below is still working. */
  busy?: boolean;
  onCancel: () => void;
  onTrash?: () => void;
  onDownload?: () => void;
  /** Saves the selection into one ZIP file, plain or with a password. */
  onDownloadZip?: () => void;
  onFreeUp?: () => void;
  /**
   * Keep the selection inside the app for offline use. A different place from
   * Download, which writes to the Explorer folder or to one the user picks, so the
   * two sit apart in the bar rather than reading as a pair.
   */
  onOfflineAdd?: () => void;
  onOfflineRemove?: () => void;
  onRestore?: () => void;
  onDeleteForever?: () => void;
  onAddToAlbum?: () => void;
  /** Adds people to the selected owned items without lowering existing access. */
  onShare?: () => void;
  /** Puts labels on the selection, or takes them off. */
  onLabels?: () => void;
  /** Opens the date editor for the selection. */
  onEditDate?: () => void;
  /** Opens the place editor for the selection. */
  onEditPlace?: () => void;
  /** Makes the selection smaller on Drive, each replaced by its lighter copy. */
  onCompress?: () => void;
  /** Turns the one selected video into a GIF. */
  onMakeGif?: () => void;
  /** Puts the two to nine selected photos into a collage. */
  onMakeCollage?: () => void;
  onRemoveFromAlbum?: () => void;
  /** Takes the selection away from the person whose photos these are. */
  onRemoveFromPerson?: () => void;
  /** People picked on the People page: put together, or left out as not a person. */
  onMergePeople?: () => void;
  onRejectPeople?: () => void;
  /** What the count names: photos, or people. */
  countKey?: string;
  /** A cover is one photo, so the caller passes this only when one is selected. */
  onSetCover?: () => void;
  /** Moves the selection into Hidden, or out of it on the Hidden page. */
  onHide?: () => void;
  onUnhide?: () => void;
}) {
  const tn = useTn();

  const actions = useMemo(() => {
    const list: (BarAction & { key: SelectionBarKey })[] = [];
    const add = (
      on: (() => void) | undefined,
      key: SelectionBarKey,
      icon: ReactNode,
      tone?: BarAction["tone"],
      apart?: boolean,
    ) => {
      if (on) list.push({ key, labelKey: `selection.${key}`, icon, onSelect: on, tone, apart });
    };
    add(onRestore, "restore", <RefreshIcon size={18} />, "primary");
    add(onUnhide, "unhide", <VisibilityIcon size={18} />, "primary");
    add(onAddToAlbum, "addToAlbum", <LibraryAddIcon size={18} />);
    add(onShare, "share", <ShareIcon size={18} />);
    add(onLabels, "labels", <LabelIcon size={18} />);
    add(onEditDate, "editDate", <CalendarIcon size={18} />);
    add(onEditPlace, "editPlace", <PlaceIcon size={18} />);
    add(onMakeGif, "makeGif", <GifIcon size={18} />);
    add(onMakeCollage, "makeCollage", <CollageIcon size={18} />);
    add(onCompress, "compress", <CompressIcon size={18} />);
    add(onSetCover, "setCover", <ImageIcon size={18} />);
    add(onDownload, "download", <DownloadIcon size={18} />);
    add(onDownloadZip, "downloadZip", <ZipIcon size={18} />);
    add(onFreeUp, "freeUp", <SweepIcon size={18} />);
    add(onOfflineAdd, "offlineAdd", <OfflinePinIcon size={18} />);
    add(onOfflineRemove, "offlineRemove", <OfflinePinIcon size={18} />);
    add(onRemoveFromAlbum, "removeFromAlbum", <LibraryRemoveIcon size={18} />);
    add(onRemoveFromPerson, "removeFromPerson", <PersonRemoveIcon size={18} />);
    add(onMergePeople, "mergePeople", <CallMergeIcon size={18} />, "primary");
    add(onRejectPeople, "notPerson", <PersonRemoveIcon size={18} />, "danger");
    add(onHide, "hide", <VisibilityOffIcon size={18} />);
    add(onTrash, "trash", <TrashIcon size={18} />, "danger");
    add(onDeleteForever, "deleteForever", <DeleteForeverIcon size={18} />, "danger", true);
    return inBarOrder(list);
  }, [
    onRestore,
    onAddToAlbum,
    onShare,
    onLabels,
    onEditDate,
    onEditPlace,
    onMakeGif,
    onMakeCollage,
    onCompress,
    onSetCover,
    onDownload,
    onDownloadZip,
    onFreeUp,
    onOfflineAdd,
    onOfflineRemove,
    onRemoveFromAlbum,
    onRemoveFromPerson,
    onMergePeople,
    onRejectPeople,
    onUnhide,
    onHide,
    onTrash,
    onDeleteForever,
  ]);

  if (count === 0) return null;

  const sub =
    countKey === "common.photoCount"
      ? joinPhotoVideoCounts(count - videoCount, videoCount, tn("common.photoCount", count - videoCount), tn("common.videoCount", videoCount))
      : tn(countKey, count);
  return <SelectionHead sub={sub} actions={actions} busy={busy} onCancel={onCancel} />;
}

/**
 * "Selected", the count, and the actions that fit: labels first, then glyphs only, then
 * one action at a time into the overflow menu, measured again on every resize. Without
 * `inline` it takes over the page's `.g-topbar`, or floats at the bottom when there is none.
 */
export function SelectionHead({
  sub,
  actions,
  busy,
  onCancel,
  inline,
}: {
  sub: ReactNode;
  actions: BarAction[];
  busy?: boolean;
  onCancel: () => void;
  inline?: boolean;
}) {
  const t = useT();
  const barRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  // The selection takes over the page's own head: its title becomes "Selected" and the
  // count, and the actions stand where the sort and filter controls were.
  const [host, setHost] = useState<HTMLElement | null>(() => (inline ? null : document.querySelector<HTMLElement>(".g-topbar")));
  useLayoutEffect(() => {
    if (!inline && (!host || !host.isConnected)) setHost(document.querySelector<HTMLElement>(".g-topbar"));
  }, [inline, host]);

  // Which actions are on offer, not just how many: keeping a selection offline and
  // taking it back swap for each other at equal length, and their labels are not the
  // same width. `t` changes only with the language, when every label is a different size.
  const offered = actions.map((a) => a.key).join(",");
  const fit = useActionFit(barRef, offered, actions.length, { resetOn: [t], measureOn: [sub, busy] });
  // A focused button that turns disabled takes no more keys, so the focus leaves it rather than strand Escape.
  useEffect(() => {
    const focused = document.activeElement as HTMLElement | null;
    if (busy && focused && barRef.current?.contains(focused)) focused.blur();
  }, [busy]);

  const shown = actions.slice(0, fit.shown);
  const hidden = actions.slice(fit.shown);
  const menuActions: MenuAction[] = hidden.map((a) => ({
    key: a.key,
    label: t(a.labelKey),
    icon: a.icon,
    danger: a.tone === "danger",
    disabled: busy || a.disabled,
    reason: a.reason,
    onSelect: a.onSelect,
  }));

  const head = (
    <div className={`g-selhead${host || inline ? "" : " floating"}`}>
      <div className="g-pagehead">
        <h1 className="g-pagetitle">{t("selection.title")}</h1>
        <span className="g-pagesub">{sub}</span>
      </div>
      <div className="g-spacer" data-tauri-drag-region="" />
      <div className="g-selbar" data-tier={fit.tier} ref={barRef}>
        {shown.map((a) => (
          <span className="g-selslot" key={a.key}>
            {a.apart && <span className="g-selsep" />}
            {/* The label can be gone, so the name the tooltip and the screen reader
                use is set here rather than left to the text inside. */}
            <button
              className={`g-selbtn${a.tone ? ` ${a.tone}` : ""}`}
              disabled={busy || a.disabled}
              onClick={a.onSelect}
              title={a.disabled && a.reason ? a.reason : t(a.labelKey)}
              aria-label={t(a.labelKey)}
            >
              <span className="g-selicon">{a.icon}</span>
              <span className="g-sellabel">{t(a.labelKey)}</span>
            </button>
          </span>
        ))}
        {hidden.length > 0 && (
          <button
            className="g-selbtn"
            ref={moreRef}
            disabled={busy}
            title={t("selection.more")}
            aria-label={t("selection.more")}
            onClick={() => {
              const r = moreRef.current?.getBoundingClientRect();
              // Dropped under the button, as the sort menu is; the floating bar at the foot opens it upward.
              if (r) setMenuAt({ x: r.right, y: host || inline ? r.bottom + 6 : r.top - 6 });
            }}
          >
            <span className="g-selicon">
              <MoreHorizIcon size={18} />
            </span>
            <span className="g-sellabel">{t("selection.more")}</span>
          </button>
        )}
      </div>
      <button className="g-selx" title={t("selection.cancel")} aria-label={t("selection.cancel")} onClick={onCancel}>
        <CloseIcon size={16} />
      </button>
    </div>
  );

  return (
    <>
      {host ? createPortal(head, host) : head}

      {menuAt && (
        <ContextMenu
          x={menuAt.x}
          y={menuAt.y}
          align="end"
          actions={menuActions}
          onClose={() => setMenuAt(null)}
        />
      )}
    </>
  );
}

/** Whether a press landed on the bare background of a list: not on an item and not on a control. */
export function pressedEmpty(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  if (!el?.closest) return false;
  return !el.closest("[data-uid], [data-entry], button, a, input, textarea, select, label, [role='button'], [role='menu'], [contenteditable='true']");
}
