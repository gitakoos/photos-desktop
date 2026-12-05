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

import type { SaveFormat } from "./editorRender";
import { baseName, extensionOf, type LocalFileInfo } from "./localFile";

/** The editors' two ways to save: as a copy beside the original, or in the original's place. */
export type SaveMode = "copy" | "replace";

/** Why a replacement that was asked for kept the original, the edit saved as a copy. */
export type KeptReason = "album" | "format" | "motion" | "other";

/** What a save came to. `kept`: the original could not be replaced, so it stayed and the edit is a copy. */
export type SaveOutcome = { mode: SaveMode; kept?: KeptReason; albumFailed?: boolean };

/** What a save hands back: the caller's result (a path or a uid) and what it came to. */
export type EditDone = { result: string | null; outcome: SaveOutcome };

/** The save panel's choices: Save as copy always, Replace the original where the source allows it. */
export const saveChoices = (replace: boolean): SaveMode[] => (replace ? ["copy", "replace"] : ["copy"]);

/** Whether an edit can take a file's place on this computer: one renamed and trashed where it is, with its copy beside it. */
export function localReplaceable(info: Pick<LocalFileInfo, "canRename" | "canTrash" | "savesBeside"> | null | undefined): boolean {
  return !!info && info.canRename !== false && info.canTrash !== false && info.savesBeside !== false;
}

/** My files: a copy is a new file in the folder (the folder and the network); a replacement is the file's next version (the file). */
export function myFilesChoices(rights: { content: boolean; place: boolean }, offline: boolean, fitsVersion = true): SaveMode[] {
  return [...(rights.place && !offline ? ["copy" as const] : []), ...(rights.content && fitsVersion ? ["replace" as const] : [])];
}

/** A video edit replaces its original only as one whole video; split parts, frames and GIFs are copies. */
export function videoSaveMode(mode: SaveMode, kind: "video" | "gif" | "frame", parts: number): SaveMode {
  return mode === "replace" && kind === "video" && parts === 1 ? "replace" : "copy";
}

/** How long a viewer shows what a save that did not go as asked says: a sentence to read, not a word. */
export const SAVE_WARN_MS = 8000;

/** The words a finished save of a photo or a video shows, and whether they say something did not go as asked. */
export function savedMessage(outcome: SaveOutcome, media: "photo" | "video" = "photo"): { key: string; warn: boolean } {
  if (outcome.kept === "album") return { key: "editor.replaceKeptAlbum", warn: true };
  if (outcome.kept === "format") return { key: media === "video" ? "editor.replaceKeptVideoFormat" : "editor.replaceKeptFormat", warn: true };
  if (outcome.kept === "motion") return { key: "editor.replaceKeptMotion", warn: true };
  if (outcome.kept) return { key: "editor.replaceKept", warn: true };
  if (outcome.albumFailed) return { key: "editor.albumAddFailed", warn: true };
  return { key: outcome.mode === "replace" ? "editor.replaced" : "editor.saved", warn: false };
}

const OWN_FORMATS: Record<string, SaveFormat> = { ".jpg": "jpeg", ".jpeg": "jpeg", ".jpe": "jpeg", ".jfif": "jpeg", ".png": "png", ".webp": "webp" };

/** The format an edit of the photo at `path` is written in to take its place, or null when it cannot be. */
export function localPhotoFormat(path: string): SaveFormat | null {
  return OWN_FORMATS[extensionOf(path)] ?? null;
}

/**
 * How an edit of a photo on this computer is saved: a replacement in the original's own format, or,
 * where the edit cannot take its place (its format, or the video of a motion photo), a JPEG copy
 * saying why. `picked` is the format chosen for a copy.
 */
export function localPhotoPlan(path: string, mode: SaveMode, picked: SaveFormat, clip: boolean): { mode: SaveMode; format: SaveFormat; kept?: KeptReason } {
  if (mode === "copy") return { mode, format: picked };
  const own = localPhotoFormat(path);
  if (!own) return { mode: "copy", format: "jpeg", kept: "format" };
  if (clip) return { mode: "copy", format: "jpeg", kept: "motion" };
  return { mode, format: own };
}

/** How an edited video, an MP4, is saved on this computer: in the original's place only when that is an MP4 too. */
export function localVideoPlan(path: string, mode: SaveMode): { mode: SaveMode; kept?: KeptReason } {
  return mode === "replace" && extensionOf(path) !== ".mp4" ? { mode: "copy", kept: "format" } : { mode };
}

/** What replacing a file on this computer does to the disk; the host's commands in the app. */
export type LocalReplaceSteps = {
  /** Moves a file to the Recycle Bin or the trash, never deleting it. */
  recycle: (path: string) => Promise<void>;
  /** Renames a file in its folder, refused when the name is taken; answers the new path. */
  rename: (path: string, newName: string) => Promise<string>;
};

/**
 * Puts the edit already written at `written`, beside `original`, in its place under the original's
 * name: the original to the trash first, then the edit renamed, so no step that fails leaves
 * neither. A rename refused after that leaves the edit under its own name.
 */
export async function replaceLocalFile(steps: LocalReplaceSteps, original: string, written: string): Promise<{ path: string; replaced: boolean }> {
  try {
    await steps.recycle(original);
  } catch {
    return { path: written, replaced: false };
  }
  return { path: await steps.rename(written, baseName(original)).catch(() => written), replaced: true };
}

/** A save on this computer as `plan` says: the edit written by `write`, then put in the original's place for "replace". */
export async function saveLocal(
  steps: LocalReplaceSteps,
  original: string,
  plan: { mode: SaveMode; kept?: KeptReason },
  write: () => Promise<string>,
): Promise<EditDone> {
  const written = await write();
  if (plan.mode === "copy") return { result: written, outcome: { mode: "copy", ...(plan.kept ? { kept: plan.kept } : {}) } };
  const done = await replaceLocalFile(steps, original, written);
  return { result: done.path, outcome: done.replaced ? { mode: "replace" } : { mode: "copy", kept: "other" } };
}
