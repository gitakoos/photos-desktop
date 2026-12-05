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

// The rules behind My files' side panes and its move and copy picker: how wide the preview
// pane may be, which files open in it, which item the arrow keys go to, and which folders
// a move or copy may land in.

import { opensInBrowser, previewKindOf } from "./filePreview";
import { isVideoEntry, type MyFilesEntry } from "./myFiles";

export const PANE_MIN = 280;
export const PANE_MAX = 900;
export const PANE_DEFAULT = 420;
/** The narrowest the list beside the pane may get. */
export const LIST_MIN = 320;
/** How far one arrow key press moves the pane's edge; Shift moves it four times as far. */
export const PANE_KEY_STEP = 16;

/** The pane's width kept between its bounds, and narrow enough to leave the list its room in `space`. */
export function clampPaneWidth(width: number, space?: number): number {
  const roomy = space !== undefined && Number.isFinite(space) ? Math.max(PANE_MIN, Math.min(PANE_MAX, space - LIST_MIN)) : PANE_MAX;
  if (!Number.isFinite(width)) return Math.min(PANE_DEFAULT, roomy);
  return Math.round(Math.max(PANE_MIN, Math.min(roomy, width)));
}

/** The pane's width after a key on its edge, or null for a key that does not resize. The pane sits on the right, so Left widens it; Home and End go to its narrowest and widest. */
export function resizeByKey(width: number, key: string, shift: boolean, space?: number): number | null {
  const step = shift ? PANE_KEY_STEP * 4 : PANE_KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return clampPaneWidth(width + step, space);
    case "ArrowRight":
      return clampPaneWidth(width - step, space);
    case "Home":
      return PANE_MIN;
    case "End":
      return clampPaneWidth(PANE_MAX, space);
    default:
      return null;
  }
}

/** What kinds of file the reader chose to open in the pane rather than in the full viewer. */
export type PaneKinds = { documents: boolean; photos: boolean; videos: boolean };

/** Which of the reader's choices a file falls under; null for a folder, a Proton Docs or Sheets file, or a file nothing here can show. */
export function paneKindOf(entry: Pick<MyFilesEntry, "kind" | "name" | "isMedia" | "mediaType">): keyof PaneKinds | null {
  if (entry.kind !== "file") return null;
  if (entry.isMedia) return isVideoEntry(entry) ? "videos" : "photos";
  const kind = previewKindOf(entry);
  return kind && !opensInBrowser(kind) ? "documents" : null;
}

/** Whether a file opens in the pane under the reader's choice. */
export function opensInPane(entry: Pick<MyFilesEntry, "kind" | "name" | "isMedia" | "mediaType">, chosen: PaneKinds): boolean {
  const kind = paneKindOf(entry);
  return kind !== null && chosen[kind];
}

/** The item an Up (-1) or Down (+1) key goes to from `current`; it stops at either end. With nothing current, Down takes the first and Up the last. */
export function stepItem(order: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (order.length === 0) return null;
  const at = current === null ? -1 : order.indexOf(current);
  if (at < 0) return step === 1 ? order[0] : order[order.length - 1];
  return order[Math.max(0, Math.min(order.length - 1, at + step))];
}

/** The top of My files in the picker, which has no uid of its own there. */
export const PICKER_ROOT = "";

/** What rules a folder out as a destination. */
export type PickerLimits = {
  /** The folders being moved or copied: neither they nor anything under them can take them. */
  blocked: ReadonlySet<string>;
  /** On a move, the folder the items are in now, `PICKER_ROOT` for the top; its sub-folders stay open to pick. */
  currentParent?: string;
};

/** The folders from the top down to `key`, the top left out, as `parentOf` knows them. */
export function ancestorsOf(key: string, parentOf: ReadonlyMap<string, string>): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let at = parentOf.get(key);
  while (at !== undefined && at !== PICKER_ROOT && !seen.has(at)) {
    seen.add(at);
    chain.unshift(at);
    at = parentOf.get(at);
  }
  return chain;
}

/** Whether a folder sits in or under one being moved or copied, so it cannot even be opened. */
export function isBlocked(key: string, parentOf: ReadonlyMap<string, string>, limits: PickerLimits): boolean {
  if (limits.blocked.has(key)) return true;
  return ancestorsOf(key, parentOf).some((uid) => limits.blocked.has(uid));
}

/** Whether a folder can be the destination: not blocked, and not where a move starts from. */
export function canLandIn(key: string, parentOf: ReadonlyMap<string, string>, limits: PickerLimits): boolean {
  if (limits.currentParent !== undefined && key === limits.currentParent) return false;
  return !isBlocked(key, parentOf, limits);
}

/** What the reader set for the side pane: whether files open beside the list, its width, and which kinds open there. */
export type PanePrefs = { split: boolean; width: number; kinds: PaneKinds };

