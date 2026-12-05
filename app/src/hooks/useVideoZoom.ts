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

import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import {
  boundedPan,
  FIT,
  VIDEO_MAX_SCALE,
  wheelZoomFactor,
  zoomAbout,
  zoomTo,
  type View,
  type ZoomApi,
  type ZoomState,
} from "../lib/viewZoom";

/** How far the pointer may move between press and release and still be a click that plays or pauses. */
const CLICK_SLOP_PX = 3;

/** `v` bounded by the video's own laid-out size, which the transform leaves alone, within its stage. */
function heldIn(video: HTMLVideoElement, v: View): View {
  const stage = video.parentElement;
  if (!stage) return v;
  return boundedPan(
    v,
    { w: video.offsetWidth, h: video.offsetHeight },
    { w: stage.clientWidth, h: stage.clientHeight },
  );
}

/** The viewer's video zoomed and panned as the photo is, by a transform on the playing element so it never reloads. */
export function useVideoZoom({
  video,
  resetKey,
  apiRef,
  onZoom,
}: {
  video: HTMLVideoElement | null;
  /** Which item is on the stage; a new one starts fitted. */
  resetKey: string;
  apiRef: MutableRefObject<ZoomApi | null>;
  onZoom: (z: ZoomState) => void;
}): { style: CSSProperties | undefined; zoomed: boolean; panning: boolean } {
  const [view, setView] = useState<View>(FIT);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [fitRatio, setFitRatio] = useState(1);
  const [panning, setPanning] = useState(false);
  const [fittedKey, setFittedKey] = useState(resetKey);
  // Reset while rendering, so the next video never draws a frame with the last one's zoom.
  if (fittedKey !== resetKey) {
    setFittedKey(resetKey);
    setView(FIT);
  }
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    if (!video) {
      setNatural(null);
      return;
    }
    const measure = () => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return;
      setNatural((n) => (n && n.w === w && n.h === h ? n : { w, h }));
      if (video.offsetWidth) setFitRatio(video.offsetWidth / w);
    };
    measure();
    video.addEventListener("loadedmetadata", measure);
    video.addEventListener("resize", measure);
    const ro = new ResizeObserver(measure);
    ro.observe(video);
    return () => {
      video.removeEventListener("loadedmetadata", measure);
      video.removeEventListener("resize", measure);
      ro.disconnect();
    };
  }, [video]);

  useEffect(() => {
    if (video) onZoom({ scale: view.scale, maxScale: VIDEO_MAX_SCALE, natural, fitRatio });
  }, [video, view.scale, natural, fitRatio, onZoom]);

  // The click that ends a drag is swallowed before the element's play toggle or the stage's close sees it.
  useEffect(() => {
    if (!video) return;
    const stage = () => video.parentElement?.getBoundingClientRect() ?? video.getBoundingClientRect();
    const held = (v: View) => heldIn(video, v);
    let drag: { x: number; y: number; ox: number; oy: number; moved: boolean } | null = null;
    let swallowClick = false;

    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const r = stage();
      const cx = e.clientX - r.left - r.width / 2;
      const cy = e.clientY - r.top - r.height / 2;
      setView((v) => held(zoomAbout(v, wheelZoomFactor(e.deltaY), cx, cy, VIDEO_MAX_SCALE)));
    }
    function onDown(e: MouseEvent) {
      if (e.button !== 0 || viewRef.current.scale <= 1) return;
      e.preventDefault();
      drag = { x: e.clientX, y: e.clientY, ox: viewRef.current.x, oy: viewRef.current.y, moved: false };
      setPanning(true);
    }
    function onMove(e: MouseEvent) {
      const d = drag;
      if (!d) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (Math.abs(dx) > CLICK_SLOP_PX || Math.abs(dy) > CLICK_SLOP_PX) d.moved = true;
      setView((v) => held({ ...v, x: d.ox + dx, y: d.oy + dy }));
    }
    function onUp() {
      if (!drag) return;
      if (drag.moved) {
        swallowClick = true;
        window.setTimeout(() => (swallowClick = false), 0);
      }
      drag = null;
      setPanning(false);
    }
    function onClickCapture(e: MouseEvent) {
      if (!swallowClick) return;
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    }
    video.addEventListener("wheel", onWheel, { passive: false });
    video.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("click", onClickCapture, true);
    return () => {
      video.removeEventListener("wheel", onWheel);
      video.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("click", onClickCapture, true);
      setPanning(false);
    };
  }, [video]);

  const zoomed = view.scale > 1;

  if (video) {
    const held = (v: View) => heldIn(video, v);
    const oneToOne = natural && fitRatio > 0 ? 1 / fitRatio : 2;
    apiRef.current = {
      zoomBy: (f) => setView((v) => held(zoomAbout(v, f, 0, 0, VIDEO_MAX_SCALE))),
      setScale: (s) => setView((v) => held(zoomTo(v, s, VIDEO_MAX_SCALE))),
      fit: () => setView(FIT),
      actual: () => setView((v) => held(zoomTo(v, oneToOne, VIDEO_MAX_SCALE))),
    };
  }

  return {
    style: zoomed ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } : undefined,
    zoomed,
    panning,
  };
}
