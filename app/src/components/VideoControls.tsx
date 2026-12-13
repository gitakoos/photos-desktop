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

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PauseIcon,
  PlayArrowIcon,
  VolumeOffIcon,
  VolumeUpIcon,
} from "./icons";
import { formatVideoTime } from "../lib/durations";
import { useT } from "../lib/i18n";
import { mediaKeyAction, seekedTime, steppedVolume } from "../lib/mediaKeys";

/**
 * How far a single-frame step moves the playhead, in seconds.
 *
 * A true frame step is not on offer here. The web has no frame-accurate seek and no
 * way to read a clip's frame rate, so this is a nominal frame at 30 fps rather than
 * the exact frame boundary the Android client lands on through ExoPlayer. Footage
 * shot at another rate steps by a little less or a little more than one of its own
 * frames, which is the honest limit of what `currentTime` can do.
 */
const FRAME_STEP_S = 1 / 30;

/** How long the bar stays up after the pointer stops moving, while a clip plays. */
const IDLE_HIDE_MS = 2600;

/**
 * The whole video's timeline when the element plays a copy made from `offsetS` seconds in, whose
 * own length the element cannot know: a seek is a new copy from there, asked of `seek` where a
 * drag is let go. `durationS` 0 is a length nobody knows, and the bar counts up without a slider.
 */
export type VideoTimeline = { offsetS: number; durationS: number; seek: (s: number) => void };

type Props = {
  /** The element to drive. Null until the stage has mounted it. */
  video: HTMLMediaElement | null;
  /** Under the picture or sound instead of over it: it stays in place and never hides. */
  docked?: boolean;
  timeline?: VideoTimeline;
  /** Keys act only while focus is inside this element (null until it mounts); left out, they act anywhere. */
  keyScope?: HTMLElement | null;
  /** Drawn before the mute button: the tracks button and its menu. */
  extra?: ReactNode;
  /** Keeps the bar up, as while the tracks menu is open. */
  hold?: boolean;
};

/**
 * A length worth putting on screen.
 *
 * A clip still loading reports NaN and one with no declared end reports Infinity.
 * Either would draw a track filled to nowhere and a time made of garbage, so both
 * come back as zero here and every caller reads that as "length not known yet".
 */
