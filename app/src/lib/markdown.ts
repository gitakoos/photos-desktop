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

// A Markdown file as HTML the viewer can show: HTML written in the file is shown as text,
// a picture as its description, and a link carries its address in `data-link` with no `href`,
// so nothing in the file loads, runs or takes the window anywhere. DOMPurify goes over the
// result again in the window.

import { Lexer, Marked, type Tokens } from "marked";

/** The largest source drawn as Markdown; a larger one is shown as its plain text. */
export const MARKDOWN_MAX = 256 * 1024;
/** The longest run of indentation, quote and list markers a line may open with. */
const LINE_PREFIX_MAX = 200;
/** The most emphasis markers one run of inline text may hold; the parser's work grows with their square. */
const INLINE_MARKERS_MAX = 1000;

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Whether `href` is a bare `mailto:local@domain` and nothing more, by the same rule the host opens it with. */
export function isMailLink(href: string): boolean {
  if (!href.startsWith("mailto:")) return false;
  const address = href.slice("mailto:".length);
  const at = address.indexOf("@");
  if (at < 0) return false;
  const local = address.slice(0, at);
  const labels = address.slice(at + 1).split(".");
  return (
    address.length <= 254 &&
    local.length > 0 &&
    local.length <= 64 &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..") &&
    /^[A-Za-z0-9._+-]+$/.test(local) &&
    labels.length >= 2 &&
    labels.every((label) => label.length > 0 && label.length <= 63 && !label.startsWith("-") && !label.endsWith("-") && /^[A-Za-z0-9-]+$/.test(label))
  );
}

/** A link's address when it may be opened: http or https in its normal written form, or a bare mail address as written. */
export function webLink(href: string): string | null {
  if (isMailLink(href)) return href;
  try {
    const url = new URL(href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

const marked = new Marked({
  gfm: true,
  async: false,
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }: Tokens.Link) {
      const inner = this.parser.parseInline(tokens);
      const to = webLink(href);
      if (!to) return `<span>${inner}</span>`;
      const tip = escapeHtml(title || to);
      return `<a data-link="${escapeHtml(to)}" title="${tip}">${inner}</a>`;
    },
    image({ text }: Tokens.Image) {
      return text ? `<span class="md-img">${escapeHtml(text)}</span>` : "";
    },
    checkbox({ checked }: Tokens.Checkbox) {
      return checked ? "☑ " : "☐ ";
    },
  },
});

const PREFIX = /^(?:[ \t>]|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))*/;
const LINE_END = /\r\n|\r|\n/;

function deeplyNested(source: string): boolean {
  for (const line of source.split(LINE_END)) {
    if (line.length <= LINE_PREFIX_MAX || !line.trim()) continue;
    if ((PREFIX.exec(line.slice(0, LINE_PREFIX_MAX + 12))?.[0].length ?? 0) > LINE_PREFIX_MAX) return true;
  }
  return false;
}

function markerCount(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 42 || c === 95) n++;
  }
  return n;
}

/**
 * Whether `source` is drawn as Markdown: small enough, not nested past what the parser recurses
 * through, and with no stretch of inline text that would take the parser seconds.
 */
export function markdownDrawable(source: string): boolean {
  if (source.length > MARKDOWN_MAX || deeplyNested(source)) return false;
  try {
    const lexer = new Lexer({ gfm: true });
    lexer.blockTokens(source.replace(/\r\n|\r/g, "\n"), []);
    return lexer.inlineQueue.every((run) => markerCount(run.src) <= INLINE_MARKERS_MAX);
  } catch {
    return false;
  }
}

/** The source as plain preformatted text. */
export function plainHtml(source: string): string {
  return `<pre>${escapeHtml(source)}</pre>`;
}

/** The Markdown source as HTML, with nothing in it that loads, runs or navigates; plain text for one that cannot be drawn safely. */
export function markdownHtml(source: string): string {
  if (!markdownDrawable(source)) return plainHtml(source);
  try {
    return marked.parse(source, { async: false });
  } catch {
    return plainHtml(source);
  }
}

/** What DOMPurify keeps of that HTML: no styles, ids, classes of the file's own, forms or media. */
export const PURIFY_CONFIG = {
  FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "img", "picture", "video", "audio", "iframe", "object", "embed", "svg", "math", "link", "meta", "base"],
  FORBID_ATTR: ["style", "id", "href", "src", "srcset", "action", "formaction", "xlink:href"],
  ALLOWED_URI_REGEXP: /^$/,
};
