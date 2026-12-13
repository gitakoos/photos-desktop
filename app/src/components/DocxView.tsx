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
import { parseAsync, renderDocument, type HElement } from "docx-preview";
import DOMPurify from "dompurify";
import { checkDocx } from "../lib/office/docxCheck";
import { pageFit, widestPage } from "../lib/office/docxFit";
import { DocOpening } from "./DocLoading";

/** What the frame may load: its own styles and the pictures carried inside the file, nothing else. */
const FRAME_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

/**
 * docx-preview's element maker, building in a document of its own that loads nothing: a
 * picture made in the window's document would start loading the moment its source is set.
 */
function inertMaker(doc: Document) {
  const make = (elem: HElement | Node | string): Node => {
    if (typeof elem === "string") return doc.createTextNode(elem);
    if (elem instanceof Node) return elem;
    const { ns, tagName, className, style, children, ...props } = elem;
    if (tagName === "#fragment") {
      const frag = doc.createDocumentFragment();
      children?.forEach((c) => frag.appendChild(make(c)));
      return frag;
    }
    if (tagName === "#comment") return doc.createComment("");
    const el = ns ? doc.createElementNS(ns, tagName) : doc.createElement(tagName);
    if (className) el.setAttribute("class", className);
    if (typeof style === "string") el.setAttribute("style", style);
    else if (style) Object.assign((el as HTMLElement).style, style);
    for (const [key, value] of Object.entries(props)) if (value !== undefined) (el as unknown as Record<string, unknown>)[key] = value;
    children?.forEach((c) => el.appendChild(make(c)));
    return el;
  };
  return make;
}

const purify = DOMPurify(window);
purify.addHook("uponSanitizeAttribute", (_node, data) => {
  if (data.attrName === "href" || data.attrName === "xlink:href") data.keepAttr = false;
  if (data.attrName === "src" && !data.attrValue.startsWith("data:image/")) data.keepAttr = false;
});

/** The window's colours the frame takes on, since it cannot read the window's own. */
type FrameLook = { ground: string; thumb: string; scheme: string };

/** A colour taken from the window's style as it is written, or `fallback` for anything that is not a plain colour. */
function plainColour(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return /^[#\w(),.\s%-]+$/.test(value) && value ? value : fallback;
}

/** The frame's colours as the window paints them now. */
function readLook(): FrameLook {
  const scheme = getComputedStyle(document.documentElement).colorScheme.includes("dark") ? "dark" : "light";
  return { ground: plainColour("--viewer-chrome", "transparent"), thumb: plainColour("--border", "#2c2c2e"), scheme };
}

/** The frame's colours, read again whenever the theme changes. */
function useFrameLook(): FrameLook {
  const [look, setLook] = useState(readLook);
  useEffect(() => {
    const watch = new MutationObserver(() =>
      setLook((was) => {
        const now = readLook();
        return now.ground === was.ground && now.thumb === was.thumb && now.scheme === was.scheme ? was : now;
      }),
    );
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
    return () => watch.disconnect();
  }, []);
  return look;
}

/** The Word file as one HTML page with no script, link or outside address left in it, and the width of its widest page. */
async function wordPage(bytes: Uint8Array, look: FrameLook): Promise<{ html: string; pageWidth: number | null }> {
  const options = {
    useBase64URL: true,
    renderAltChunks: false,
    ignoreFonts: true,
    experimental: false,
    renderComments: false,
    renderChanges: false,
    inWrapper: true,
    breakPages: true,
  };
  await checkDocx(bytes);
  const parsed = await parseAsync(bytes, options);
  const inert = document.implementation.createHTMLDocument("");
  const nodes = await renderDocument(parsed, { ...options, h: inertMaker(inert) });
  const holder = inert.createElement("div");
  for (const node of nodes) holder.appendChild(node);
  const pageWidth = widestPage([...holder.querySelectorAll<HTMLElement>("section.docx")].map((page) => page.style.width));
  const body = purify.sanitize(holder.innerHTML, {
    ADD_TAGS: ["style"],
    FORCE_BODY: true,
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input", "button", "link", "meta", "base", "video", "audio"],
  });
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><style>html{color-scheme:${look.scheme};scrollbar-width:thin;scrollbar-color:${look.thumb} transparent}html,body{margin:0;background:${look.ground}}.docx-wrapper{background:transparent!important;align-items:flex-start!important;min-width:max-content;box-sizing:border-box}.docx-wrapper>section.docx{margin-left:auto!important;margin-right:auto!important}</style></head><body>${body}</body></html>`;
  return { html, pageWidth };
}

/** What the frame's own scroll bar takes of its width. */
const SCROLLBAR_ROOM = 16;

/** A Word file, drawn in a frame that runs no script and reaches nothing outside it. */
export default function DocxView({ bytes, zoom, onFailed }: { bytes: Uint8Array; zoom: number; onFailed: () => void }) {
  const [page, setPage] = useState<{ html: string; pageWidth: number | null } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  const look = useFrameLook();

  useEffect(() => {
    let alive = true;
    void wordPage(bytes, look)
      .then((made) => alive && setPage(made))
      .catch(() => alive && onFailed());
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes, look]);

  const drawn = page !== null;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setBoxWidth(el.clientWidth));
    watch.observe(el);
    setBoxWidth(el.clientWidth);
    return () => watch.disconnect();
  }, [drawn]);

  if (page === null) return <DocOpening />;
  // Scaled as a whole, so a zoom neither reloads the page nor loses the place read to; a page wider than the pane is first shrunk to fit it.
  const scale = zoom * pageFit(boxWidth - SCROLLBAR_ROOM, page.pageWidth);
  return (
    <div className="dv-framebox" ref={box}>
      <iframe
        className="dv-frame"
        sandbox=""
        srcDoc={page.html}
        title=""
        referrerPolicy="no-referrer"
        style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})` }}
      />
    </div>
  );
}
