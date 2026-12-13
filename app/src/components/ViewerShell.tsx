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

import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { setLightboxOpen } from "../lib/lightboxSignal";
import { formatBytes } from "../lib/format";
import { MIN_SCALE, PhotoViewer, ZOOM_STEP, type ZoomApi, type ZoomState } from "./PhotoViewer";
import { TooltipLayer } from "./Tooltip";
import { DOC_ZOOM_MAX, DOC_ZOOM_MIN, docZoomKey, docZoomStep, type DocZoom } from "../lib/docZoom";
import { ViewerContents, ViewerFilmstrip } from "./ViewerFilmstrip";
import type { VideoTimeline } from "./VideoControls";
import { StageVideoControls, type StageTracks } from "./VideoTracks";
import { playsWithoutPicture, releaseMedia, startsOnLoad, type TrackSwitch } from "../lib/videoPlayback";
import { useVideoZoom } from "../hooks/useVideoZoom";
import { WindowButtons } from "./Titlebar";
import { ContextMenu, type MenuAction } from "./ContextMenu";
import {
  CloseIcon,
  FilmstripIcon,
  FitScreenIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  InfoIcon,
  ListIcon,
  MoreHorizIcon,
  TextIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./icons";
import { SelectionCopy, TextPill, useViewerText, type TextSource } from "./ViewerText";
import { useT } from "../lib/i18n";
import "../styles/Lightbox.css";

/** What the stage draws, which is the whole of what the two viewers disagree on. */
export type ViewerStage =
  | { kind: "image"; src?: string; loading?: boolean }
  /** `url` null means the video cannot play yet, and `note` says why. */
  | { kind: "video"; url: string | null; poster?: string; note?: string | null; startAt?: number; timeline?: VideoTimeline; tracks?: StageTracks }
  /** Nothing to draw, only something to say: the file would not open at all. `action` is a way on, such as a download. */
  | { kind: "message"; text: string; detail?: string; action?: ReactNode; icon?: ReactNode }
  /** A document drawn by the caller (a PDF, a text): it scrolls in the stage; with `zoom`, the shell draws its zoom control and keys. */
  | { kind: "document"; node: ReactNode; zoom?: DocZoom };

/** One neighbour, as little of it as the strip and the contents list need. */
export type ViewerItem = {
  /** Stable identity: a uid in Proton, a path on this disk. */
  key: string;
  name?: string;
  /** Bytes, or null when the source knows there is no answer rather than none yet. */
  size?: number | null;
  video?: boolean;
  /** Shown in the strip while there is no picture, and for an item that has none, such as a document. */
  icon?: ReactNode;
};

/**
 * What the viewer is stepping through, however the caller happens to hold it.
 *
 * Deliberately not an array. The cloud viewer has its whole list in hand already, but a
 * folder on disk is read a page at a time and may hold fifty thousand files, so the
 * contract is "how many, which one, and what is at index i", which both can answer and
 * only one of them could answer by handing over everything at once.
 *
 * `at` returning undefined means that page has not arrived, not that the item is missing.
 */
export type ViewerList = {
  count: number;
  index: number;
  at: (i: number) => ViewerItem | undefined;
  /**
   * Subscribe to one item's picture; the returned function unsubscribes. Called as a
   * tile appears and dropped as it leaves, so it must be stable across renders.
   */
  thumb: (key: string, cb: (url: string | null) => void) => () => void;
  go: (i: number) => void;
  /** A tile rested on a moment: what opening it reads may be read ahead, within the viewer's own limits. */
  prefetch?: (i: number) => void;
};

type Props = {
  /**
   * Which item is on the stage. The fit resets on a change and a half-typed
   * rename is dropped, so it must name the item rather than the source: one
   * item goes through several sources as it upgrades to full resolution.
   */
  itemKey: string;
  /** Shown in the middle of the bar, and the thing the rename edits. */
  name: string;
  /** The file's size in bytes, for the status bar; null or absent when it is not known. */
  fileSize?: number | null;
  stage: ViewerStage;
  /** The caller's own named actions along the bar. */
  toolbar?: ReactNode;
  /** While the file is being edited: the editor's own bar in place of the viewer's, as the photo editor lays it out. */
  editBar?: { start: ReactNode; end: ReactNode };
  /** Extra entries for the bar's overflow menu, below the built-in Details and Contents. */
  menuItems?: MenuAction[];
  /**
   * The rows of the details panel. Giving anything at all is what puts the
   * details button in the bar, so a caller still fetching them passes its own
   * loading line rather than nothing.
   */
  details?: ReactNode;
  /** More of the details panel, under the rows: the people on the photo. */
  detailsExtra?: ReactNode;
  error?: string;
  busy?: boolean;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  /**
   * The neighbours, for the filmstrip and the contents list. Both are absent when this
   * is, which is what a viewer over a single item wants.
   */
  list?: ViewerList | null;
  /** The range the strip and the list are showing, so the caller can fetch behind them. */
  onRange?: (from: number, to: number) => void;
  onClose: () => void;
  /**
   * Whether this viewer is the whole of what its window shows.
   *
   * A viewer over the app covers everything, the app's own title bar included, and
   * closing gives it back. A viewer that IS the window has no title bar behind it,
   * so this bar has to be one: the region that drags the window, and the controls
   * that minimise, maximise and close it. Its own round close goes in that case
   * rather than sitting beside a second one that does the same thing.
   */
  ownsWindow?: boolean;
  /**
   * Rename the item. Rejecting keeps the editor open with what was typed, which
   * is what a caller wants when the rename itself failed.
   */
  onRename?: (name: string) => void | Promise<void>;
  /** Keys this shell did not claim, for the caller's own shortcuts. */
  onKey?: (e: KeyboardEvent) => void;
  /** The video would not play; `at` is where it had got to (seconds), `code` the player's MediaError code (0 for none). */
  onVideoError?: (at: number, code: number) => void;
  /** The video plays with no picture; given, it is called in place of `onVideoPlaying`. */
  onVideoNoPicture?: () => void;
  /** The video is playing. */
  onVideoPlaying?: () => void;
  /** Right-click on the stage, so the caller can raise a context menu. Called with the
   *  native menu already prevented and the shell's own dead menu suppressed. */
  onContextMenu?: (e: MouseEvent) => void;
  /** Where copy text reads this item from; absent where it cannot be read. */
  textSource?: TextSource | null;
  /** The side panel the viewer opens with, if any. */
  initialSide?: "details" | "contents";
  /**
   * A panel of the caller's own, docked beside the picture where the details go (the date
   * editor). While it is given it takes the side, and the picture narrows to make room.
   */
  aside?: ReactNode;
  /** Controls that sit on the picture itself, such as a Live Photo's play pill. Images only. */
  stageExtra?: ReactNode;
  /** Dialogs and notices that belong over the whole viewer. */
  children?: ReactNode;
};

/**
 * Everything a viewer has that is not its source: the stage, the navigation,
 * the keyboard shell, the title with its rename, and the details panel around
 * rows somebody else supplies.
 *
 * Both viewers are this component with a different toolbar and a different
 * place the details come from. A cloud photo reads them back from the SDK; a
 * file on this machine reads them off the file, which is why the second one can
 * open with nobody signed in.
 */
type SidePanel = "details" | "contents";

/**
 * One line in the app's log when the player gives up on a video: the player's error code,
 * where it was, and how much it had loaded around there. Its message is cut to plain words,
 * so no address or name in it reaches the log.
 */
function noteVideoError(video: HTMLVideoElement): void {
  const err = video.error;
  const at = video.currentTime || 0;
  let ahead = 0;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= at && at <= video.buffered.end(i)) ahead = video.buffered.end(i) - at;
  }
  // Only whole plain words: an address, path or file name is one token with other characters
  // in it, and goes whole.
  const words = (err?.message ?? "")
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]{1,20}[.,:;]?$/.test(w))
    .join(" ")
    .replace(/[^A-Za-z ]/g, "")
    .slice(0, 80);
  const waitedSince = Number(video.dataset.waiting || 0);
  const end = video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0;
  const line =
    `[video] error code=${err?.code ?? 0} at=${at.toFixed(1)} duration=${(video.duration || 0).toFixed(1)}` +
    ` seeking=${+video.seeking} ahead=${ahead.toFixed(1)} end=${end.toFixed(1)}` +
    ` waited=${waitedSince ? ((performance.now() - waitedSince) / 1000).toFixed(1) : "-"}` +
    ` ready=${video.readyState} network=${video.networkState}` +
    ` again=${/[?&]again=(\d+)/.exec(video.currentSrc)?.[1] ?? 0} msg=${words || "-"}`;
  void invoke("log_note", { message: line }).catch(() => {});
}

