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

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import { PURIFY_CONFIG, markdownHtml, plainHtml, webLink } from "../lib/markdown";
import { parseOffThread } from "../lib/office/parseClient";
import { fenceLang, highlight, type HighlightToken } from "../lib/highlight";
import { HIGHLIGHT_HERE_MAX } from "./CodeText";
import "../styles/Highlight.css";

/** A code block's text put back as coloured spans, built as text nodes so nothing of the file becomes markup. */
function paint(code: HTMLElement, lines: HighlightToken[][]): void {
  const out = document.createDocumentFragment();
  lines.forEach((line, i) => {
    for (const tok of line) {
      if (tok.kind === "plain") out.append(tok.text);
      else {
        const span = document.createElement("span");
        span.className = `hl-${tok.kind}`;
        span.textContent = tok.text;
        out.append(span);
      }
    }
    if (i < lines.length - 1) out.append("\n");
  });
  code.replaceChildren(out);
}

const purify = DOMPurify(window);
/** Up to this size a file is drawn at once; a larger one is read in a worker, shown as plain text until it is drawn. */
const DRAW_HERE_MAX = 32 * 1024;

/** A Markdown file drawn; a click on a link opens it in the browser and never moves the window. */
export default function MarkdownView({ source }: { source: string }) {
  const here = source.length <= DRAW_HERE_MAX;
  const [drawn, setDrawn] = useState<{ source: string; html: string } | null>(null);
  useEffect(() => {
    if (here) return;
    const stop = new AbortController();
    void parseOffThread({ kind: "markdown", source }, stop.signal)
      .then((html) => setDrawn({ source, html }))
      .catch(() => !stop.signal.aborted && setDrawn({ source, html: plainHtml(source) }));
    return () => stop.abort();
  }, [here, source]);
  const raw = useMemo(() => (here ? markdownHtml(source) : drawn?.source === source ? drawn.html : plainHtml(source)), [here, source, drawn]);
  const html = useMemo(() => (purify.isSupported ? purify.sanitize(raw, PURIFY_CONFIG) : ""), [raw]);

  const box = useRef<HTMLDivElement>(null);
  // Fenced code that names its language is coloured; a long block is coloured in a worker.
  useLayoutEffect(() => {
    const stop = new AbortController();
    for (const code of box.current?.querySelectorAll<HTMLElement>("pre > code[class*='language-']") ?? []) {
      const lang = fenceLang(/language-(\S+)/.exec(code.className)?.[1] ?? "");
      const text = code.textContent ?? "";
      if (!lang) continue;
      if (text.length <= HIGHLIGHT_HERE_MAX) paint(code, highlight(text, lang));
      else
        void parseOffThread({ kind: "highlight", text, lang }, stop.signal)
          .then((lines) => !stop.signal.aborted && code.isConnected && paint(code, lines))
          .catch(() => {});
    }
    return () => stop.abort();
  }, [html]);

  const click = (e: MouseEvent) => {
    const link = (e.target as HTMLElement).closest<HTMLElement>("[data-link]");
    e.preventDefault();
    const to = link ? webLink(link.dataset.link ?? "") : null;
    if (to) void invoke("open_web_link", { url: to }).catch(() => {});
  };

  return <div ref={box} className="dv-md" onClick={click} onAuxClick={(e) => e.preventDefault()} dangerouslySetInnerHTML={{ __html: html }} />;
}
