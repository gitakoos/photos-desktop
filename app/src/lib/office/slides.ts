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

// A PowerPoint (.pptx, .ppsx) or OpenDocument (.odp) presentation read for viewing only: per
// slide its background colour, its text frames with plain formatting and its pictures, placed by
// their offsets on a slide-sized page. Animations, media, macros and anything the file names
// outside itself are never read.

import { RUNS_MAX, base64, pictureType, spaces, spend, textBudget, type TextBudget } from "./odt";
import { attr, kid, kids, localName, parseXml, textOf, type XmlNode } from "./xml";
import { openZip, type SafeZip } from "./zip";

export type SlideRun = { text: string; bold?: boolean; italic?: boolean; underline?: boolean; sizePt?: number; color?: string } | { lineBreak: true };
export type SlideParagraph = { runs: SlideRun[]; align?: "left" | "center" | "right" | "justify"; bullet?: boolean; level?: number };
/** A box on the slide, in points from its top left corner. */
export type Box = { x: number; y: number; w: number; h: number };
export type SlideItem = ({ kind: "text"; paragraphs: SlideParagraph[] } | { kind: "image"; src: string }) & Box;
export type Slide = { background?: string; items: SlideItem[] };
export type Deck = { widthPt: number; heightPt: number; slides: Slide[] };

export const SLIDES_MAX = 500;
const ITEMS_MAX = 400;
const IMAGE_MAX = 8 * 1024 * 1024;
const IMAGES_TOTAL_MAX = 48 * 1024 * 1024;
const GROUP_DEPTH_MAX = 16;
const PARAGRAPHS_MAX = 2000;
const EMU_PER_PT = 12700;
/** 4:3 at 10 x 7.5 inches, PowerPoint's own default when the file names no size. */
const DEFAULT_SIZE = { widthPt: 720, heightPt: 540 };

const isNode = (c: XmlNode["children"][number]): c is XmlNode => typeof c !== "string";
const children = (n: XmlNode | undefined): XmlNode[] => (n ? n.children.filter(isNode) : []);
const finite = (n: number, fallback = 0) => (Number.isFinite(n) ? n : fallback);

