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

import { useEffect, useMemo, useRef, useState } from "react";
import { decodeText, sheetFormatOf } from "../lib/filePreview";
import { columnName, columnWidths, columnWindow, rowWindow, type Sheet, type Workbook } from "../lib/office/sheet";
import { parseOffThread } from "../lib/office/parseClient";
import { useT } from "../lib/i18n";
import { DocOpening } from "./DocLoading";

/** Past this many cells a sheet draws only the rows and columns in view. */
const DRAW_ALL_MAX = 20_000;
/** The height of a row when only the rows in view are drawn, in the grid's own pixels. */
const ROW_PX = 26;
const HEAD_PX = 56;

/** A spreadsheet as a grid, a sheet at a time, read for viewing only. */
export default function SheetView({ bytes, name, zoom, onFailed }: { bytes: Uint8Array; name: string; zoom: number; onFailed: () => void }) {
  const t = useT();
  const [book, setBook] = useState<Workbook | null>(null);
  const [at, setAt] = useState(0);

  useEffect(() => {
    const stop = new AbortController();
    setBook(null);
    setAt(0);
    const format = sheetFormatOf(name);
    const text = format === "csv" || format === "tsv" ? (decodeText(bytes)?.text ?? null) : undefined;
    if (text === null) {
      onFailed();
      return;
    }
    parseOffThread({ kind: "sheet", format, bytes, text }, stop.signal)
      .then((got) => {
        if (got.sheets.length === 0) onFailed();
        else setBook(got);
      })
      .catch(() => !stop.signal.aborted && onFailed());
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes, name]);

  if (!book) return <DocOpening />;
  const index = Math.min(at, book.sheets.length - 1);
  const sheet = book.sheets[index];
  const width = sheet.rows.reduce((most, r) => Math.max(most, r.length), 0);
  const note = sheet.capped ? t("docViewer.sheetCapped") : sheet.truncated ? t("docViewer.sheetTruncated") : null;
  return (
    <div className="dv-sheetview">
      {sheet.rows.length * width > DRAW_ALL_MAX ? (
        <WindowedGrid key={index} sheet={sheet} width={width} zoom={zoom} note={note} />
      ) : (
        <div className="dv-grid-scroll">
          <table className="dv-grid" style={{ zoom }}>
            <thead>
              <tr>
                <th className="dv-corner" />
                {Array.from({ length: width }, (_, i) => (
                  <th key={i}>{columnName(i)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row, r) => (
                <tr key={r}>
                  <th>{r + 1}</th>
                  {Array.from({ length: width }, (_, c) => (
                    <td key={c}>{row[c] ?? ""}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {sheet.rows.length === 0 && <div className="dv-loading">{t("docViewer.emptySheet")}</div>}
          {note && <div className="dv-grid-note">{note}</div>}
        </div>
      )}
      {book.sheets.length > 1 && (
        <div className="dv-tabs" role="tablist">
          {book.sheets.map((s, i) => (
            <button key={i} role="tab" aria-selected={i === index} className={`dv-tab${i === index ? " on" : ""}`} onClick={() => setAt(i)}>
              {s.name || columnName(i)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A large sheet with only the rows and columns in view drawn, so its size does not slow the
 * window. Rows keep one height and columns a width set once, so nothing moves while it scrolls.
 */
function WindowedGrid({ sheet, width, zoom, note }: { sheet: Sheet; width: number; zoom: number; note: string | null }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, height: 800, width: 1200 });
  const widths = useMemo(() => columnWidths(sheet.rows, width), [sheet, width]);
  const edges = useMemo(() => widths.reduce((out, w) => (out.push(out[out.length - 1] + w), out), [0]), [widths]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setView({ top: el.scrollTop, left: el.scrollLeft, height: el.clientHeight, width: el.clientWidth });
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
  }, []);

  // The scroll position is in the frame's pixels; the grid inside it is scaled by the zoom.
  const scale = zoom > 0 ? zoom : 1;
  const rows = rowWindow(view.top / scale - ROW_PX, view.height / scale, ROW_PX, sheet.rows.length);
  const cols = columnWindow(edges, view.left / scale - HEAD_PX, view.width / scale);
  const before = edges[cols.first];
  const after = edges[edges.length - 1] - edges[cols.last + 1];
  const shown = Array.from({ length: cols.last - cols.first + 1 }, (_, i) => cols.first + i);
  const span = shown.length + 1 + (before > 0 ? 1 : 0) + (after > 0 ? 1 : 0);

  return (
    <div className="dv-grid-scroll" ref={scroller}>
      <table className="dv-grid" style={{ zoom, tableLayout: "fixed", width: HEAD_PX + edges[edges.length - 1] }}>
        <colgroup>
          <col style={{ width: HEAD_PX }} />
          {before > 0 && <col style={{ width: before }} />}
          {shown.map((c) => (
            <col key={c} style={{ width: widths[c] }} />
          ))}
          {after > 0 && <col style={{ width: after }} />}
        </colgroup>
        <thead>
          <tr style={{ height: ROW_PX }}>
            <th className="dv-corner" />
            {before > 0 && <th />}
            {shown.map((c) => (
              <th key={c}>{columnName(c)}</th>
            ))}
            {after > 0 && <th />}
          </tr>
        </thead>
        <tbody>
          {rows.first > 0 && (
            <tr style={{ height: rows.first * ROW_PX }}>
              <td colSpan={span} style={{ padding: 0, border: 0 }} />
            </tr>
          )}
          {Array.from({ length: rows.last - rows.first + 1 }, (_, i) => {
            const r = rows.first + i;
            const row = sheet.rows[r];
            return (
              <tr key={r} style={{ height: ROW_PX }}>
                <th>{r + 1}</th>
                {before > 0 && <td />}
                {shown.map((c) => (
                  <td key={c}>{oneLine(row[c] ?? "")}</td>
                ))}
                {after > 0 && <td />}
              </tr>
            );
          })}
          {rows.last < sheet.rows.length - 1 && (
            <tr style={{ height: (sheet.rows.length - 1 - rows.last) * ROW_PX }}>
              <td colSpan={span} style={{ padding: 0, border: 0 }} />
            </tr>
          )}
        </tbody>
      </table>
      {note && <div className="dv-grid-note">{note}</div>}
    </div>
  );
}

/** A cell's text on one line, so every drawn row keeps the same height. */
const oneLine = (text: string) => (text.includes("\n") ? text.replace(/\r?\n/g, " ") : text);
