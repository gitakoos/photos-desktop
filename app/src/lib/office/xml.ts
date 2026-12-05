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

// A small XML reader for the parts of office files the viewer shows. It reads elements, their
// attributes and text, and nothing else: a file with a DTD is refused, so no entity can expand,
// nothing outside the file is ever looked up, and names are matched by their local part.

export type XmlNode = { name: string; attrs: Record<string, string>; children: XmlChild[] };
export type XmlChild = XmlNode | string;

export const BAD_XML = "BAD_XML";
/** The most elements one part may hold. */
export const XML_NODES_MAX = 1_500_000;
/** The longest one tag may be, attributes included. */
export const XML_TAG_MAX = 64 * 1024;
/** How deep elements may nest; every reader of the tree walks it recursively. */
export const XML_DEPTH_MAX = 256;

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decode(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return ENTITY[name] ?? whole;
  });
}

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

/**
 * The attributes written in a tag after its name, in order, read in one pass. Anything that is
 * not `name="value"` or `name='value'` is stepped over.
 */
export function readAttrs(text: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let at = 0;
  const end = text.length;
  while (at < end) {
    while (at < end && isSpace(text.charCodeAt(at))) at++;
    const nameStart = at;
    while (at < end) {
      const c = text[at];
      if (c === "=" || c === "/" || c === ">" || isSpace(text.charCodeAt(at))) break;
      at++;
    }
    const name = text.slice(nameStart, at);
    while (at < end && isSpace(text.charCodeAt(at))) at++;
    if (!name || text[at] !== "=") {
      if (at === nameStart) at++;
      continue;
    }
    at++;
    while (at < end && isSpace(text.charCodeAt(at))) at++;
    const quote = text[at];
    if (quote !== '"' && quote !== "'") continue;
    const close = text.indexOf(quote, at + 1);
    if (close < 0) break;
    attrs[name] = decode(text.slice(at + 1, close));
    at = close + 1;
  }
  return attrs;
}

/** The end of the tag opened at `from`, past any `>` inside a quoted value; -1 for none within `XML_TAG_MAX`. */
function tagEnd(source: string, from: number): number {
  let quote = "";
  const stop = Math.min(source.length, from + XML_TAG_MAX);
  for (let at = from; at < stop; at++) {
    const c = source[at];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return at;
  }
  return -1;
}

/** The document element of `source`; throws BAD_XML for anything it cannot read. */
export function parseXml(source: string, maxNodes = XML_NODES_MAX): XmlNode {
  const root: XmlNode = { name: "#document", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const add = (child: XmlChild) => {
    if (stack.length > 1) stack[stack.length - 1].children.push(child);
  };
  const skipTo = (marker: string, from: number) => {
    const end = source.indexOf(marker, from);
    if (end < 0) throw new Error(BAD_XML);
    return end;
  };
  let count = 0;
  let at = 0;
  while (at < source.length) {
    const lt = source.indexOf("<", at);
    const textEnd = lt < 0 ? source.length : lt;
    if (textEnd > at) add(decode(source.slice(at, textEnd)));
    if (lt < 0) break;
    if (source.startsWith("<?", lt)) {
      at = skipTo("?>", lt + 2) + 2;
    } else if (source.startsWith("<!--", lt)) {
      at = skipTo("-->", lt + 4) + 3;
    } else if (source.startsWith("<![CDATA[", lt)) {
      const end = skipTo("]]>", lt + 9);
      add(source.slice(lt + 9, end));
      at = end + 3;
    } else if (source.startsWith("<!", lt)) {
      throw new Error(BAD_XML);
    } else if (source[lt + 1] === "/") {
      const end = skipTo(">", lt);
      const open = stack.pop();
      if (!open || open.name !== source.slice(lt + 2, end).trim() || stack.length === 0) throw new Error(BAD_XML);
      at = end + 1;
    } else {
      const end = tagEnd(source, lt + 1);
      if (end < 0) throw new Error(BAD_XML);
      const selfClosing = source[end - 1] === "/";
      const inner = source.slice(lt + 1, selfClosing ? end - 1 : end);
      const space = inner.search(/\s/);
      const name = space < 0 ? inner : inner.slice(0, space);
      if (!name) throw new Error(BAD_XML);
      const attrs = space >= 0 ? readAttrs(inner.slice(space)) : {};
      if (++count > maxNodes) throw new Error(BAD_XML);
      const node: XmlNode = { name, attrs, children: [] };
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) {
        if (stack.length > XML_DEPTH_MAX) throw new Error(BAD_XML);
        stack.push(node);
      }
      at = end + 1;
    }
  }
  if (stack.length !== 1) throw new Error(BAD_XML);
  const top = root.children.find((c): c is XmlNode => typeof c !== "string");
  if (!top) throw new Error(BAD_XML);
  return top;
}

/** A name without its namespace prefix. */
export const localName = (name: string): string => name.slice(name.indexOf(":") + 1);

const isNode = (c: XmlChild): c is XmlNode => typeof c !== "string";

/** The child elements of `node` with this local name. */
export function kids(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c): c is XmlNode => isNode(c) && localName(c.name) === name) : [];
}

/** The first child element of `node` with this local name. */
export function kid(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c): c is XmlNode => isNode(c) && localName(c.name) === name);
}

/** The first element anywhere under `node` with this local name, breadth first. */
export function find(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  const queue: XmlNode[] = [node];
  for (let i = 0; i < queue.length; i++) {
    for (const c of queue[i].children) {
      if (!isNode(c)) continue;
      if (localName(c.name) === name) return c;
      queue.push(c);
    }
  }
  return undefined;
}

/** An attribute by its local name. */
export function attr(node: XmlNode | undefined, name: string): string | undefined {
  if (!node) return undefined;
  if (name in node.attrs) return node.attrs[name];
  for (const [key, value] of Object.entries(node.attrs)) if (localName(key) === name) return value;
  return undefined;
}

/** All the text under `node`, in order. */
export function textOf(node: XmlChild | undefined): string {
  if (node === undefined) return "";
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}