/** A colour the window can use as CSS: `#rrggbb` only, so no value from the file reaches a style unchecked. */
export function hexColor(value: string | undefined): string | undefined {
  const v = value?.trim().replace(/^#/, "");
  return v && /^[0-9a-fA-F]{6}$/.test(v) ? `#${v.toLowerCase()}` : undefined;
}

/** A length as ODF writes it (`2.5cm`, `10mm`, `1in`, `12pt`, `16px`), in points; NaN for any other. */
export function lengthPt(value: string | undefined): number {
  const m = value?.trim().match(/^(-?[0-9]*\.?[0-9]+)(cm|mm|in|pt|px|pc)?$/);
  if (!m) return NaN;
  const n = Number(m[1]);
  switch (m[2]) {
    case "cm":
      return (n * 72) / 2.54;
    case "mm":
      return (n * 72) / 25.4;
    case "in":
      return n * 72;
    case "px":
      return n * 0.75;
    case "pc":
      return n * 12;
    default:
      return n;
  }
}

/** A path inside the zip from `base`'s folder; null for one that leaves the file or points outside it. */
export function partPath(base: string, target: string): string | null {
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("\\")) return null;
  const parts = target.startsWith("/") ? [] : base.split("/").slice(0, -1);
  for (const piece of target.replace(/^\//, "").split("/")) {
    if (piece === "" || piece === ".") continue;
    if (piece === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(piece);
  }
  return parts.length ? parts.join("/") : null;
}

/** The pictures of one file, each read once, within the caps. */
class Pictures {
  private spent = 0;
  private seen = new Map<string, string | null>();
  constructor(private readonly zip: SafeZip) {}

  async get(path: string | null): Promise<string | null> {
    if (!path || !this.zip.has(path)) return null;
    if (this.seen.has(path)) return this.seen.get(path) ?? null;
    let url: string | null = null;
    try {
      const bytes = await this.zip.bytes(path, IMAGE_MAX);
      const type = pictureType(bytes);
      if (type && this.spent + bytes.length <= IMAGES_TOTAL_MAX) {
        this.spent += bytes.length;
        url = `data:${type};base64,${base64(bytes)}`;
      }
    } catch {
      url = null;
    }
    this.seen.set(path, url);
    return url;
  }
}

// ---- PowerPoint ----

/** A part's links to other parts of the file, by id: where each leads and what kind of part it is. */
type Rels = Map<string, { target: string; type: string }>;

async function relsOf(zip: SafeZip, part: string): Promise<Rels> {
  const slash = part.lastIndexOf("/");
  const path = `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
  const out: Rels = new Map();
  if (!zip.has(path)) return out;
  for (const rel of kids(parseXml(await zip.text(path)), "Relationship")) {
    if (attr(rel, "TargetMode") === "External") continue;
    const id = attr(rel, "Id");
    const target = partPath(part, attr(rel, "Target") ?? "");
    if (id && target) out.set(id, { target, type: attr(rel, "Type") ?? "" });
  }
  return out;
}

/** The parts a slide leans on: its layout, the layout's master, and the master's theme. */
type Part = { path: string; xml: XmlNode; rels: Rels };

async function readPart(zip: SafeZip, path: string | null | undefined): Promise<Part | undefined> {
  if (!path || !zip.has(path)) return undefined;
  return { path, xml: parseXml(await zip.text(path)), rels: await relsOf(zip, path) };
}

/** The layouts, masters and themes the slides share, each read once however many slides lean on it. */
type SharedParts = Map<string, Promise<Part | undefined>>;

function relatedPart(zip: SafeZip, from: Part | undefined, type: string, shared: SharedParts): Promise<Part | undefined> {
  for (const rel of from?.rels.values() ?? []) {
    if (!rel.type.endsWith(`/${type}`)) continue;
    let part = shared.get(rel.target);
    if (!part) shared.set(rel.target, (part = readPart(zip, rel.target)));
    return part;
  }
  return Promise.resolve(undefined);
}

/** The theme's colours by the names a slide uses for them. */
function themeColors(theme: XmlNode | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const scheme = kid(kid(theme, "themeElements"), "clrScheme");
  for (const entry of children(scheme)) {
    const colour = colorOf(entry, new Map());
    if (colour) out.set(localName(entry.name), colour);
  }
  const alias: [string, string][] = [["bg1", "lt1"], ["tx1", "dk1"], ["bg2", "lt2"], ["tx2", "dk2"]];
  for (const [name, own] of alias) if (out.has(own)) out.set(name, out.get(own)!);
  return out;
}

/** The colour a fill element holds: a literal, a system colour's last value, or one of the theme's. */
function colorOf(holder: XmlNode | undefined, theme: Map<string, string>): string | undefined {
  const srgb = kid(holder, "srgbClr");
  if (srgb) return hexColor(attr(srgb, "val"));
  const sys = kid(holder, "sysClr");
  if (sys) return hexColor(attr(sys, "lastClr"));
  const scheme = kid(holder, "schemeClr");
  if (scheme) return theme.get(attr(scheme, "val") ?? "");
  return undefined;
}

function backgroundOf(part: Part | undefined, theme: Map<string, string>): string | undefined {
  const bg = kid(kid(part?.xml, "cSld"), "bg");
  if (!bg) return undefined;
  const props = kid(bg, "bgPr");
  if (props) return colorOf(kid(props, "solidFill"), theme);
  return colorOf(kid(bg, "bgRef"), theme);
}

type Placement = { off: { x: number; y: number }; ext: { cx: number; cy: number } };
/** How a group's children map onto the slide: their own space stretched onto the group's box. */
type Frame = { ox: number; oy: number; sx: number; sy: number };
const IDENTITY: Frame = { ox: 0, oy: 0, sx: 1, sy: 1 };

function xfrmOf(props: XmlNode | undefined): (Placement & { chOff?: { x: number; y: number }; chExt?: { cx: number; cy: number } }) | undefined {
  const xfrm = kid(props, "xfrm");
  const off = kid(xfrm, "off");
  const ext = kid(xfrm, "ext");
  if (!off || !ext) return undefined;
  const num = (n: XmlNode | undefined, a: string) => finite(Number(attr(n, a)));
  const chOff = kid(xfrm, "chOff");
  const chExt = kid(xfrm, "chExt");
  return {
    off: { x: num(off, "x"), y: num(off, "y") },
    ext: { cx: num(ext, "cx"), cy: num(ext, "cy") },
    ...(chOff && chExt ? { chOff: { x: num(chOff, "x"), y: num(chOff, "y") }, chExt: { cx: num(chExt, "cx"), cy: num(chExt, "cy") } } : {}),
  };
}

function boxIn(frame: Frame, p: Placement): Box {
  return {
    x: (frame.ox + p.off.x * frame.sx) / EMU_PER_PT,
    y: (frame.oy + p.off.y * frame.sy) / EMU_PER_PT,
    w: (p.ext.cx * frame.sx) / EMU_PER_PT,
    h: (p.ext.cy * frame.sy) / EMU_PER_PT,
  };
}

/** The placeholder a shape stands for, as layouts and masters name theirs. */
function placeholderOf(shape: XmlNode): { type: string; idx: string } | undefined {
  const nv = kid(shape, "nvSpPr") ?? kid(shape, "nvPicPr");
  const ph = kid(kid(nv, "nvPr"), "ph");
  if (!ph) return undefined;
  return { type: attr(ph, "type") ?? "body", idx: attr(ph, "idx") ?? "" };
}

/** Where a placeholder sits when the slide gives it no box of its own: its layout's, else its master's. */
function inheritedPlacement(ph: { type: string; idx: string }, ...parts: (Part | undefined)[]): Placement | undefined {
  const same = (a: { type: string; idx: string }) =>
    (ph.idx !== "" && a.idx === ph.idx) || a.type === ph.type || (ph.type === "ctrTitle" && a.type === "title") || (ph.type === "subTitle" && a.type === "body");
  for (const part of parts) {
    for (const shape of children(kid(kid(part?.xml, "cSld"), "spTree"))) {
      const theirs = placeholderOf(shape);
      if (!theirs || !same(theirs)) continue;
      const placed = xfrmOf(kid(shape, "spPr"));
      if (placed) return placed;
    }
  }
  return undefined;
}

const ALIGN: Record<string, SlideParagraph["align"]> = { l: "left", ctr: "center", r: "right", just: "justify", dist: "justify" };

function pptxParagraphs(body: XmlNode | undefined, theme: Map<string, string>, titleLike: boolean, budget: TextBudget): SlideParagraph[] {
  const out: SlideParagraph[] = [];
  for (const p of kids(body, "p")) {
    if (out.length >= PARAGRAPHS_MAX || budget.chars <= 0) break;
    const props = kid(p, "pPr");
    const runs: SlideRun[] = [];
    for (const child of children(p)) {
      if (runs.length >= RUNS_MAX) break;
      const name = localName(child.name);
      if (name === "br") runs.push({ lineBreak: true });
      else if (name === "r" || name === "fld") {
        const look = kid(child, "rPr");
        const size = Number(attr(look, "sz"));
        const text = spend(budget, textOf(kid(child, "t")));
        if (!text) continue;
        runs.push({
          text,
          ...(attr(look, "b") === "1" || attr(look, "b") === "true" ? { bold: true } : {}),
          ...(attr(look, "i") === "1" || attr(look, "i") === "true" ? { italic: true } : {}),
          ...(attr(look, "u") && attr(look, "u") !== "none" ? { underline: true } : {}),
          ...(size > 0 ? { sizePt: Math.min(400, size / 100) } : {}),
          ...(colorOf(kid(look, "solidFill"), theme) ? { color: colorOf(kid(look, "solidFill"), theme) } : {}),
        });
      }
    }
    const level = Number(attr(props, "lvl") ?? 0) || 0;
    const bullet = !titleLike && !kid(props, "buNone") && runs.some((r) => "text" in r && r.text.trim()) && (!!kid(props, "buChar") || !!kid(props, "buAutoNum"));
    out.push({ runs, ...(ALIGN[attr(props, "algn") ?? ""] ? { align: ALIGN[attr(props, "algn")!] } : {}), ...(bullet ? { bullet } : {}), ...(level ? { level } : {}) });
  }
  return out;
}

async function pptxItems(
  tree: XmlNode | undefined,
  frame: Frame,
  ctx: { slide: Part; layout?: Part; master?: Part; theme: Map<string, string>; pictures: Pictures; text: TextBudget },
  out: SlideItem[],
  depth = 0,
): Promise<void> {
  if (depth > GROUP_DEPTH_MAX) return;
  for (const shape of children(tree)) {
    if (out.length >= ITEMS_MAX) return;
    const name = localName(shape.name);
    if (name === "sp") {
      const ph = placeholderOf(shape);
      const placed = xfrmOf(kid(shape, "spPr")) ?? (ph ? inheritedPlacement(ph, ctx.layout, ctx.master) : undefined);
      const body = kid(shape, "txBody");
      if (!placed || !body) continue;
      const paragraphs = pptxParagraphs(body, ctx.theme, ph?.type === "title" || ph?.type === "ctrTitle", ctx.text);
      if (paragraphs.some((p) => p.runs.length > 0)) out.push({ kind: "text", paragraphs, ...boxIn(frame, placed) });
    } else if (name === "pic") {
      const placed = xfrmOf(kid(shape, "spPr"));
      const embed = attr(kid(kid(shape, "blipFill"), "blip"), "embed");
      const src = placed && embed ? await ctx.pictures.get(ctx.slide.rels.get(embed)?.target ?? null) : null;
      if (placed && src) out.push({ kind: "image", src, ...boxIn(frame, placed) });
    } else if (name === "grpSp") {
      const g = xfrmOf(kid(shape, "grpSpPr"));
      if (!g) continue;
      const sx = g.chExt && g.chExt.cx ? g.ext.cx / g.chExt.cx : 1;
      const sy = g.chExt && g.chExt.cy ? g.ext.cy / g.chExt.cy : 1;
      const inner: Frame = {
        ox: frame.ox + (g.off.x - (g.chOff?.x ?? 0) * sx) * frame.sx,
        oy: frame.oy + (g.off.y - (g.chOff?.y ?? 0) * sy) * frame.sy,
        sx: frame.sx * sx,
        sy: frame.sy * sy,
      };
      await pptxItems(shape, inner, ctx, out, depth + 1);
    }
  }
}

/** A slide entry's link id: its `r:id`, not its own numeric `id`. */
const relId = (node: XmlNode): string => Object.entries(node.attrs).find(([key]) => key !== "id" && localName(key) === "id")?.[1] ?? "";

export async function readPptx(bytes: Uint8Array): Promise<Deck> {
  const zip = await openZip(bytes);
  const presentationPath = "ppt/presentation.xml";
  const presentation = await readPart(zip, presentationPath);
  if (!presentation) throw new Error("NOT_A_PRESENTATION");
  const size = kid(presentation.xml, "sldSz");
  const widthPt = finite(Number(attr(size, "cx")) / EMU_PER_PT, DEFAULT_SIZE.widthPt) || DEFAULT_SIZE.widthPt;
  const heightPt = finite(Number(attr(size, "cy")) / EMU_PER_PT, DEFAULT_SIZE.heightPt) || DEFAULT_SIZE.heightPt;
  const pictures = new Pictures(zip);
  const shared: SharedParts = new Map();
  const text = textBudget();
  const slides: Slide[] = [];
  for (const id of kids(kid(presentation.xml, "sldIdLst"), "sldId").slice(0, SLIDES_MAX)) {
    const slide = await readPart(zip, presentation.rels.get(relId(id))?.target);
    if (!slide) continue;
    if (attr(slide.xml, "show") === "0") continue;
    const layout = await relatedPart(zip, slide, "slideLayout", shared);
    const master = await relatedPart(zip, layout, "slideMaster", shared);
    const theme = themeColors((await relatedPart(zip, master, "theme", shared))?.xml);
    const items: SlideItem[] = [];
    await pptxItems(kid(kid(slide.xml, "cSld"), "spTree"), IDENTITY, { slide, layout, master, theme, pictures, text }, items);
    const background = backgroundOf(slide, theme) ?? backgroundOf(layout, theme) ?? backgroundOf(master, theme);
    slides.push({ ...(background ? { background } : {}), items });
  }
  return { widthPt: Math.min(widthPt, 10_000), heightPt: Math.min(heightPt, 10_000), slides };
}

// ---- OpenDocument ----

type OdfLook = { bold?: boolean; italic?: boolean; underline?: boolean; sizePt?: number; color?: string; align?: SlideParagraph["align"]; fill?: string };

/** The text, paragraph and page looks each named style gives, parents followed. */
function odfStyles(...roots: (XmlNode | undefined)[]): Map<string, OdfLook> {
  const own = new Map<string, { look: OdfLook; parent?: string }>();
  for (const root of roots) {
    for (const holder of ["automatic-styles", "styles"]) {
      for (const style of kids(kid(root, holder), "style")) {
        const name = attr(style, "name");
        if (!name) continue;
        const text = kid(style, "text-properties");
        const para = kid(style, "paragraph-properties");
        const page = kid(style, "drawing-page-properties");
        const look: OdfLook = {};
        const weight = attr(text, "font-weight");
        if (weight) look.bold = weight === "bold" || Number(weight) >= 600;
        const slant = attr(text, "font-style");
        if (slant) look.italic = slant === "italic" || slant === "oblique";
        const line = attr(text, "text-underline-style");
        if (line) look.underline = line !== "none";
        const size = lengthPt(attr(text, "font-size"));
        if (size > 0) look.sizePt = Math.min(400, size);
        const color = hexColor(attr(text, "color"));
        if (color) look.color = color;
        const align = { start: "left", left: "left", center: "center", end: "right", right: "right", justify: "justify" }[attr(para, "text-align") ?? ""];
        if (align) look.align = align as SlideParagraph["align"];
        if (attr(page, "fill") === "solid") {
          const fill = hexColor(attr(page, "fill-color"));
          if (fill) look.fill = fill;
        }
        own.set(name, { look, parent: attr(style, "parent-style-name") });
      }
    }
  }
  const out = new Map<string, OdfLook>();
  const resolve = (name: string, depth = 0): OdfLook => {
    const found = own.get(name);
    if (!found || depth > 20) return {};
    return { ...(found.parent ? resolve(found.parent, depth + 1) : {}), ...found.look };
  };
  for (const name of own.keys()) out.set(name, resolve(name));
  return out;
}

const textLook = ({ bold, italic, underline, sizePt, color }: OdfLook) => ({
  ...(bold ? { bold } : {}),
  ...(italic ? { italic } : {}),
  ...(underline ? { underline } : {}),
  ...(sizePt ? { sizePt } : {}),
  ...(color ? { color } : {}),
});

function odfRuns(node: XmlNode, styles: Map<string, OdfLook>, look: OdfLook, budget: TextBudget, out: SlideRun[]): SlideRun[] {
  for (const child of node.children) {
    if (out.length >= RUNS_MAX || budget.chars <= 0) break;
    if (typeof child === "string") {
      const text = spend(budget, child);
      if (text) out.push({ text, ...textLook(look) });
      continue;
    }
    const name = localName(child.name);
    if (name === "s") {
      const text = spaces(budget, attr(child, "c"));
      if (text) out.push({ text, ...textLook(look) });
    }
    else if (name === "tab") out.push({ text: "\t", ...textLook(look) });
    else if (name === "line-break") out.push({ lineBreak: true });
    else if (name === "span" || name === "a") odfRuns(child, styles, { ...look, ...(styles.get(attr(child, "style-name") ?? "") ?? {}) }, budget, out);
    else if (name !== "note" && name !== "annotation") odfRuns(child, styles, look, budget, out);
  }
  return out;
}

function odfParagraphs(node: XmlNode, styles: Map<string, OdfLook>, frameLook: OdfLook, budget: TextBudget, out: SlideParagraph[], level = -1): SlideParagraph[] {
  for (const child of children(node)) {
    if (out.length >= PARAGRAPHS_MAX || budget.chars <= 0) break;
    const name = localName(child.name);
    if (name === "p" || name === "h") {
      const look = { ...frameLook, ...(styles.get(attr(child, "style-name") ?? "") ?? {}) };
      out.push({
        runs: odfRuns(child, styles, look, budget, []),
        ...(look.align ? { align: look.align } : {}),
        ...(level >= 0 ? { bullet: true, ...(level > 0 ? { level } : {}) } : {}),
      });
    } else if (name === "list") {
      for (const item of [...kids(child, "list-item"), ...kids(child, "list-header")]) odfParagraphs(item, styles, frameLook, budget, out, level + 1);
    }
  }
  return out;
}

function odfBox(node: XmlNode): Box | null {
  const box = { x: lengthPt(attr(node, "x")), y: lengthPt(attr(node, "y")), w: lengthPt(attr(node, "width")), h: lengthPt(attr(node, "height")) };
  return Object.values(box).every(Number.isFinite) ? box : null;
}

const ODF_SHAPES = new Set(["frame", "custom-shape", "rect", "ellipse", "polygon", "path", "caption"]);

async function odpItems(page: XmlNode, styles: Map<string, OdfLook>, pictures: Pictures, text: TextBudget, out: SlideItem[], depth = 0): Promise<void> {
  if (depth > GROUP_DEPTH_MAX) return;
  for (const shape of children(page)) {
    if (out.length >= ITEMS_MAX) return;
    const name = localName(shape.name);
    if (name === "g") {
      await odpItems(shape, styles, pictures, text, out, depth + 1);
      continue;
    }
    if (!ODF_SHAPES.has(name)) continue;
    const box = odfBox(shape);
    if (!box) continue;
    const look = styles.get(attr(shape, "text-style-name") ?? "") ?? styles.get(attr(shape, "style-name") ?? "") ?? {};
    const image = kid(shape, "image");
    const href = attr(image, "href");
    if (href) {
      const src = await pictures.get(partPath("content.xml", href));
      if (src) {
        out.push({ kind: "image", src, ...box });
        continue;
      }
    }
    const paragraphs = odfParagraphs(kid(shape, "text-box") ?? image ?? shape, styles, look, text, []);
    if (paragraphs.some((p) => p.runs.length > 0)) out.push({ kind: "text", paragraphs, ...box });
  }
}

/** The page size the masters' layout names, in points. */
function odpSize(stylesXml: XmlNode | undefined): { widthPt: number; heightPt: number } {
  for (const layout of kids(kid(stylesXml, "automatic-styles"), "page-layout")) {
    const props = kid(layout, "page-layout-properties");
    const widthPt = lengthPt(attr(props, "page-width"));
    const heightPt = lengthPt(attr(props, "page-height"));
    if (widthPt > 0 && heightPt > 0) return { widthPt: Math.min(widthPt, 10_000), heightPt: Math.min(heightPt, 10_000) };
  }
  return DEFAULT_SIZE;
}

export async function readOdp(bytes: Uint8Array): Promise<Deck> {
  const zip = await openZip(bytes);
  const content = parseXml(await zip.text("content.xml"));
  const stylesXml = zip.has("styles.xml") ? parseXml(await zip.text("styles.xml")) : undefined;
  const styles = odfStyles(content, stylesXml);
  const masters = new Map<string, string>();
  for (const master of kids(kid(stylesXml, "master-styles"), "master-page")) {
    const fill = styles.get(attr(master, "style-name") ?? "")?.fill;
    if (fill) masters.set(attr(master, "name") ?? "", fill);
  }
  const pictures = new Pictures(zip);
  const text = textBudget();
  const presentation = kid(kid(content, "body"), "presentation");
  const slides: Slide[] = [];
  for (const page of kids(presentation, "page").slice(0, SLIDES_MAX)) {
    const items: SlideItem[] = [];
    await odpItems(page, styles, pictures, text, items);
    const background = styles.get(attr(page, "style-name") ?? "")?.fill ?? masters.get(attr(page, "master-page-name") ?? "");
    slides.push({ ...(background ? { background } : {}), items });
  }
  return { ...odpSize(stylesXml), slides };
}

/** The deck of a presentation by its format. */
export function readSlides(bytes: Uint8Array, format: "pptx" | "odp"): Promise<Deck> {
  return format === "odp" ? readOdp(bytes) : readPptx(bytes);
}
