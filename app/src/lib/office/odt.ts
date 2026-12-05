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

// An OpenDocument text read for viewing only, as plain blocks the window draws itself: headings,
// paragraphs, lists, tables, bold and italic, and the pictures kept inside the file. Nothing the
// file names outside itself is read.

import { attr, find, kid, kids, localName, parseXml, type XmlNode } from "./xml";
import { openZip, type SafeZip } from "./zip";

export type Run = { text: string; bold?: boolean; italic?: boolean; underline?: boolean } | { image: string } | { lineBreak: true };
export type Block =
  | { kind: "paragraph"; runs: Run[] }
  | { kind: "heading"; level: number; runs: Run[] }
  | { kind: "list"; ordered: boolean; items: Block[][] }
  | { kind: "table"; rows: Block[][][] };

type Look = { bold?: boolean; italic?: boolean; underline?: boolean };

export const IMAGE_MAX = 8 * 1024 * 1024;
export const IMAGES_TOTAL_MAX = 32 * 1024 * 1024;
const BLOCKS_MAX = 20_000;
/** The most text one document shows, all its runs together. */
export const TEXT_MAX = 5_000_000;
/** The most runs one paragraph holds. */
export const RUNS_MAX = 5_000;
/** The most spaces one space element stands for. */
const SPACES_MAX = 1000;

/** The text a document may still show, spent run by run. */
export type TextBudget = { chars: number };
export const textBudget = (): TextBudget => ({ chars: TEXT_MAX });

/** As much of `text` as the budget still holds, spent from it. */
export function spend(budget: TextBudget, text: string): string {
  if (budget.chars <= 0) return "";
  const kept = text.length > budget.chars ? text.slice(0, budget.chars) : text;
  budget.chars -= kept.length;
  return kept;
}

/** The spaces an ODF space element (`text:s`) stands for, spent from the budget. */
export function spaces(budget: TextBudget, count: string | undefined): string {
  const n = Math.min(SPACES_MAX, budget.chars, Math.max(1, Number(count ?? 1) || 1));
  if (n <= 0) return "";
  budget.chars -= n;
  return " ".repeat(n);
}

/** The look each named text style gives, parents followed. */
export function textStyles(...roots: (XmlNode | undefined)[]): Map<string, Look> {
  const own = new Map<string, { look: Look; parent?: string }>();
  for (const root of roots) {
    for (const holder of ["automatic-styles", "styles"]) {
      for (const style of kids(kid(root, holder) ?? (root && localName(root.name) === holder ? root : undefined), "style")) {
        const name = attr(style, "name");
        if (!name) continue;
        const props = kid(style, "text-properties");
        const look: Look = {};
        const weight = attr(props, "font-weight");
        if (weight) look.bold = weight === "bold" || Number(weight) >= 600;
        const slant = attr(props, "font-style");
        if (slant) look.italic = slant === "italic" || slant === "oblique";
        const line = attr(props, "text-underline-style");
        if (line) look.underline = line !== "none";
        own.set(name, { look, parent: attr(style, "parent-style-name") });
      }
    }
  }
  const out = new Map<string, Look>();
  const resolve = (name: string, depth = 0): Look => {
    const found = own.get(name);
    if (!found || depth > 20) return {};
    return { ...(found.parent ? resolve(found.parent, depth + 1) : {}), ...found.look };
  };
  for (const name of own.keys()) out.set(name, resolve(name));
  return out;
}

/** Which list styles number their first level rather than bullet it. */
function numberedLists(...roots: (XmlNode | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const root of roots) {
    for (const holder of ["automatic-styles", "styles"]) {
      for (const list of kids(kid(root, holder), "list-style")) {
        const first = list.children.find((c): c is XmlNode => typeof c !== "string");
        if (first && localName(first.name) === "list-level-style-number") out.add(attr(list, "name") ?? "");
      }
    }
  }
  return out;
}

type Reader = {
  styles: Map<string, Look>;
  numbered: Set<string>;
  image: (href: string) => string | null;
  blocks: number;
  text: TextBudget;
};

function runsOf(node: XmlNode, reader: Reader, look: Look, out: Run[]): Run[] {
  for (const child of node.children) {
    if (out.length >= RUNS_MAX || reader.text.chars <= 0) break;
    if (typeof child === "string") {
      const text = spend(reader.text, child);
      if (text) out.push({ text, ...look });
      continue;
    }
    const name = localName(child.name);
    if (name === "s") {
      const text = spaces(reader.text, attr(child, "c"));
      if (text) out.push({ text, ...look });
    }
    else if (name === "tab") out.push({ text: "\t", ...look });
    else if (name === "line-break") out.push({ lineBreak: true });
    else if (name === "span" || name === "a") runsOf(child, reader, { ...look, ...(reader.styles.get(attr(child, "style-name") ?? "") ?? {}) }, out);
    else if (name === "frame") {
      const href = attr(kid(child, "image"), "href");
      const src = href ? reader.image(href) : null;
      if (src) out.push({ image: src });
    } else if (name === "note" || name === "annotation" || name === "bookmark-ref" || name === "soft-page-break") continue;
    else runsOf(child, reader, look, out);
  }
  return out;
}

