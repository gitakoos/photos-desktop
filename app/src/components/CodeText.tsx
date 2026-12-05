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

import { useEffect, useState } from "react";
import type { HighlightToken } from "../lib/highlight";
import { highlight } from "../lib/highlight";
import { parseOffThread } from "../lib/office/parseClient";
import "../styles/Highlight.css";

/** Up to this size a text is coloured at once; a larger one is coloured in a worker, shown plain until then. */
export const HIGHLIGHT_HERE_MAX = 64 * 1024;

/** The tokens of a text in a language, coloured here or in a worker by its size; null while the worker runs. */
export function useHighlight(text: string, lang: string | null): HighlightToken[][] | null {
  const here = lang !== null && text.length <= HIGHLIGHT_HERE_MAX;
  const [far, setFar] = useState<{ text: string; lines: HighlightToken[][] } | null>(null);
  useEffect(() => {
    if (lang === null || here) return;
    const stop = new AbortController();
    parseOffThread({ kind: "highlight", text, lang }, stop.signal)
      .then((lines) => setFar({ text, lines }))
      .catch(() => {});
    return () => stop.abort();
  }, [text, lang, here]);
  if (lang === null) return null;
  if (here) return highlight(text, lang);
  return far?.text === text ? far.lines : null;
}

/** Lines of tokens as text in coloured spans; the file's own text never becomes markup. */
export function TokenLines({ lines }: { lines: HighlightToken[][] }) {
  return (
    <>
      {lines.map((line, i) => (
        <span key={i}>
          {line.map((tok, j) => (tok.kind === "plain" ? tok.text : <span key={j} className={`hl-${tok.kind}`}>{tok.text}</span>))}
          {i < lines.length - 1 ? "\n" : null}
        </span>
      ))}
    </>
  );
}

/** A text file drawn with its language coloured, or plain when the language is not known or while it is coloured. */
export function CodeText({ text, lang, className = "dv-text" }: { text: string; lang: string | null; className?: string }) {
  const lines = useHighlight(text, lang);
  return <pre className={className}>{lines ? <TokenLines lines={lines} /> : text}</pre>;
}
