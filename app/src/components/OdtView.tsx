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

import { createElement, useEffect, useState, type ReactNode } from "react";
import type { Block, Run } from "../lib/office/odt";
import { parseOffThread } from "../lib/office/parseClient";
import { DocOpening } from "./DocLoading";

function runs(list: Run[]): ReactNode[] {
  return list.map((run, i) => {
    if ("lineBreak" in run) return <br key={i} />;
    if ("image" in run) return <img key={i} className="dv-odt-img" src={run.image} alt="" draggable={false} />;
    let node: ReactNode = run.text;
    if (run.bold) node = <strong>{node}</strong>;
    if (run.italic) node = <em>{node}</em>;
    if (run.underline) node = <u>{node}</u>;
    return <span key={i}>{node}</span>;
  });
}

function blocks(list: Block[]): ReactNode[] {
  return list.map((block, i) => {
    switch (block.kind) {
      case "heading":
        return createElement(`h${block.level}`, { key: i }, runs(block.runs));
      case "paragraph":
        return <p key={i}>{block.runs.length ? runs(block.runs) : " "}</p>;
      case "list":
        return createElement(
          block.ordered ? "ol" : "ul",
          { key: i },
          block.items.map((item, j) => <li key={j}>{blocks(item)}</li>),
        );
      case "table":
        return (
          <table key={i}>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>{blocks(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
    }
  });
}

/** An OpenDocument text drawn by the window itself, from plain blocks: no markup of the file's own reaches the page. */
export default function OdtView({ bytes, zoom, onFailed }: { bytes: Uint8Array; zoom: number; onFailed: () => void }) {
  const [doc, setDoc] = useState<Block[] | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    setDoc(null);
    parseOffThread({ kind: "odt", bytes }, stop.signal)
      .then(setDoc)
      .catch(() => !stop.signal.aborted && onFailed());
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes]);

  if (!doc) return <DocOpening />;
  return (
    <div className="dv-scroll">
      <div className="dv-sheet" style={{ zoom }}>
        <div className="dv-md dv-odt">{blocks(doc)}</div>
      </div>
    </div>
  );
}
