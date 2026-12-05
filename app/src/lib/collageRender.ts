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

import {
  blurSmallSize,
  cornerRadiusPx,
  collageCells,
  coverPlacement,
  saveEdgeFor,
  spacingPx,
  type CollageCell,
  type CollageTemplate,
  type PixelRect,
} from "./collageLayout";
import { freeformBox, freeformDrawOrder, type FreeformPlacement } from "./collageFreeform";
import { base64FromBytes } from "./editorRender";
import { FRAME_BLUR_PASSES, FRAME_BLUR_RADIUS, soften } from "./editorFrame";
import { cloudEditorSource } from "./cloudEditor";

/** A decoded photo the collage draws from, upright, as the editor's source gives it. */
export type CollagePhoto = { image: CanvasImageSource; w: number; h: number };

/** Everything the picture depends on besides the photos themselves. */
export type CollageSpec = {
  template: CollageTemplate;
  cells: CollageCell[];
  /** Slider levels, see `spacingPx` and `cornerRadiusPx`. */
  spacing: number;
  corners: number;
  background: string;
  /** With "blur" a blurred copy of the first photo covers the background colour. */
  backdrop: CollageBackdrop;
  /** The long side of the small copy the blur is made from, set by the saved size so the preview blurs alike. */
  blurSide: number;
};

export type CollageBackdrop = "color" | "blur";

const UNPLACED: FreeformPlacement = { cx: 0.5, cy: 0.5, scale: 0.5, rotation: 0, z: 0 };

/**
 * The photo as the same upright pixels the photo editor works on, kept no larger than
 * `maxEdge` on its long side, or with `byArea` within the pixels of a `maxEdge` square, so a
 * wide photo keeps the height its cell needs.
 */
export async function loadCollagePhoto(uid: string, maxEdge: number, byArea = false): Promise<CollagePhoto> {
  const source = await cloudEditorSource(uid, byArea ? { maxPixels: maxEdge * maxEdge } : { maxEdge });
  const image = new Image();
  image.src = source.dataUrl;
  await image.decode();
  const w = image.naturalWidth || source.width;
  const h = image.naturalHeight || source.height;
  const k = byArea ? Math.sqrt((maxEdge * maxEdge) / (w * h)) : maxEdge / Math.max(w, h);
  if (k >= 1) return { image, w, h };
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(w * k));
  small.height = Math.max(1, Math.round(h * k));
  const g = small.getContext("2d");
  if (!g) return { image, w, h };
  g.imageSmoothingQuality = "high";
  g.drawImage(image, 0, 0, small.width, small.height);
  return { image: small, w: small.width, h: small.height };
}

/** A rounded rectangle as the current path, drawn with arcs so every webview has it. */
function roundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (r <= 0) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The collage's cells on a `w` x `h` canvas, in that canvas's pixels. Freeform has none. */
export function cellRects(spec: CollageSpec, w: number, h: number) {
  return collageCells(spec.template.cells, w, h, spacingPx(spec.spacing, w, h));
}

/** Where a cell's photo sits on the freeform canvas, a default one until it is placed. */
export function placementOf(cell: CollageCell): FreeformPlacement {
  return cell.free ?? UNPLACED;
}

/**
 * Draws the collage into `ctx`, `w` x `h` in its own units. A cell whose photo has not
 * loaded yet shows a neutral block. The preview and the export both come through here.
 */
export function drawCollage(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  spec: CollageSpec,
  photos: Map<string, CollagePhoto>,
) {
  paintBackground(ctx, w, h, spec, photos);
  if (spec.template.freeform) {
    for (const i of freeformOrder(spec)) drawFree(ctx, w, h, spec.cells[i], photos.get(spec.cells[i].uid));
    return;
  }
  cellRects(spec, w, h).forEach((r, i) => {
    const cell = spec.cells[i];
    if (cell) drawCell(ctx, w, h, spec, r, cell, photos.get(cell.uid));
  });
}

function freeformOrder(spec: CollageSpec): number[] {
  return freeformDrawOrder(spec.cells.map((c) => placementOf(c).z));
}

const smallCopies = new WeakMap<object, { side: number; canvas: HTMLCanvasElement }>();

/** The photo downscaled to the blur's working size, kept per photo so a preview redraw reuses it. */
function smallCopy(photo: CollagePhoto, side: number): HTMLCanvasElement | null {
  const key = photo.image as object;
  const kept = smallCopies.get(key);
  if (kept && kept.side === side) return kept.canvas;
  const size = blurSmallSize(photo.w, photo.h, side);
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.imageSmoothingQuality = "high";
  g.drawImage(photo.image, 0, 0, size.w, size.h);
  const px = g.getImageData(0, 0, size.w, size.h);
  g.putImageData(new ImageData(soften(px.data, size.w, size.h, FRAME_BLUR_RADIUS, FRAME_BLUR_PASSES), size.w, size.h), 0, 0);
  smallCopies.set(key, { side, canvas });
  return canvas;
}

