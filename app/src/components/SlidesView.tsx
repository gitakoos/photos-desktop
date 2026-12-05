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

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Deck, Slide, SlideParagraph, SlideRun } from "../lib/office/slides";
import { parseOffThread } from "../lib/office/parseClient";
import { useT } from "../lib/i18n";
import { DocOpening } from "./DocLoading";
import { CloseIcon, SlideshowIcon } from "./icons";

/** The widest a slide is drawn at 100%, in CSS pixels, however wide the window. */
const FIT_MAX = 1100;
const DEFAULT_SIZE_PT = 18;

/** Whether a background is dark enough that text with no colour of its own reads as white. */
function isDark(color: string | undefined): boolean {
  if (!color) return false;
  const n = parseInt(color.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 110;
}

function runs(list: SlideRun[]): ReactNode[] {
  return list.map((run, i) => {
    if ("lineBreak" in run) return <br key={i} />;
    const style: CSSProperties = {
      fontWeight: run.bold ? 700 : undefined,
      fontStyle: run.italic ? "italic" : undefined,
      textDecoration: run.underline ? "underline" : undefined,
      fontSize: run.sizePt,
      color: run.color,
    };
    return (
      <span key={i} style={style}>
        {run.text}
      </span>
    );
  });
}

function paragraph(p: SlideParagraph, i: number): ReactNode {
  return (
    <p key={i} className="sv-p" style={{ textAlign: p.align, marginLeft: p.level ? p.level * 24 : undefined }}>
      {p.bullet && <span className="sv-bullet">{"•"}</span>}
      {p.runs.length ? runs(p.runs) : " "}
    </p>
  );
}

/** One slide drawn at its own size in points, scaled to `width` pixels. */
function SlideFace({ deck, slide, width }: { deck: Deck; slide: Slide; width: number }) {
  const scale = width / deck.widthPt;
  return (
    <div className="sv-frame" style={{ width, height: deck.heightPt * scale }}>
      <div
        className="sv-slide"
        style={{
          width: deck.widthPt,
          height: deck.heightPt,
          transform: `scale(${scale})`,
          background: slide.background ?? "#ffffff",
          color: isDark(slide.background) ? "#ffffff" : "#000000",
          fontSize: DEFAULT_SIZE_PT,
        }}
      >
        {slide.items.map((item, i) => {
          const box: CSSProperties = { left: item.x, top: item.y, width: item.w, height: item.h };
          return item.kind === "image" ? (
            <img key={i} className="sv-img" style={box} src={item.src} alt="" draggable={false} />
          ) : (
            <div key={i} className="sv-text" style={box}>
              {item.paragraphs.map(paragraph)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The slides one at a time over the whole screen: arrows, space or a click go on, Escape leaves. */
function SlideShow({ deck, start, onClose }: { deck: Deck; start: number; onClose: () => void }) {
  const t = useT();
  const [at, setAt] = useState(start);
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const last = deck.slides.length - 1;

  useEffect(() => {
    const resize = () => setView({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", resize);
    ref.current?.focus();
    // The window goes full screen as the viewer's own full-screen button takes it, and back only if it was not already.
    const win = getCurrentWindow();
    const already = window.innerWidth >= window.screen.width && window.innerHeight >= window.screen.height;
    const madeFull: Promise<boolean> = already
      ? Promise.resolve(false)
      : win
          .setFullscreen(true)
          .then(() => true)
          .catch(() => false);
    return () => {
      window.removeEventListener("resize", resize);
      void madeFull.then((made) => (made ? win.setFullscreen(false) : undefined)).catch(() => {});
    };
  }, []);

  useEffect(() => {
    // Taken before the viewer sees them, so the arrows walk the slides rather than the folder.
    function onKey(e: KeyboardEvent) {
      const step: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, " ": 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1 };
      if (e.key === "Escape") close.current();
      else if (e.key === "Home") setAt(0);
      else if (e.key === "End") setAt(last);
      else if (e.key in step) setAt((n) => Math.min(last, Math.max(0, n + step[e.key])));
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [last]);

  const width = Math.min(view.w, (view.h * deck.widthPt) / deck.heightPt);
  return createPortal(
    <div
      ref={ref}
      className="sv-show"
      tabIndex={-1}
      role="dialog"
      aria-label={t("slides.slideOf", { n: at + 1, total: deck.slides.length })}
      onClick={() => setAt((n) => Math.min(last, n + 1))}
    >
      <SlideFace deck={deck} slide={deck.slides[at]} width={width} />
      <span className="sv-count">
        {at + 1} / {deck.slides.length}
      </span>
      <button
        className="sv-exit"
        aria-label={t("common.close")}
        onClick={(e) => {
          e.stopPropagation();
          close.current();
        }}
      >
        <CloseIcon size={18} />
      </button>
    </div>,
    document.body,
  );
}

/** A presentation drawn by the window itself from its slides' text, pictures and colours, with a slideshow. */
export default function SlidesView({ bytes, format, zoom, onFailed }: { bytes: Uint8Array; format: "pptx" | "odp"; zoom: number; onFailed: () => void }) {
  const t = useT();
  const [deck, setDeck] = useState<Deck | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const [fit, setFit] = useState(900);
  const scroller = useRef<HTMLDivElement>(null);
  const failed = useRef(onFailed);
  failed.current = onFailed;

  useEffect(() => {
    const stop = new AbortController();
    setDeck(null);
    parseOffThread({ kind: "slides", format, bytes }, stop.signal)
      .then((got) => (got.slides.length > 0 ? setDeck(got) : failed.current()))
      .catch(() => !stop.signal.aborted && failed.current());
    return () => stop.abort();
  }, [bytes, format]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const inner = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (inner > 0) setFit(Math.min(FIT_MAX, inner));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [deck]);

  if (!deck) return <DocOpening />;
  return (
    <div className="sv-stage">
      <div className="dv-scroll sv-scroll" ref={scroller}>
        <div className="sv-deck">
          {deck.slides.map((slide, i) => (
            <div key={i} className="sv-item" aria-label={t("slides.slideOf", { n: i + 1, total: deck.slides.length })} onDoubleClick={() => setPlaying(i)}>
              <SlideFace deck={deck} slide={slide} width={fit * zoom} />
              <span className="sv-num">{i + 1}</span>
            </div>
          ))}
        </div>
      </div>
      <button className="sv-play" onClick={() => setPlaying(0)}>
        <SlideshowIcon size={16} />
        {t("slides.play")}
      </button>
      {playing !== null && <SlideShow deck={deck} start={playing} onClose={() => setPlaying(null)} />}
    </div>
  );
}
