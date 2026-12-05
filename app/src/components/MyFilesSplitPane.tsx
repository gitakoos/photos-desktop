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

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { TooltipLayer } from "./Tooltip";
import { CloseIcon, FullscreenIcon } from "./icons";
import { clampPaneWidth, PANE_MIN, resizeByKey } from "../lib/myFilesPanes";
import type { TFunc } from "../lib/i18n";
import "../styles/AlbumDialogs.css";
import "../styles/MyFilesPanes.css";

/** Keeps a key on a control of the pane from also reaching the page's own keys behind it. */
const keepKeys = (e: ReactKeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") e.stopPropagation();
};

/**
 * My files' list with a preview beside it: the list on the left, the pane on the right with
 * the item's name, a way to open it full screen and a close, and an edge between them that is
 * dragged, or moved with the arrow keys, to share the width. With no pane the list has it all.
 */
export function MyFilesSplitPane({
  t,
  children,
  pane,
  title,
  icon,
  actions,
  width,
  onWidth,
  onFullScreen,
  onClose,
}: {
  t: TFunc;
  /** The list. */
  children: ReactNode;
  /** What the pane shows; null closes it. */
  pane: ReactNode | null;
  /** The name of the item in the pane. */
  title?: string;
  /** A small mark before the name, such as the file's type icon. */
  icon?: ReactNode;
  /** What can be done with the item, as small buttons in the pane's head. */
  actions?: ReactNode;
  /** The pane's width as it was kept; it is kept within its bounds here. */
  width: number;
  /** The width the reader settled on, at the end of a drag or a key on the edge, to keep. */
  onWidth: (width: number) => void;
  onFullScreen?: () => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const [space, setSpace] = useState<number | undefined>(undefined);
  /** The width while the edge is dragged, shown before it is kept. */
  const [dragged, setDragged] = useState<number | null>(null);
  const drag = useRef<{ startX: number; startWidth: number; pointer: number } | null>(null);
  const shown = clampPaneWidth(dragged ?? width, space);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSpace(el.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // A drag left running when the pane closes would keep the width it reached unkept.
  useEffect(() => {
    if (pane === null) {
      drag.current = null;
      setDragged(null);
    }
  }, [pane]);

  const settle = (next: number) => {
    const kept = clampPaneWidth(next, space);
    if (kept !== width) onWidth(kept);
  };

  return (
    <div ref={box} className={`mfp-split${dragged !== null ? " dragging" : ""}`}>
      <div className="mfp-list">{children}</div>
      {pane !== null && (
        <>
          <div
            className="mfp-edge"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("myFilesPanes.resize")}
            aria-valuemin={PANE_MIN}
            aria-valuemax={clampPaneWidth(Number.POSITIVE_INFINITY, space)}
            aria-valuenow={shown}
            tabIndex={0}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { startX: e.clientX, startWidth: shown, pointer: e.pointerId };
              setDragged(shown);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.pointer !== e.pointerId) return;
              setDragged(clampPaneWidth(d.startWidth + d.startX - e.clientX, space));
            }}
            onPointerUp={(e) => {
              const d = drag.current;
              if (!d || d.pointer !== e.pointerId) return;
              drag.current = null;
              settle(d.startWidth + d.startX - e.clientX);
              setDragged(null);
            }}
            onPointerCancel={() => {
              drag.current = null;
              setDragged(null);
            }}
            onDoubleClick={() => settle(Number.NaN)}
            onKeyDown={(e) => {
              const next = resizeByKey(shown, e.key, e.shiftKey, space);
              if (next === null) return;
              e.preventDefault();
              e.stopPropagation();
              settle(next);
            }}
          />
          <section
            ref={paneRef}
            className="mfp-pane"
            style={{ width: shown }}
            aria-label={title}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              onClose();
            }}
          >
            <TooltipLayer within={paneRef} />
            <header className="mfp-panehead">
              {icon && <span className="mfp-paneicon">{icon}</span>}
              <span className="mfp-panetitle" data-tip={title}>
                {title}
              </span>
              {actions}
              {onFullScreen && (
                <button
                  className="ad-close"
                  data-tip={t("myFilesPanes.fullScreen")}
                  aria-label={t("myFilesPanes.fullScreen")}
                  onClick={onFullScreen}
                  onKeyDown={keepKeys}
                >
                  <FullscreenIcon size={18} />
                </button>
              )}
              <button className="ad-close" data-tip={t("common.close")} aria-label={t("common.close")} onClick={onClose} onKeyDown={keepKeys}>
                <CloseIcon size={18} />
              </button>
            </header>
            <div className="mfp-panebody">{pane}</div>
          </section>
        </>
      )}
    </div>
  );
}