export const PANE_PREFS_KEY = "myFilesPanePrefs";
export const DEFAULT_PANE_PREFS: PanePrefs = { split: false, width: PANE_DEFAULT, kinds: { documents: true, photos: true, videos: true } };

/** The kept settings read back; anything missing or broken takes its default. */
export function parsePanePrefs(raw: string | null): PanePrefs {
  let got: unknown = null;
  try {
    got = raw ? JSON.parse(raw) : null;
  } catch {
    got = null;
  }
  if (!got || typeof got !== "object") return DEFAULT_PANE_PREFS;
  const o = got as Record<string, unknown>;
  const k = (o.kinds && typeof o.kinds === "object" ? o.kinds : {}) as Record<string, unknown>;
  const flag = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const d = DEFAULT_PANE_PREFS;
  return {
    split: flag(o.split, d.split),
    width: typeof o.width === "number" ? clampPaneWidth(o.width) : d.width,
    kinds: { documents: flag(k.documents, d.kinds.documents), photos: flag(k.photos, d.kinds.photos), videos: flag(k.videos, d.kinds.videos) },
  };
}

export function loadPanePrefs(): PanePrefs {
  try {
    return parsePanePrefs(localStorage.getItem(PANE_PREFS_KEY));
  } catch {
    return DEFAULT_PANE_PREFS;
  }
}

export function savePanePrefs(prefs: PanePrefs): void {
  try {
    localStorage.setItem(PANE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // A full or closed store keeps the settings for this run only.
  }
}

/** What the side pane shows: the details of an item, or a file itself when split view opens it there. */
export type PaneContent = { uid: string; mode: "details" | "preview" } | null;

/** Whether opening a file shows it beside the list: only while split view is on, and for the kinds chosen there. */
export function opensBeside(entry: Pick<MyFilesEntry, "kind" | "name" | "isMedia" | "mediaType">, prefs: Pick<PanePrefs, "split" | "kinds">): boolean {
  return prefs.split && entry.kind === "file" && opensInPane(entry, prefs.kinds);
}

/** The pane once split view is turned off: a file shown beside the list goes back to its details. */
export function paneWithSplit(now: PaneContent, split: boolean): PaneContent {
  return !split && now?.mode === "preview" ? { uid: now.uid, mode: "details" } : now;
}

/**
 * What a click on an item does. Ctrl toggles it and Shift adds the run up to it. Otherwise, with
 * split view a plain click shows it beside the list (or toggles it while some are selected); without,
 * it becomes the only one selected and shows in the pane when the pane is open. The second click
 * of a double click does nothing, as the double click opens the item.
 */
export function clickAction(click: {
  split: boolean;
  paneOpen: boolean;
  selecting: boolean;
  ctrl?: boolean;
  shift?: boolean;
  detail?: number;
}): { select: "toggle" | "only" | null; pane: boolean } {
  if ((click.detail ?? 1) > 1) return { select: null, pane: false };
  if (click.ctrl || click.shift) return { select: "toggle", pane: false };
  if (click.split) return click.selecting ? { select: "toggle", pane: false } : { select: null, pane: true };
  return { select: "only", pane: click.paneOpen };
}

/** The pane after a plain click on an item: a file already previewed beside the list keeps the pane in preview for the next file that can show there. */
export function paneAfterClick(now: PaneContent, uid: string, previewable: boolean): PaneContent {
  return { uid, mode: now?.mode === "preview" && previewable ? "preview" : "details" };
}

/** The address Proton Docs creates a new document or spreadsheet at, in the folder `folderUid`; null for a uid that is not a Drive node's. */
export function newDocumentUrl(folderUid: string, type: "doc" | "sheet"): string | null {
  const parts = folderUid.split("~");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const url = new URL(`https://docs.proton.me/${type}`);
  url.searchParams.append("mode", "create");
  url.searchParams.append("volumeId", parts[0]);
  url.searchParams.append("parentLinkId", parts[1]);
  return url.toString();
}

/** Whether the folder is read again when the window comes back into focus: not more often than `gapMs`. */
export function refreshOnFocus(lastMs: number, nowMs: number, gapMs = 5000): boolean {
  return nowMs - lastMs >= gapMs;
}

/** What F2 renames: the one item selected, or with nothing selected the item the pane shows. */
export function renameTargets<T>(selection: readonly T[], paneEntry: T | null): readonly T[] {
  return selection.length === 0 && paneEntry ? [paneEntry] : selection;
}

/** The hint in the name box: a new folder or a folder being renamed asks for a folder name, a file for a file name. */
export function namePlaceholderKey(naming: { kind: "new" } | { kind: "rename"; entry: Pick<MyFilesEntry, "kind"> }): string {
  return naming.kind === "rename" && naming.entry.kind === "file" ? "photos.namePlaceholder" : "myFilesPanes.folderName";
}