/**
 * The background colour, and for a blur the first photo shrunk to a few hundred pixels, softened
 * and stretched back to cover the canvas, as the phone draws it.
 */
function paintBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  spec: CollageSpec,
  photos: Map<string, CollagePhoto>,
) {
  ctx.fillStyle = spec.background;
  ctx.fillRect(0, 0, w, h);
  const first = spec.cells[0] && photos.get(spec.cells[0].uid);
  const small = spec.backdrop === "blur" && first ? smallCopy(first, spec.blurSide) : null;
  if (first && small) {
    const k = Math.max(w / first.w, h / first.h);
    const dw = first.w * k;
    const dh = first.h * k;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(small, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
}

/** A freeform photo drawn whole, turned about its centre. */
function drawFree(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cell: CollageCell,
  photo: CollagePhoto | undefined,
) {
  const b = freeformBox(placementOf(cell), photo?.w ?? 1, photo?.h ?? 1, w, h);
  ctx.save();
  ctx.translate(b.cx, b.cy);
  ctx.rotate((placementOf(cell).rotation * Math.PI) / 180);
  if (photo) ctx.drawImage(photo.image, -b.w / 2, -b.h / 2, b.w, b.h);
  else {
    ctx.fillStyle = "rgba(128, 128, 128, 0.35)";
    ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
  }
  ctx.restore();
}

function drawCell(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  spec: CollageSpec,
  r: PixelRect,
  cell: CollageCell,
  photo: CollagePhoto | undefined,
) {
  const radius = cornerRadiusPx(spec.corners, w, h, r.w, r.h);
  ctx.save();
  roundedPath(ctx, r.x, r.y, r.w, r.h, radius);
  ctx.clip();
  if (photo) {
    const p = coverPlacement(photo.w, photo.h, r.w, r.h, cell.zoom, cell.panX, cell.panY);
    ctx.drawImage(photo.image, r.x + p.x, r.y + p.y, p.w, p.h);
  } else {
    ctx.fillStyle = "rgba(128, 128, 128, 0.35)";
    ctx.fillRect(r.x, r.y, r.w, r.h);
  }
  ctx.restore();
}

export type CollageFormat = "jpeg" | "png";

/**
 * The collage at `w` x `h`, encoded, as base64 with no `data:` prefix. A photo whose loaded copy
 * has fewer pixels than its saved cell needs is read again at the size it needs, one at a time,
 * so a zoomed-in or very wide photo stays sharp; the loaded copy is used when that read fails.
 * A webview that cannot write the format hands back a PNG instead, which is a failure here,
 * not a save under the wrong name.
 */
export async function encodeCollage(
  spec: CollageSpec,
  photos: Map<string, CollagePhoto>,
  w: number,
  h: number,
  format: CollageFormat = "jpeg",
  quality = 92,
  load: (uid: string, maxEdge: number) => Promise<CollagePhoto> = loadCollagePhoto,
): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  paintBackground(ctx, w, h, spec, photos);
  const sharp = async (uid: string, boxW: number, boxH: number, zoom: number) => {
    const photo = photos.get(uid);
    if (!photo) return photo;
    const edge = saveEdgeFor(photo.w, photo.h, boxW, boxH, zoom);
    return edge > Math.max(photo.w, photo.h) ? load(uid, edge).catch(() => photo) : photo;
  };
  if (spec.template.freeform) {
    for (const i of freeformOrder(spec)) {
      const cell = spec.cells[i];
      const loaded = photos.get(cell.uid);
      const b = freeformBox(placementOf(cell), loaded?.w ?? 1, loaded?.h ?? 1, w, h);
      drawFree(ctx, w, h, cell, await sharp(cell.uid, b.w, b.h, 1));
    }
  } else {
    const rects = cellRects(spec, w, h);
    for (let i = 0; i < rects.length; i++) {
      const cell = spec.cells[i];
      if (!cell) continue;
      const r = rects[i];
      drawCell(ctx, w, h, spec, r, cell, await sharp(cell.uid, r.w, r.h, cell.zoom));
    }
  }
  const type = `image/${format}`;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, type, Math.min(100, Math.max(50, quality)) / 100),
  );
  if (!blob || blob.type !== type) throw new Error("encode failed");
  return base64FromBytes(new Uint8Array(await blob.arrayBuffer()));
}
