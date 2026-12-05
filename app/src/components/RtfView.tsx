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

import { useEffect, useState, type ReactNode } from "react";
import type { RtfDocument, RtfRun } from "../lib/office/rtf";
import { parseOffThread } from "../lib/office/parseClient";
import { DocOpening } from "./DocLoading";

function run(r: RtfRun, i: number): ReactNode {
  let node: ReactNode = r.text;
  if (r.bold) node = <strong>{node}</strong>;
  if (r.italic) node = <em>{node}</em>;
  if (r.underline) node = <u>{node}</u>;
  return <span key={i}>{node}</span>;
}

/** A Rich Text file drawn read only from its plain runs; its line breaks and tabs are kept as written. */
export default function RtfView({ bytes, zoom, onFailed }: { bytes: Uint8Array; zoom: number; onFailed: () => void }) {
  const [doc, setDoc] = useState<RtfDocument | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    setDoc(null);
    parseOffThread({ kind: "rtf", bytes }, stop.signal)
      .then(setDoc)
      .catch(() => !stop.signal.aborted && onFailed());
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes]);

  if (!doc) return <DocOpening />;
  return (
    <div className="dv-scroll">
      <div className="dv-sheet" style={{ zoom }}>
        <div className="dv-md dv-rtf">
          {doc.paragraphs.map((p, i) => (
            <p key={i}>{p.runs.length ? p.runs.map(run) : " "}</p>
          ))}
        </div>
      </div>
    </div>
  );
}