function usableDuration(video: HTMLMediaElement | null): number {
  const d = video?.duration ?? Number.NaN;
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/** The same guard for a position, which a torn or unloaded source can report as NaN. */
function safeSeconds(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The least time between two seeks while the slider is dragged. */
const SCRUB_SEEK_MS = 250;

/**
 * The viewer's own video controls.
 *
 * The browser's native bar is off at the stage, so this is the whole of what drives
 * playback, and it is the Android viewer's control pill one for one: play and pause,
 * a scrub track that seeks as it is dragged, the two single-frame steps a genuinely
 * paused clip offers, the running time, and mute.
 *
 * It is handed the element rather than owning it, the way the Android pill is handed
 * an ExoPlayer. The stage keeps its one `<video>`; this keeps only the controls.
 */
export function VideoControls({ video, timeline, docked, keyScope, extra, hold }: Props) {
  const t = useT();
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [positionS, setPositionS] = useState(0);
  const [durationS, setDurationS] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubRatio, setScrubRatio] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [awake, setAwake] = useState(true);

  const trackRef = useRef<HTMLDivElement | null>(null);
  // Read from listeners that must not be torn down and rebuilt on every drag frame.
  const scrubbingRef = useRef(false);
  // When the last seek of a drag went out, and where the drag is since, not yet sought.
  const lastSeek = useRef(0);
  const pendingRatio = useRef<number | null>(null);
  const dragRatio = useRef(0);
  const hideTimer = useRef<number | undefined>(undefined);

  // Out of the way while a clip plays untouched, and back on the first movement of
  // the pointer. A paused clip always keeps it, and so does a drag in progress.
  const visible = docked || hold || !playing || scrubbing || hovering || awake;

  /** Show the bar, and start the count towards hiding it again. */
  const wake = useCallback(() => {
    setAwake(true);
    if (hideTimer.current !== undefined) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setAwake(false), IDLE_HIDE_MS);
  }, []);

  const toggle = useCallback(() => {
    if (!video) return;
    // A play() the browser refuses (no gesture yet, source not ready) rejects, and an
    // unhandled rejection in the console is all that would otherwise come of it.
    // Before its metadata is in, a video starts itself (see ViewerShell): a play() this
    // early would have WebKitGTK save the whole stream to disk.
    if (video.paused) {
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) void video.play().catch(() => {});
    } else video.pause();
  }, [video]);

  const toggleMute = useCallback(() => {
    if (!video) return;
    video.muted = !video.muted; // volumechange mirrors it back into state
  }, [video]);

  const step = useCallback(
    (forward: boolean) => {
      if (!video) return;
      const d = usableDuration(video);
      const target = video.currentTime + (forward ? FRAME_STEP_S : -FRAME_STEP_S);
      video.currentTime = Math.max(0, d > 0 ? Math.min(d, target) : target);
    },
    [video],
  );

  // One listener set for the element, rebuilt only when the stage swaps the element
  // itself. A new source on the same element arrives as loadstart, which is where the
  // previous clip's length and position are dropped rather than left on screen.
  useEffect(() => {
    if (!video) return;
    const readTransport = () => {
      setPlaying(!video.paused && !video.ended);
      setMuted(video.muted);
    };
    const sync = () => {
      readTransport();
      setDurationS(usableDuration(video));
      if (!scrubbingRef.current) setPositionS(video.currentTime);
    };
    // A new source on the same element. The length and position of the clip just
    // stepped away from go with it, rather than sitting on the bar as this one's
    // until the fresh metadata lands.
    const reset = () => {
      readTransport();
      setDurationS(0);
      setPositionS(0);
    };
    const on = (name: string, fn: () => void) => {
      video.addEventListener(name, fn);
      return () => video.removeEventListener(name, fn);
    };
    const offs = [
      on("loadstart", reset),
      on("loadedmetadata", sync),
      on("durationchange", sync),
      on("play", sync),
      on("pause", sync),
      on("ended", sync),
      on("seeked", sync),
      on("timeupdate", sync),
      on("volumechange", sync),
    ];
    sync();
    return () => {
      for (const off of offs) off();
    };
  }, [video]);

  // timeupdate fires a handful of times a second, which is visibly steppy on a scrub
  // track, so a playing clip drives the position from the frame clock instead. It runs
  // only while there is something to see: not behind a hidden bar, and not while a
  // drag owns the position.
  useEffect(() => {
    if (!video || !playing || scrubbing || !visible) return;
    let raf = 0;
    const tick = () => {
      setPositionS(video.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [video, playing, scrubbing, visible]);

  useEffect(() => {
    wake();
    window.addEventListener("pointermove", wake);
    return () => {
      window.removeEventListener("pointermove", wake);
      if (hideTimer.current !== undefined) window.clearTimeout(hideTimer.current);
    };
  }, [wake]);

  // Read in the capture phase, ahead of the shell, so an arrow that seeks never also steps
  // to the next item; Ctrl+arrow is left alone and still steps.
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!video || (e.repeat && e.code === "Space")) return;
      const action = mediaKeyAction(e);
      if (!action) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName ?? "";
      if (el?.isContentEditable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (keyScope !== undefined && !(keyScope && keyScope.contains(document.activeElement))) return;
      const tl = timelineRef.current;
      const known = tl ? Math.max(0, tl.durationS) : usableDuration(video);
      const nowS = (tl?.offsetS ?? 0) + video.currentTime;
      const seekTo = (s: number) => {
        if (tl) tl.seek(s);
        else video.currentTime = s;
      };
      switch (action.kind) {
        case "toggle":
          toggle();
          break;
        case "seek":
          seekTo(seekedTime(nowS, action.byS, known));
          break;
        case "jump":
          if (action.to === "end" && known <= 0) return;
          seekTo(action.to === "start" ? 0 : known);
          break;
        case "volume":
          video.volume = steppedVolume(video.volume, action.by);
          if (action.by > 0 && video.muted) video.muted = false;
          break;
        case "mute":
          toggleMute();
          break;
        case "frame":
          if (tl || !video.paused) return;
          step(action.forward);
          break;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      wake();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [video, keyScope, toggle, toggleMute, step, wake]);

  // What a native control bar gives for free: a click on the picture itself plays or
  // pauses. The stage closes the viewer on a click, and the element already stops that
  // one from reaching it.
  useEffect(() => {
    if (!video) return;
    video.addEventListener("click", toggle);
    return () => video.removeEventListener("click", toggle);
  }, [video, toggle]);

  function ratioAt(clientX: number): number {
    const box = trackRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - box.left) / box.width));
  }

  const offsetS = timeline?.offsetS ?? 0;
  const totalS = timeline ? Math.max(0, timeline.durationS) : durationS;

  function seekTo(ratio: number): void {
    if (!video || totalS <= 0 || timeline) return;
    video.currentTime = ratio * durationS;
    setPositionS(ratio * durationS);
  }

  function beginScrub(e: ReactPointerEvent<HTMLDivElement>): void {
    if (totalS <= 0) return;
    // Capture, so the rest of the drag keeps coming here once the pointer leaves the
    // track, and so the click it ends with lands on the track rather than the stage.
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingRef.current = true;
    setScrubbing(true);
    const r = ratioAt(e.clientX);
    setScrubRatio(r);
    dragRatio.current = r;
    lastSeek.current = performance.now();
    seekTo(r);
  }

  // A drag moves the thumb at once but seeks at most every SCRUB_SEEK_MS, and once more
  // where it is let go: each seek of a streamed video is a new range, and one per pointer
  // move queues reads nobody wants ahead of the one that is.
  function moveScrub(e: ReactPointerEvent<HTMLDivElement>): void {
    if (!scrubbingRef.current) return;
    const r = ratioAt(e.clientX);
    setScrubRatio(r);
    dragRatio.current = r;
    const now = performance.now();
    if (now - lastSeek.current >= SCRUB_SEEK_MS) {
      lastSeek.current = now;
      pendingRatio.current = null;
      seekTo(r);
    } else pendingRatio.current = r;
  }

  function endScrub(e: ReactPointerEvent<HTMLDivElement>): void {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (scrubbingRef.current && pendingRatio.current !== null) seekTo(pendingRatio.current);
    if (scrubbingRef.current && timeline) timeline.seek(dragRatio.current * totalS);
    pendingRatio.current = null;
    scrubbingRef.current = false;
    setScrubbing(false);
  }

  const atS = offsetS + safeSeconds(positionS);
  const ratio = scrubbing ? scrubRatio : totalS > 0 ? Math.min(1, Math.max(0, atS / totalS)) : 0;
  const shownS = scrubbing ? scrubRatio * totalS : atS;
  // Elapsed alone while the length is still unknown, so a clip that is loading counts
  // up honestly instead of claiming a total it has not been told.
  const time =
    totalS > 0
      ? `${formatVideoTime(safeSeconds(shownS) * 1000)} / ${formatVideoTime(totalS * 1000)}`
      : formatVideoTime(atS * 1000);
  // The single-frame steps belong to a clip that is genuinely stopped: not mid-drag,
  // where they would sit under the pointer, and not before a length is known. A copy made
  // while it plays cannot step back.
  const steps = video instanceof HTMLVideoElement && !playing && !scrubbing && durationS > 0 && !timeline;

  return (
    <div
      className={`lbx-vbar${docked ? " docked" : ""}${visible ? "" : " idle"}`}
      // The shell's root and its stage both close the viewer on a click, so every
      // control on this bar has to stop the one it is given, exactly as the video does.
      onClick={(e) => e.stopPropagation()}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
    >
      <button
        type="button"
        className="lbx-vbtn"
        onClick={toggle}
        title={playing ? t("viewer.videoPause") : t("viewer.videoPlay")}
      >
        {playing ? <PauseIcon size={18} /> : <PlayArrowIcon size={18} />}
      </button>

      {steps && (
        <button
          type="button"
          className="lbx-vbtn step"
          onClick={() => step(false)}
          title={t("viewer.videoStepBack")}
        >
          <ChevronLeftIcon size={17} />
        </button>
      )}

      {/* Deliberately not focusable: a slider that takes focus would answer the arrow
          keys, and those belong to the shell for stepping between photos. Drag it or
          click it. */}
      <div
        ref={trackRef}
        className="lbx-vtrack"
        role="slider"
        aria-label={t("viewer.videoSeek")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuetext={time}
        onPointerDown={beginScrub}
        onPointerMove={moveScrub}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
      >
        <div className="lbx-vtrack-line" />
        <div className="lbx-vtrack-fill" style={{ width: `${ratio * 100}%` }} />
        <div className="lbx-vtrack-knob" style={{ left: `${ratio * 100}%` }} />
      </div>

      {steps && (
        <button
          type="button"
          className="lbx-vbtn step"
          onClick={() => step(true)}
          title={t("viewer.videoStepForward")}
        >
          <ChevronRightIcon size={17} />
        </button>
      )}

      <span className="lbx-vtime">{time}</span>

      {extra}

      <button
        type="button"
        className="lbx-vbtn"
        onClick={toggleMute}
        title={muted ? t("viewer.videoUnmute") : t("viewer.videoMute")}
      >
        {muted ? <VolumeOffIcon size={17} /> : <VolumeUpIcon size={17} />}
      </button>
    </div>
  );
}
