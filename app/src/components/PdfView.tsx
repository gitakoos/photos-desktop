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

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDF_PAGES_MAX, PDF_TIMED_OUT, openPdf, pdfLockOf, resetPdfWorker, shownPages, withTimeout } from "../lib/pdfOpen";
import { useT } from "../lib/i18n";
import { DocOpening } from "./DocLoading";
import { PasswordPrompt } from "./PasswordPrompt";

/** The widest a page is drawn at 100%, in CSS pixels, however wide the window. */
const FIT_MAX = 1100;
/** The most pixels a page's canvas holds, so a deep zoom cannot ask for a canvas the webview refuses or that fills the memory. */
const CANVAS_PIXELS = 16_000_000;
/** How long a zoom rests before the pages are drawn again at its size; until then the last drawing is stretched. */
const REDRAW_MS = 160;
/** The gap between pages, as the page list's style sets it. */
const GAP_PX = 16;
/** How far past the view pages are kept, in CSS pixels. */
const MARGIN_PX = 1600;

type PageSize = { w: number; h: number };

/** The pages, by index, whose box lies within `margin` of the view from `top` to `top + height`, given each page's height and the gap between them. */
function pageWindow(heights: number[], top: number, height: number, margin: number): { first: number; last: number } {
  let y = 0;
  let first = -1;
  let last = -1;
  for (let i = 0; i < heights.length; i++) {
    const bottom = y + heights[i];
    if (bottom >= top - margin && y <= top + height + margin) {
      if (first < 0) first = i;
      last = i;
    } else if (first >= 0) break;
    y = bottom + GAP_PX;
  }
  return first < 0 ? { first: 0, last: Math.min(heights.length - 1, 0) } : { first, last };
}

/** A PDF's pages, only those near the view kept and drawn. Calls `onFailed` when the file will not open. */
export default function PdfView({ bytes, zoom, onFailed }: { bytes: Uint8Array; zoom: number; onFailed: () => void }) {
  const t = useT();
  const [cut, setCut] = useState(false);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  // At 100% the widest page fills the width the viewer gives it.
  const [fit, setFit] = useState(900);
  const [view, setView] = useState({ top: 0, height: 1000 });
  const [drawn, setDrawn] = useState(zoom);
  const stuck = useRef(false);
  const [locked, setLocked] = useState<"needed" | "wrong" | null>(null);
  // Each try is its own object, so the same password typed again opens again.
  const [tried, setTried] = useState<{ password: string } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDrawn(zoom), REDRAW_MS);
    return () => clearTimeout(t);
  }, [zoom]);
  const failed = useRef(onFailed);
  failed.current = onFailed;

  useEffect(() => {
    const task = openPdf(bytes, tried?.password);
    let alive = true;
    void withTimeout(
      task.promise.then(async (opened) => {
        const first = await opened.getPage(1);
        return { opened, view: first.getViewport({ scale: 1 }) };
      }),
    )
      .then(({ opened, view }) => {
        if (!alive) return;
        setLocked(null);
        setSizes(Array.from({ length: shownPages(opened.numPages) }, () => ({ w: view.width, h: view.height })));
        setCut(!(opened.numPages <= PDF_PAGES_MAX));
        setDoc(opened);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        const lock = pdfLockOf(e);
        if (lock) return setLocked(lock);
        stuck.current = true;
        failed.current();
      });
    return () => {
      alive = false;
      void task.destroy();
      if (stuck.current) resetPdfWorker();
    };
  }, [bytes, tried]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const style = getComputedStyle(el);
      const inner = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (inner > 0) setFit(Math.min(FIT_MAX, inner));
      setView({ top: el.scrollTop - parseFloat(style.paddingTop), height: el.clientHeight });
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", later, { passive: true });
    const seen = new ResizeObserver(later);
    seen.observe(el);
    return () => {
      el.removeEventListener("scroll", later);
      seen.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [doc]);

  if (locked) {
    return (
      <PasswordPrompt
        message={t("lock.pdf")}
        wrong={locked === "wrong"}
        submitLabel={t("lock.open")}
        onSubmit={(password) => {
          setLocked(null);
          setTried({ password });
        }}
      />
    );
  }
  if (!doc) return <DocOpening />;
  const widest = Math.max(1, ...sizes.map((s) => s.w));
  const widths = sizes.map((s) => (fit * zoom * s.w) / widest);
  const heights = sizes.map((s, i) => (widths[i] * s.h) / Math.max(1, s.w));
  const near = pageWindow(heights, view.top, view.height, MARGIN_PX);
  const sum = (from: number, to: number) => {
    let total = 0;
    for (let i = from; i < to; i++) total += heights[i] + GAP_PX;
    return total;
  };
  const above = sum(0, near.first) - GAP_PX;
  const below = sum(near.last + 1, sizes.length) - GAP_PX;
  const shown = Array.from({ length: near.last - near.first + 1 }, (_, k) => near.first + k);
  return (
    <div className="dv-scroll" ref={scroller}>
      <div className="dv-pages">
        {above > 0 && <div style={{ height: above, flex: "none" }} />}
        {shown.map((i) => (
          <PdfPage
            key={i}
            doc={doc}
            number={i + 1}
            size={sizes[i]}
            width={widths[i]}
            drawWidth={(fit * drawn * sizes[i].w) / widest}
            onStuck={() => (stuck.current = true)}
            onSize={(real) =>
              setSizes((before) => (before[i].w === real.w && before[i].h === real.h ? before : before.map((s, j) => (j === i ? real : s))))
            }
          />
        ))}
        {below > 0 && <div style={{ height: below, flex: "none" }} />}
      </div>
      {cut && <div className="dv-grid-note" style={{ textAlign: "center" }}>{t("docViewer.pdfTruncated")}</div>}
    </div>
  );
}

