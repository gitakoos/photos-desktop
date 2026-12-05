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

import { Lexer } from "marked";

/** One stretch of a Markdown source: a block a reader sees (`block`) or the blank lines between them. */
export type MdPiece = { start: number; end: number; raw: string; block: boolean; kind: string };

/**
 * The source cut into its top-level blocks and the gaps between them, in order and covering every
 * character, so joining the pieces gives the source back exactly.
 */
export function splitBlocks(source: string): MdPiece[] {
  const pieces: MdPiece[] = [];
  let at = 0;
  let tokens: { type: string; raw: string }[] = [];
  try {
    tokens = Lexer.lex(source, { gfm: true });
  } catch {
    tokens = [];
  }
  for (const token of tokens) {
    if (!token.raw) continue;
    const found = source.startsWith(token.raw, at) ? at : source.indexOf(token.raw, at);
    if (found < 0) break;
    if (found > at) pieces.push({ start: at, end: found, raw: source.slice(at, found), block: false, kind: "space" });
    const end = found + token.raw.length;
    const block = token.type !== "space" && token.raw.trim().length > 0;
    pieces.push({ start: found, end, raw: token.raw, block, kind: block ? token.type : "space" });
    at = end;
  }
  if (at < source.length) {
    const rest = source.slice(at);
    pieces.push({ start: at, end: source.length, raw: rest, block: rest.trim().length > 0, kind: rest.trim() ? "paragraph" : "space" });
  }
  return pieces;
}

/** The source with the range `start`..`end` written over by `text`; nothing outside it moves. */
export function replaceRange(source: string, start: number, end: number, text: string): string {
  return source.slice(0, start) + text + source.slice(end);
}

/** A block being edited: its text shown in the editor, and what stays around it unchanged. */
export type BlockEdit = { before: string; text: string; after: string; added: boolean };

/** Opens `piece` for editing; the line ends it closes with stay outside the editor. */
export function openBlock(source: string, piece: MdPiece): BlockEdit {
  const text = piece.raw.replace(/\n+$/, "");
  return { before: source.slice(0, piece.start), text, after: source.slice(piece.start + text.length), added: false };
}

/** A new, empty block after the end of `source` up to `at`, set apart by a blank line. */
export function addBlock(source: string, at: number): BlockEdit {
  const before = source.slice(0, at).replace(/\n*$/, "");
  const after = source.slice(at).replace(/^\n*/, "");
  return { before: before ? `${before}\n\n` : "", text: "", after: after ? `\n\n${after}` : "", added: true };
}

/** The whole source with the block's current text in place. */
export function joinBlock(edit: BlockEdit): string {
  return edit.before + edit.text + edit.after;
}

/** Link definitions of the source, which a block drawn alone needs to resolve its reference links. */
export function definitions(pieces: MdPiece[]): string {
  return pieces
    .filter((p) => p.kind === "def")
    .map((p) => p.raw.replace(/\n*$/, "\n"))
    .join("");
}

/** Whether Enter at the end of a block of `kind` starts a new block, rather than a new line in it. */
export function enterEndsBlock(kind: string, text: string): boolean {
  if (text.endsWith("\n")) return true;
  if (kind === "code") return /^(```|~~~)/.test(text) && /\n(```|~~~)\s*$/.test(text);
  return !(kind === "list" || kind === "blockquote" || kind === "table");
}

/**
 * Where in a block's source the caret goes for a click that landed `offset` characters into the
 * block's drawn text: just after the same few characters in the source, else as far in.
 */
export function caretFor(raw: string, shown: string, offset: number): number {
  const at = Math.max(0, Math.min(offset, shown.length));
  for (let take = Math.min(12, at); take >= 2; take--) {
    const tail = shown.slice(at - take, at);
    const found = raw.indexOf(tail);
    if (found >= 0) {
      const again = raw.indexOf(tail, found + 1);
      if (again < 0 || take === 2) return found + take;
    }
  }
  return Math.min(raw.length, Math.round((at / Math.max(1, shown.length)) * raw.length));
}