export function ViewerShell({
  itemKey,
  name,
  fileSize,
  stage,
  toolbar,
  editBar,
  menuItems,
  details,
  detailsExtra,
  error,
  busy = false,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  list,
  onRange,
  onClose,
  ownsWindow = false,
  onRename,
  onKey,
  onVideoError,
  onVideoNoPicture,
  onVideoPlaying,
  onContextMenu,
  textSource,
  initialSide,
  aside,
  stageExtra,
  children,
}: Props) {
  const t = useT();
  const text = useViewerText(stage.kind === "image" ? (textSource ?? null) : null, itemKey);
  // One side panel at a time, beside the picture: the details or the list of everything
  // the viewer can open. A closed one stays a moment, to slide out with its track.
  const [side, setSide] = useState<SidePanel | null>(initialSide ?? null);
  const [leaving, setLeaving] = useState<SidePanel | null>(null);
  const leaveTimer = useRef<number | null>(null);
  const showDetails = side === "details";
  const showContents = side === "contents";
  function toggleSide(kind: SidePanel, open?: boolean) {
    const next = open ?? side !== kind;
    if (leaveTimer.current) window.clearTimeout(leaveTimer.current);
    if (next) {
      setLeaving(null);
      setSide(kind);
      return;
    }
    if (side !== kind) return;
    setSide(null);
    setLeaving(kind);
    leaveTimer.current = window.setTimeout(() => setLeaving(null), 200);
  }
  const toggleDetails = (open?: boolean) => toggleSide("details", open);
  const toggleContents = (open?: boolean) => toggleSide("contents", open);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  // State rather than a ref: the controls are a child, and this is what tells them
  // the element exists once it has mounted.
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  useEffect(() => () => releaseMedia(videoEl), [videoEl]);
  const trackSwitch = useRef<TrackSwitch | null>(null);
  const tracksKey = stage.kind === "video" ? (stage.tracks?.source.key ?? null) : null;
  useEffect(() => {
    trackSwitch.current = null;
  }, [tracksKey]);
  const [moreAt, setMoreAt] = useState<{ x: number; y: number } | null>(null);
  // The filmstrip can be put away, as in Windows Photos, and the choice is remembered.
  const [stripOn, setStripOn] = useState(() => readStripPref());
  const [zoom, setZoom] = useState<ZoomState>({ scale: 1, maxScale: 8, natural: null, fitRatio: 1 });
  const zoomApi = useRef<ZoomApi | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const onZoom = useCallback((z: ZoomState) => setZoom(z), []);
  const videoZoom = useVideoZoom({
    video: stage.kind === "video" ? videoEl : null,
    resetKey: itemKey,
    apiRef: zoomApi,
    onZoom,
  });

  function toggleStrip() {
    setStripOn((on) => {
      writeStripPref(!on);
      return !on;
    });
  }

  async function toggleFullscreen() {
    const next = !fullscreen;
    try {
      await getCurrentWindow().setFullscreen(next);
      setFullscreen(next);
    } catch {
      /* the window keeps its size */
    }
  }

  // A window left in full screen by the viewer is given back as it was.
  const fullscreenRef = useRef(false);
  fullscreenRef.current = fullscreen;
  useEffect(
    () => () => {
      if (fullscreenRef.current) void getCurrentWindow().setFullscreen(false).catch(() => {});
    },
    [],
  );
  // A click that dismisses the overflow menu lands on the backdrop the instant after, so
  // this brief window swallows it: the menu closing must never also close the viewer.
  const closeGuard = useRef(0);
  // A click on the backdrop closes the viewer only if the press began there too. Selecting
  // text by dragging, say a person's name in the details panel, presses in the field and
  // lets go outside it, and the browser reports that as a click on the element holding
  // both, which is the backdrop: the viewer closed under the reader's hand.
  const pressedOn = useRef<EventTarget | null>(null);
  const guardedClose = (e: MouseEvent) => {
    if (Date.now() < closeGuard.current) return;
    if (pressedOn.current !== e.target) return;
    onClose();
  };

  // While a viewer is up it owns the single sidecar channel: the background grid
  // and eager loaders read this and hold off starting a new thumbnail batch, so
  // an item opening (and its neighbours) never queues behind one.
  useEffect(() => {
    setLightboxOpen(true);
    return () => setLightboxOpen(false);
  }, []);

  // A name typed against the item just stepped away from must not be carried on
  // to the next one.
  useEffect(() => {
    setRenaming(false);
  }, [itemKey]);

  const shellRef = useRef<HTMLDivElement>(null);

  // Ctrl and the wheel, or a pinch on a touchpad (sent as a wheel with Ctrl), zoom a document.
  const docRef = useRef<HTMLDivElement>(null);
  const docZoomNow = useRef<DocZoom | undefined>(undefined);
  docZoomNow.current = stage.kind === "document" ? stage.zoom : undefined;
  const hasDoc = stage.kind === "document";
  useEffect(() => {
    const el = docRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const zoom = docZoomNow.current;
      if (!zoom || !e.ctrlKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
      zoom.set(Math.min(DOC_ZOOM_MAX, Math.max(DOC_ZOOM_MIN, Math.round(zoom.scale * factor * 1000) / 1000)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasDoc, itemKey]);

  // No dependency list: every handler below closes over the current props, and
  // re-binding each render is what keeps them from going stale.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (renaming) {
        if (e.key === "Escape") setRenaming(false);
        return;
      }
      const docZoom = stage.kind === "document" ? stage.zoom : undefined;
      const zoomKey = docZoom ? docZoomKey(e) : null;
      if (docZoom && zoomKey !== null) {
        e.preventDefault();
        docZoom.set(zoomKey === 0 ? 1 : docZoomStep(docZoom.scale, zoomKey));
        return;
      }
      // Typing in a field of the details panel (a person's name) is not a shortcut.
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      // Escape takes back the last thing opened, and only closes the viewer once
      // nothing is over it: dismissing a panel is what the key is for while one is up.
      if (e.key === "Escape") {
        if (text.active) text.leave();
        else if (fullscreen) void toggleFullscreen();
        else if (showContents) toggleContents(false);
        else if (showDetails) toggleDetails(false);
        else onClose();
      } else if (e.key === "ArrowRight" && hasNext) onNext?.();
      else if (e.key === "ArrowLeft" && hasPrev) onPrev?.();
      else if (showContents && list && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        // With the contents list open, up and down walk the list as left and right walk the strip.
        e.preventDefault();
        if (e.key === "ArrowDown" && hasNext) onNext?.();
        else if (e.key === "ArrowUp" && hasPrev) onPrev?.();
      }
      else if (e.key.toLowerCase() === "i" && details) toggleDetails();
      else if (e.key.toLowerCase() === "l" && list) toggleContents();
      else if (e.key === "F11") {
        e.preventDefault();
        void toggleFullscreen();
      }
      else onKey?.(e);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function commitRename() {
    const next = draftName.trim();
    if (!next || next === name) {
      setRenaming(false);
      return;
    }
    try {
      await onRename?.(next);
      setRenaming(false);
    } catch {
      /* the caller reports it; the editor stays open to try again */
    }
  }

  const strip = list && list.count > 1 && stripOn;
  const isImage = stage.kind === "image";
  const zoomable = isImage || (stage.kind === "video" && !!stage.url);
  const percent = Math.round(zoom.fitRatio * zoom.scale * 100);
  // The slider runs on a log scale from the fit to the furthest zoom, so each stretch of it
  // zooms by the same factor.
  const zoomPos = Math.log(zoom.scale) / Math.log(zoom.maxScale);
  const format = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toUpperCase() : "";

  // The bar's overflow menu: the contents list the shell owns, then whatever the caller
  // adds. Details has its own button on the bar, as in Windows Photos.
  const moreActions: MenuAction[] = [
    ...(list && list.count > 1
      ? [
          {
            key: "contents",
            label: t("viewer.contents"),
            icon: <ListIcon />,
            onSelect: () => toggleContents(),
          },
        ]
      : []),
    ...(menuItems ?? []),
  ];

  return (
    <div
      ref={shellRef}
      className={`lbx${ownsWindow ? " owns-window" : ""}${strip ? " with-strip" : ""}${fullscreen ? " fullscreen" : ""}${
        aside || (showDetails && details) || (showContents && list) ? " with-aside" : ""
      }`}
      onMouseDownCapture={(e) => (pressedOn.current = e.target)}
      onClick={guardedClose}
    >
      {/* The attribute has to sit on whatever the pointer actually lands on, which
          is why the bar carries it and the controls on it do not: a button is its
          own target, so it stays a button rather than a handful of the window. */}
      {editBar ? (
        <div className="lbx-bar lbx-editbar" data-tauri-drag-region={ownsWindow || undefined} onClick={(e) => e.stopPropagation()}>
          {editBar.start}
          <div className="ed-topbar-right">
            {editBar.end}
            {ownsWindow && <WindowButtons />}
          </div>
        </div>
      ) : (
      <div
        className="lbx-bar"
        data-tauri-drag-region={ownsWindow || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Three fixed zones, as in Windows Photos: the actions on the left, the name in
            the middle, close on the right. The name never moves with how many actions a
            photo has, because it does not share their column. */}
        <div className="lbx-left">
          {toolbar}
          {textSource && stage.kind === "image" && (
            <button
              className={`lbx-ibtn ${text.active ? "sel" : ""}`}
              onClick={() => (text.active ? text.leave() : void text.start())}
              title={t("viewer.recognizeText")}
              aria-label={t("viewer.recognizeText")}
              aria-pressed={text.active}
            >
              <TextIcon size={17} />
            </button>
          )}
          {details && (
            <button
              className={`lbx-ibtn ${showDetails ? "sel" : ""}`}
              onClick={() => toggleDetails()}
              title={t("viewer.detailsShortcut")}
              aria-label={t("viewer.details")}
            >
              <InfoIcon size={17} />
            </button>
          )}
          {moreActions.length > 0 && (
            <button
              className={`lbx-ibtn ${showContents ? "sel" : ""}`}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMoreAt({ x: r.left, y: r.bottom + 4 });
              }}
              title={t("albums.more")}
              aria-label={t("albums.more")}
            >
              <MoreHorizIcon size={17} />
            </button>
          )}
        </div>

        <div className="lbx-center">
          {renaming ? (
            <input
              autoFocus
              className="lbx-rename"
              value={draftName}
              onChange={(e) => setDraftName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitRename();
              }}
              onBlur={() => setRenaming(false)}
            />
          ) : (
            <button
              className="lbx-title"
              title={onRename && name ? t("viewer.rename") : name}
              disabled={!onRename || !name || busy}
              onClick={() => {
                setDraftName(name);
                setRenaming(true);
              }}
            >
              {name || "…"}
            </button>
          )}
          {list && list.count > 1 && (
            <span className="lbx-position">
              {t("viewer.position", { n: list.index + 1, total: list.count })}
            </span>
          )}
        </div>

        <div className="lbx-right">
          {ownsWindow ? (
            <WindowButtons />
          ) : (
            <button className="lbx-ibtn" onClick={onClose} title={t("viewer.closeShortcut")}>
              <CloseIcon />
            </button>
          )}
        </div>
      </div>
      )}

      {error && (
        <div className="lbx-error" role="alert" onClick={(e) => e.stopPropagation()}>
          <InfoIcon size={15} />
          <span>{error}</span>
        </div>
      )}

      <div
        className={`lbx-stage${stage.kind === "document" || stage.kind === "message" ? " themed" : ""}`}
        onClick={guardedClose}
        onContextMenu={
          onContextMenu &&
          ((e) => {
            e.preventDefault();
            // Stop it here so the page behind the viewer does not also answer this right-click.
            e.stopPropagation();
            onContextMenu(e);
          })
        }
      >
        {hasPrev && (
          <button
            className="lbx-nav prev"
            onClick={(e) => {
              e.stopPropagation();
              onPrev?.();
            }}
            title={t("viewer.prev")}
          >
            ‹
          </button>
        )}

        {stage.kind === "video" ? (
          stage.url ? (
            /* No `controls`: the bar below is the player, and it draws what the Android
               viewer draws rather than what this browser happens to. The two blocks that
               remain were always about the offers around that bar rather than the bar
               itself. A video from Drive plays from the loopback server (or a blob), and
               a file opened from Explorer plays from a real URL, and picture-in-picture and
               the video's own menu each led out of the app with a copy of a file already on
               the disk.

               The element is handed up as state rather than held in a ref, so the
               controls are given the real thing on the render after it mounts. */
            <>
              {/* Started by hand once its metadata is in, on a fresh element for each video,
                  and only the metadata loaded ahead: together, and only together, these keep
                  WebKitGTK's player from saving the whole stream to a file under /var/tmp,
                  which `autoplay`, any other preload, an early play(), or a reused element
                  each bring back. The video is decrypted, so it must not reach the disk. */}
              <video
                key={stage.url}
                className={`lbx-video${videoZoom.zoomed ? " zoomed" : ""}${videoZoom.panning ? " panning" : ""}`}
                style={videoZoom.style}
                ref={setVideoEl}
                src={stage.url}
                poster={stage.poster}
                preload="metadata"
                disablePictureInPicture
                onContextMenu={(e) => e.preventDefault()}
                onLoadedMetadata={(e) => {
                  // Opened again after its stream failed: on from where it had got to.
                  if (stage.startAt) e.currentTarget.currentTime = stage.startAt;
                  const pending = trackSwitch.current;
                  if (pending && pending.from !== stage.url) trackSwitch.current = null;
                  if (startsOnLoad(pending, stage.url ?? "")) void e.currentTarget.play().catch(() => {});
                }}
                onClick={(e) => e.stopPropagation()}
                onError={(e) => {
                  try {
                    noteVideoError(e.currentTarget);
                  } catch {
                    /* the log line is no reason not to retry */
                  }
                  onVideoError?.(e.currentTarget.currentTime || 0, e.currentTarget.error?.code ?? 0);
                }}
                // When it began waiting for data, for the log line: a wait the player gave
                // up on reads differently from a failure at once.
                onWaiting={(e) => {
                  if (!e.currentTarget.dataset.waiting) e.currentTarget.dataset.waiting = String(performance.now());
                }}
                onStalled={(e) => {
                  if (!e.currentTarget.dataset.waiting) e.currentTarget.dataset.waiting = String(performance.now());
                }}
                onPlaying={(e) => {
                  delete e.currentTarget.dataset.waiting;
                  if (onVideoNoPicture && playsWithoutPicture(e.currentTarget)) onVideoNoPicture();
                  else onVideoPlaying?.();
                }}
              />
              <StageVideoControls
                video={videoEl}
                timeline={stage.timeline}
                tracks={stage.tracks}
                onSwitch={(playing) => (trackSwitch.current = { from: stage.url ?? "", playing })}
              />
            </>
          ) : (
            <div className="lbx-video-fallback" onClick={(e) => e.stopPropagation()}>
              {stage.poster && <img className="lbx-video-poster" src={stage.poster} alt="" />}
              {stage.note && <div className="lbx-video-note">{stage.note}</div>}
            </div>
          )
        ) : stage.kind === "message" ? (
          <div className="lbx-stage-msg" onClick={(e) => e.stopPropagation()}>
            {stage.icon}
            <p className="lbx-stage-msg-text">{stage.text}</p>
            {stage.detail && <p className="lbx-stage-msg-detail">{stage.detail}</p>}
            {stage.action}
          </div>
        ) : stage.kind === "document" ? (
          <div className="lbx-doc" ref={docRef} onClick={(e) => e.stopPropagation()}>
            {stage.node}
          </div>
        ) : (
          <PhotoViewer
            src={stage.src}
            loading={stage.loading}
            photoKey={itemKey}
            apiRef={zoomApi}
            onZoom={onZoom}
            textRead={text.state.kind === "ready" || text.state.kind === "quiet" ? text.state.read : null}
            textQuiet={text.state.kind === "quiet"}
          />
        )}
        <TextPill state={text.state} onLeave={text.leave} />
        <SelectionCopy state={text.state} />
        {stage.kind === "image" && stageExtra}

        {hasNext && (
          <button
            className="lbx-nav next"
            onClick={(e) => {
              e.stopPropagation();
              onNext?.();
            }}
            title={t("viewer.next")}
          >
            ›
          </button>
        )}
      </div>

      {list && strip && <ViewerFilmstrip list={list} onRange={onRange} />}

      {/* The status bar, as in Windows Photos: the strip and what the file is on the left,
          its details in the middle, and the zoom on the right. */}
      <div className="lbx-status" onClick={(e) => e.stopPropagation()}>
        <div className="lbx-status-left">
          {list && list.count > 1 && (
            <button
              className={`lbx-ibtn small ${stripOn ? "sel" : ""}`}
              onClick={toggleStrip}
              title={t("viewer.filmstrip")}
              aria-label={t("viewer.filmstrip")}
              aria-pressed={stripOn}
            >
              <FilmstripIcon size={16} />
            </button>
          )}
          {format && <span className="lbx-fact">{format}</span>}
          {isImage && zoom.natural && <span className="lbx-fact">{`${zoom.natural.w} × ${zoom.natural.h}`}</span>}
          {fileSize != null && fileSize > 0 && <span className="lbx-fact">{formatBytes(fileSize)}</span>}
        </div>
        <div className="lbx-status-center" />
        <div className="lbx-status-right">
          {stage.kind === "document" && stage.zoom && <DocZoomControl zoom={stage.zoom} />}
          {zoomable && (
            <>
              <button
                className="lbx-ibtn small"
                onClick={() => zoomApi.current?.fit()}
                title={t("viewer.fit")}
                aria-label={t("viewer.fit")}
              >
                <FitScreenIcon size={16} />
              </button>
              <button
                className="lbx-zoom-val"
                onClick={() => zoomApi.current?.actual()}
                title={t("viewer.actualSize")}
              >
                {percent}%
              </button>
              <button
                className="lbx-ibtn small"
                disabled={zoom.scale <= MIN_SCALE}
                onClick={() => zoomApi.current?.zoomBy(1 / ZOOM_STEP)}
                title={t("viewer.zoomOut")}
                aria-label={t("viewer.zoomOut")}
              >
                <ZoomOutIcon size={17} />
              </button>
              <input
                className="lbx-zoom-slider"
                type="range"
                min={0}
                max={1000}
                value={Math.round(zoomPos * 1000)}
                onChange={(e) =>
                  zoomApi.current?.setScale(Math.exp((Number(e.currentTarget.value) / 1000) * Math.log(zoom.maxScale)))
                }
                aria-label={t("viewer.zoom")}
                style={{ ["--fill" as string]: `${zoomPos * 100}%` }}
              />
              <button
                className="lbx-ibtn small"
                disabled={zoom.scale >= zoom.maxScale}
                onClick={() => zoomApi.current?.zoomBy(ZOOM_STEP)}
                title={t("viewer.zoomIn")}
                aria-label={t("viewer.zoomIn")}
              >
                <ZoomInIcon size={17} />
              </button>
            </>
          )}
          <button
            className="lbx-ibtn small"
            onClick={() => void toggleFullscreen()}
            title={`${fullscreen ? t("viewer.exitFullscreen") : t("viewer.fullscreen")} (F11)`}
            aria-label={fullscreen ? t("viewer.exitFullscreen") : t("viewer.fullscreen")}
          >
            {fullscreen ? <FullscreenExitIcon size={17} /> : <FullscreenIcon size={17} />}
          </button>
        </div>
      </div>

      <TooltipLayer within={shellRef} />

      {(showContents || leaving === "contents") && list && (
        <ViewerContents
          list={list}
          onRange={onRange}
          closing={!showContents}
          onClose={() => toggleContents(false)}
        />
      )}

      {aside && (
        <aside className="lbx-aside" onClick={(e) => e.stopPropagation()}>
          {aside}
        </aside>
      )}

      {!aside && (showDetails || leaving === "details") && details && (
        // Docked beside the picture, which narrows to make room, as Windows Photos does.
        // Stopped here: the whole viewer closes on a click, and a click in this panel is
        // never meant to take the photo with it.
        <aside className={`lbx-aside ${showDetails ? "" : "closing"}`} onClick={(e) => e.stopPropagation()}>
          <div className="lbx-details-head">
            <h3>{t("viewer.details")}</h3>
            <button
              className="lbx-ibtn"
              onClick={() => toggleDetails(false)}
              title={t("common.close")}
              aria-label={t("common.close")}
            >
              <CloseIcon size={14} />
            </button>
          </div>
          {details}
          {detailsExtra}
        </aside>
      )}

      {moreAt && (
        <ContextMenu
          x={moreAt.x}
          y={moreAt.y}
          actions={moreActions}
          onClose={() => {
            closeGuard.current = Date.now() + 350;
            setMoreAt(null);
          }}
        />
      )}

      {children}
    </div>
  );
}