function blocksOf(node: XmlNode | undefined, reader: Reader): Block[] {
  const out: Block[] = [];
  if (!node) return out;
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (++reader.blocks > BLOCKS_MAX) break;
    const name = localName(child.name);
    const look = reader.styles.get(attr(child, "style-name") ?? "") ?? {};
    if (name === "h") {
      const level = Math.min(6, Math.max(1, Number(attr(child, "outline-level") ?? 1) || 1));
      out.push({ kind: "heading", level, runs: runsOf(child, reader, look, []) });
    } else if (name === "p") {
      out.push({ kind: "paragraph", runs: runsOf(child, reader, look, []) });
    } else if (name === "list") {
      const ordered = reader.numbered.has(attr(child, "style-name") ?? "");
      out.push({ kind: "list", ordered, items: [...kids(child, "list-item"), ...kids(child, "list-header")].map((item) => blocksOf(item, reader)) });
    } else if (name === "table") {
      const rows: XmlNode[] = [];
      const collect = (n: XmlNode) => {
        for (const c of n.children) {
          if (typeof c === "string") continue;
          const k = localName(c.name);
          if (k === "table-row") rows.push(c);
          else if (k === "table-header-rows" || k === "table-rows" || k === "table-row-group") collect(c);
        }
      };
      collect(child);
      out.push({ kind: "table", rows: rows.slice(0, 2000).map((row) => kids(row, "table-cell").slice(0, 100).map((cell) => blocksOf(cell, reader))) });
    } else if (name === "section" || name === "index-body" || name === "table-of-content" || name === "alphabetical-index") {
      out.push(...blocksOf(name === "section" || name === "index-body" ? child : find(child, "index-body"), reader));
    }
  }
  return out;
}

const PICTURE_MAGIC: [string, number[]][] = [
  ["image/png", [0x89, 0x50, 0x4e, 0x47]],
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/gif", [0x47, 0x49, 0x46, 0x38]],
];

/** The picture type its first bytes say, among the ones the window draws safely; null for any other. */
export function pictureType(bytes: Uint8Array): string | null {
  for (const [type, magic] of PICTURE_MAGIC) if (magic.every((b, i) => bytes[i] === b)) return type;
  const riff = String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  return riff ? "image/webp" : null;
}

export function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** The pictures the text shows, read from inside the file, up to the caps. */
async function pictures(zip: SafeZip, content: XmlNode): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = new Set<string>();
  const walk = (n: XmlNode) => {
    for (const c of n.children) {
      if (typeof c === "string") continue;
      if (localName(c.name) === "image") {
        const href = attr(c, "href");
        if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith("/") && !href.includes("..")) wanted.add(href);
      }
      walk(c);
    }
  };
  walk(content);
  let spent = 0;
  for (const href of wanted) {
    const path = href.replace(/^\.\//, "");
    if (!zip.has(path)) continue;
    try {
      const bytes = await zip.bytes(path, IMAGE_MAX);
      const type = pictureType(bytes);
      if (!type || spent + bytes.length > IMAGES_TOTAL_MAX) continue;
      spent += bytes.length;
      out.set(href, `data:${type};base64,${base64(bytes)}`);
    } catch {
      /* a picture that will not read is left out */
    }
  }
  return out;
}

/** The blocks of a text document's `content.xml`, with styles from it and `styles.xml`. */
export function odtBlocks(content: XmlNode, stylesXml: XmlNode | undefined, images: Map<string, string> = new Map()): Block[] {
  const reader: Reader = {
    styles: textStyles(content, stylesXml),
    numbered: numberedLists(content, stylesXml),
    image: (href) => images.get(href) ?? null,
    blocks: 0,
    text: textBudget(),
  };
  return blocksOf(find(content, "text"), reader);
}

export async function readOdt(bytes: Uint8Array): Promise<Block[]> {
  const zip = await openZip(bytes);
  const content = parseXml(await zip.text("content.xml"));
  const styles = zip.has("styles.xml") ? parseXml(await zip.text("styles.xml")) : undefined;
  return odtBlocks(content, styles, await pictures(zip, content));
}

