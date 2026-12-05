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

// A synced folder's `.protonignore` as the folder dialog edits it: one text, in which the files and
// folders picked in its tree are each a line anchored at the folder's top, beside every other line
// as written. The tree reads its picks from the text, and a pick in the tree writes its line there.

/** A file or folder left out by picking it, by its path under the synced folder. */
export type PickedItem = { rel: string; dir: boolean };

const SPECIAL = /[\\*?[\]]/g;

function escapeSegment(name: string): string {
  return name.replace(SPECIAL, (c) => `\\${c}`).replace(/ $/, "\\ ");
}

/** The line that leaves out exactly this file or folder, wherever its name has gitignore's special characters. */
export function pickedLine(item: PickedItem): string {
  return `/${item.rel.split("/").map(escapeSegment).join("/")}${item.dir ? "/" : ""}`;
}

/** The file or folder a line names when it is one this dialog writes; null for any other rule. */
export function parsePickedLine(line: string): PickedItem | null {
  const text = line.replace(/(?<!\\)\s+$/, "");
  if (!text.startsWith("/") || text.length < 2) return null;
  const dir = text.endsWith("/");
  const body = dir ? text.slice(1, -1) : text.slice(1);
  if (!body || body.includes("//")) return null;
  let rel = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\") {
      if (i + 1 >= body.length) return null;
      rel += body[++i];
    } else if (c === "*" || c === "?" || c === "[" || c === "]") {
      return null;
    } else {
      rel += c;
    }
  }
  if (rel.split("/").some((part) => !part || part === "." || part === "..")) return null;
  return { rel, dir };
}

/** The picked items of a rules file, and the rest of its lines as they were. */
export function splitRules(text: string | null): { picked: PickedItem[]; other: string } {
  const picked: PickedItem[] = [];
  const other: string[] = [];
  for (const line of (text ?? "").replace(/^﻿/, "").split(/\r?\n/)) {
    const item = parsePickedLine(line);
    if (item) picked.push(item);
    else other.push(line);
  }
  while (other.length > 0 && !other[other.length - 1].trim()) other.pop();
  while (other.length > 0 && !other[0].trim()) other.shift();
  return { picked, other: other.join("\n") };
}

/** The text as lines, without a byte order mark or Windows line ends. */
const linesOf = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");

/** Blank lines taken off both ends, and one line end after the last line; "" for no rules. */
function tidy(lines: readonly string[]): string {
  let from = 0;
  let to = lines.length;
  while (from < to && !lines[from].trim()) from++;
  while (to > from && !lines[to - 1].trim()) to--;
  return from < to ? `${lines.slice(from, to).join("\n")}\n` : "";
}

const sameRel = (a: string, b: string, caseless: boolean) => (caseless ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * The rules text with one item left out or brought back, as a tick in the tree does: its line is
 * added after the other picks (first, when there are none), or taken out; leaving out a folder takes
 * out the picks under it. Every other line stays where it was.
 */
export function togglePickedText(text: string, item: PickedItem, caseless = false): string {
  const before = splitRules(text).picked;
  const after = togglePicked(before, item, caseless);
  const kept = linesOf(text).filter((line) => {
    const p = parsePickedLine(line);
    return !p || after.some((a) => sameRel(a.rel, p.rel, caseless));
  });
  const added = after.filter((a) => !before.some((b) => sameRel(a.rel, b.rel, caseless))).map(pickedLine);
  if (added.length === 0) return tidy(kept);
  let last = -1;
  kept.forEach((line, i) => {
    if (parsePickedLine(line)) last = i;
  });
  if (last >= 0) kept.splice(last + 1, 0, ...added);
  else kept.unshift(...added, "");
  return tidy(kept);
}

/** What the dialog saves: the rules when files are left out, none for a folder that had no rules file, and an emptied file for one that had. */
export function rulesToSave(leaveOut: boolean, text: string, hadFile: boolean): string | null {
  const rules = leaveOut ? tidy(linesOf(text)) : "";
  return rules || hadFile ? rules : null;
}

/** Whether an item is left out by a pick of it or of a folder above it. */
export function isPickedOut(picked: readonly PickedItem[], rel: string, caseless = false): boolean {
  const at = caseless ? rel.toLowerCase() : rel;
  return picked.some((p) => {
    const pr = caseless ? p.rel.toLowerCase() : p.rel;
    return pr === at || (p.dir && at.startsWith(`${pr}/`));
  });
}

/** The picks with one item left out or brought back; bringing back a folder brings back what was picked under it too. */
export function togglePicked(picked: readonly PickedItem[], item: PickedItem, caseless = false): PickedItem[] {
  if (picked.some((p) => sameRel(p.rel, item.rel, caseless))) return picked.filter((p) => !sameRel(p.rel, item.rel, caseless));
  const under = item.dir ? picked.filter((p) => !isPickedOut([item], p.rel, caseless)) : [...picked];
  return [...under, item];
}

/** The files every synced folder leaves out, whatever its rules say, as the dialog lists them. */
export const ALWAYS_LEFT_OUT: readonly string[] = [
  "desktop.ini",
  "Thumbs.db",
  ".DS_Store",
  "~$*",
  ".~lock.*#",
  "*.tmp",
  "*.temp",
  "*.crdownload",
  "*.part",
  "$RECYCLE.BIN",
  "System Volume Information",
];