const STRIP_PREF = "viewer.filmstrip";

/** Whether the filmstrip shows, as last chosen; shown until the user puts it away. */
function readStripPref(): boolean {
  try {
    return localStorage.getItem(STRIP_PREF) !== "off";
  } catch {
    return true;
  }
}

function writeStripPref(on: boolean): void {
  try {
    localStorage.setItem(STRIP_PREF, on ? "on" : "off");
  } catch {
    /* the choice lasts this session only */
  }
}

/** The zoom of a document, as the photo viewer's: out, the percentage (back to 100%), in. */
function DocZoomControl({ zoom }: { zoom: DocZoom }) {
  const t = useT();
  return (
    <>
      <button className="lbx-zoom-val" onClick={() => zoom.set(1)} title={t("viewer.fit")}>
        {Math.round(zoom.scale * 100)}%
      </button>
      <button
        className="lbx-ibtn small"
        disabled={zoom.scale <= DOC_ZOOM_MIN}
        onClick={() => zoom.set(docZoomStep(zoom.scale, -1))}
        title={`${t("viewer.zoomOut")} (Ctrl+-)`}
        aria-label={t("viewer.zoomOut")}
      >
        <ZoomOutIcon size={17} />
      </button>
      <button
        className="lbx-ibtn small"
        disabled={zoom.scale >= DOC_ZOOM_MAX}
        onClick={() => zoom.set(docZoomStep(zoom.scale, 1))}
        title={`${t("viewer.zoomIn")} (Ctrl++)`}
        aria-label={t("viewer.zoomIn")}
      >
        <ZoomInIcon size={17} />
      </button>
    </>
  );
}
