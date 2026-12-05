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

import { useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ImageIcon, TrashIcon } from "./icons";
import type { CollageCell } from "../lib/collageLayout";
import {
  freeformBox,
  freeformDrawOrder,
  nudgeFreeform,
  resizeZoom,
  rotateDelta,
  type FreeformPlacement,
} from "../lib/collageFreeform";
import { placementOf, type CollagePhoto } from "../lib/collageRender";
import { useT } from "../lib/i18n";

const MOVE_KEY_STEP = 0.02;
const ZOOM_KEY_STEP = 1.15;
const TURN_KEY_STEP = 5;
const TURN_PER_WHEEL_PX = 0.05;

type Point = { x: number; y: number };
type Drag = {
  i: number;
  mode: "move" | "resize" | "rotate";
  start: FreeformPlacement;
  centre: Point;
  from: Point;
  last: Point;
  turned: number;
};

/**
 * The freeform canvas's controls over the drawn picture: drag a photo to move it, the wheel to
 * size it (with Shift to turn it), or the corner and top handles of the picked photo to size and
 * turn it. Picking a photo brings it to the front. The picture itself is the canvas underneath.
 */
export function CollageFreeform({
  cells,
  photos,
  width,
  height,
  selected,
  busy,
  canRemove,
  onPick,
  onFocus,
  onPlace,
  onReplace,
  onRemove,
}: {
  cells: CollageCell[];
  photos: Map<string, CollagePhoto>;
  width: number;
  height: number;
  selected: number | null;
  busy: boolean;
  canRemove: boolean;
  /** Picks a photo and brings it to the front. */
  onPick: (i: number) => void;
  onFocus: (i: number | null) => void;
  onPlace: (i: number, p: FreeformPlacement) => void;
  onReplace: (i: number) => void;
  onRemove: (i: number) => void;
}) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);

  const boxOf = (i: number) => {
    const photo = photos.get(cells[i].uid);
    return freeformBox(placementOf(cells[i]), photo?.w ?? 1, photo?.h ?? 1, width, height);
  };

  function local(e: { clientX: number; clientY: number }): Point {
    const b = rootRef.current?.getBoundingClientRect();
    return b ? { x: e.clientX - b.left, y: e.clientY - b.top } : { x: 0, y: 0 };
  }

  function begin(e: ReactPointerEvent<HTMLElement>, i: number, mode: Drag["mode"]) {
    if (e.button !== 0 || busy) return;
    e.stopPropagation();
    if (mode === "move") onPick(i);
    rootRef.current?.setPointerCapture(e.pointerId);
    const b = boxOf(i);
    const at = local(e);
    drag.current = { i, mode, start: placementOf(cells[i]), centre: { x: b.cx, y: b.cy }, from: at, last: at, turned: 0 };
  }

  function onRootDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || busy) return;
    if ((e.target as HTMLElement).closest(".cl-pill")) return;
    onFocus(null);
  }

  function onRootMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    const now = local(e);
    let next: FreeformPlacement;
    if (d.mode === "move") {
      next = nudgeFreeform(d.start, (now.x - d.from.x) / width, (now.y - d.from.y) / height, 1, 0);
    } else if (d.mode === "resize") {
      next = nudgeFreeform(d.start, 0, 0, resizeZoom(d.centre, d.from, now), 0);
    } else {
      // Summed step by step, so a turn past half a circle keeps going instead of jumping back.
      d.turned += rotateDelta(d.centre, d.last, now);
      d.last = now;
      next = nudgeFreeform(d.start, 0, 0, 1, d.turned);
    }
    onPlace(d.i, next);
  }

  function onRootUp() {
    drag.current = null;
  }

  function onPhotoWheel(e: React.WheelEvent<HTMLDivElement>, i: number) {
    if (busy) return;
    e.stopPropagation();
    onFocus(i);
    const p = placementOf(cells[i]);
    // Windows hands a Shift+wheel over as a sideways scroll.
    const delta = e.deltaY || e.deltaX;
    if (e.shiftKey) onPlace(i, nudgeFreeform(p, 0, 0, 1, delta * TURN_PER_WHEEL_PX));
    else onPlace(i, nudgeFreeform(p, 0, 0, Math.exp(-delta * 0.0015), 0));
  }

  function onPhotoKey(e: React.KeyboardEvent, i: number) {
    const p = placementOf(cells[i]);
    const step = MOVE_KEY_STEP;
    let next: FreeformPlacement | null = null;
    if (e.key === "ArrowLeft") next = nudgeFreeform(p, -step, 0, 1, 0);
    else if (e.key === "ArrowRight") next = nudgeFreeform(p, step, 0, 1, 0);
    else if (e.key === "ArrowUp") next = nudgeFreeform(p, 0, -step, 1, 0);
    else if (e.key === "ArrowDown") next = nudgeFreeform(p, 0, step, 1, 0);
    else if (e.key === "+" || e.key === "=") next = nudgeFreeform(p, 0, 0, ZOOM_KEY_STEP, 0);
    else if (e.key === "-") next = nudgeFreeform(p, 0, 0, 1 / ZOOM_KEY_STEP, 0);
    else if (e.key === ",") next = nudgeFreeform(p, 0, 0, 1, -TURN_KEY_STEP);
    else if (e.key === ".") next = nudgeFreeform(p, 0, 0, 1, TURN_KEY_STEP);
    if (next) {
      e.preventDefault();
      onPlace(i, next);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onPick(i);
    } else if (e.key === "Delete" && canRemove) {
      e.preventDefault();
      onRemove(i);
    }
  }

  const boxStyle = (i: number) => {
    const b = boxOf(i);
    return {
      left: b.cx - b.w / 2,
      top: b.cy - b.h / 2,
      width: b.w,
      height: b.h,
      transform: `rotate(${placementOf(cells[i]).rotation}deg)`,
    };
  };
  const focused = selected != null && selected < cells.length ? selected : null;

  return (
    <div
      ref={rootRef}
      className="cl-overlay cl-free"
      onPointerDown={onRootDown}
      onPointerMove={onRootMove}
      onPointerUp={onRootUp}
      onPointerCancel={onRootUp}
    >
      {freeformDrawOrder(cells.map((c) => placementOf(c).z)).map((i) => (
        <div
          key={i}
          role="button"
          tabIndex={0}
          aria-label={t("collage.cellN", { n: i + 1 })}
          className="cl-free-photo"
          style={boxStyle(i)}
          onPointerDown={(e) => begin(e, i, "move")}
          onWheel={(e) => onPhotoWheel(e, i)}
          onFocus={() => onFocus(i)}
          onKeyDown={(e) => onPhotoKey(e, i)}
        />
      ))}
      {focused != null && !busy && (
        <>
          <div className="cl-free-sel" style={boxStyle(focused)}>
            <span
              className="cl-free-knob turn"
              aria-hidden
              onPointerDown={(e) => begin(e, focused, "rotate")}
            />
            <span
              className="cl-free-knob size"
              aria-hidden
              onPointerDown={(e) => begin(e, focused, "resize")}
            />
          </div>
          <div className="cl-pill top">
            <button
              className="cl-pill-btn"
              title={t("collage.replace")}
              aria-label={t("collage.replace")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onReplace(focused)}
            >
              <ImageIcon size={16} />
            </button>
            <button
              className="cl-pill-btn danger"
              title={t("collage.remove")}
              aria-label={t("collage.remove")}
              disabled={!canRemove}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onRemove(focused)}
            >
              <TrashIcon size={16} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