function PdfPage({
  doc,
  number,
  size,
  width,
  drawWidth,
  onSize,
  onStuck,
}: {
  doc: PDFDocumentProxy;
  number: number;
  size: PageSize;
  /** How wide the page shows now, in CSS pixels. */
  width: number;
  /** How wide it is drawn: the width once the zoom has rested. */
  drawWidth: number;
  onSize: (size: PageSize) => void;
  /** Told when drawing the page did not finish in time. */
  onStuck: () => void;
}) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [broken, setBroken] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let page: PDFPageProxy | null = null;
    let render: { cancel: () => void; promise: Promise<void> } | null = null;
    let alive = true;
    setBroken(false);
    const drawing = doc.getPage(number).then((got) => {
      if (!alive || !canvas.current) return;
      page = got;
      const plain = got.getViewport({ scale: 1 });
      onSize({ w: plain.width, h: plain.height });
      const wanted = (drawWidth * (window.devicePixelRatio || 1)) / plain.width;
      const scale = Math.min(wanted, Math.sqrt(CANVAS_PIXELS / (plain.width * plain.height)));
      const viewport = got.getViewport({ scale });
      // Drawn aside and copied in at once, so the page never goes blank while it is drawn again.
      const aside = document.createElement("canvas");
      aside.width = Math.ceil(viewport.width);
      aside.height = Math.ceil(viewport.height);
      render = got.render({ canvas: aside, viewport });
      return render.promise.then(() => {
        const target = canvas.current;
        if (!alive || !target) return;
        target.width = aside.width;
        target.height = aside.height;
        target.getContext("2d")?.drawImage(aside, 0, 0);
        aside.width = 0;
      });
    });
    void withTimeout(drawing).catch((e: unknown) => {
      if (!alive) return;
      render?.cancel();
      if (e instanceof Error && e.message === PDF_TIMED_OUT) onStuck();
      setBroken(true);
    });
    return () => {
      alive = false;
      render?.cancel();
      page?.cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, number, Math.round(drawWidth), attempt]);

  return (
    <div className="dv-page" style={{ width, aspectRatio: `${size.w} / ${size.h}` }}>
      <canvas ref={canvas} />
      {broken && (
        <button
          type="button"
          className="dv-tab"
          style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)" }}
          onClick={() => setAttempt((n) => n + 1)}
        >
          {t("myFilesView.retry")}
        </button>
      )}
    </div>
  );
}
