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

// Saving an edit of a Drive photo or video, as a copy or in the original's place.
//
// Either way the edit takes over what the original has: every album it is in, its favourite and
// the tags that tell what the picture is, its labels and Hidden mark, its date and place; only the
// modification date is its own. A replacement then goes the date editor's way (`finishReplacement`):
// the copy is checked and joined to every album, what this computer keeps moves to it, and the
// original goes to the Drive trash last. Where a step of that fails the original stays, and the
// edit is kept as a copy. So is an edit of a photo whose format the edit cannot be written in, or
// whose video a still would lose (a Live or motion photo).
/* eslint-disable @typescript-eslint/no-explicit-any */

import { PhotoTag } from "@protontech/drive-sdk";

import {
  AlbumMissed,
  albumUidsOf,
  CopyNotHidden,
  finishReplacement,
  freshNode,
  isLivePhoto,
  missingTags,
  placeOf,
  replacing,
  stallOf,
  type DateEditDeps,
  type Replacement,
} from "./dateEdit.ts";
import { addCopyToAlbum } from "./editor.ts";
import { volumeOf } from "./myFilesShared.ts";
import { nodeName, toMillis } from "./nodes.ts";
import { withStallGuard } from "./stallGuard.ts";

export type SaveMode = "copy" | "replace";

/** Why a replacement that was asked for kept the original, the edit saved as a copy. */
export type KeptReason = "album" | "format" | "motion" | "other";

/** What became of a save. */
export type EditSaved = { uid: string; mode: SaveMode; albumFailed?: true; kept?: KeptReason };

/** What an edit is: a photo the editor wrote, or a video. `clip`: the original's bytes hold a motion clip. */
export type EditKind = { kind: "photo"; clip?: boolean } | { kind: "video" };

/** The formats an edited photo can be written in, by the original's media type. */
const PHOTO_FORMATS: Record<string, EditFormat> = { "image/jpeg": "jpeg", "image/jpg": "jpeg", "image/png": "png", "image/webp": "webp" };

export type EditFormat = "jpeg" | "png" | "webp";

export type EditSaveDeps = DateEditDeps & {
  /** Gives `toUid` the labels `fromUid` carries, `fromUid` keeping them. */
  copyLabels: (fromUid: string, toUid: string) => void | Promise<void>;
  /** The volume the account's own photos are on. */
  ownVolume: () => Promise<string>;
  /** Whether the photo lies on one of the account's computers, where nothing is changed. */
  onComputers: (uid: string) => Promise<boolean>;
};

/** What the edit goes up with, taken from the original as Drive holds it now. */
export type EditCarryOver = {
  /** Under the original's stem, for an edit that takes its place. */
  asOriginal: boolean;
  /** What a photo is written as: the original's own format for a replacement, JPEG for a copy. */
  format: EditFormat;
  tags: number[];
  /** The original's capture time, or 0 when it has none. */
  captureMs: number;
  place: [number, number] | null;
  /** The photo the edit takes the place of, marked on the upload (`replacesMarker.ts`); unset for a copy. */
  replaces?: string;
};

/** `meta` as the edit goes up: the original's capture time, and its place where `meta` holds none. */
export function editMetaWith<T extends { captureTime: number | null; latitude: number | null; longitude: number | null }>(
  meta: T,
  carry: EditCarryOver,
): T {
  const place = meta.latitude !== null && meta.longitude !== null ? null : carry.place;
  return {
    ...meta,
    ...(carry.captureMs > 0 ? { captureTime: carry.captureMs } : {}),
    ...(place ? { latitude: place[0], longitude: place[1] } : {}),
  };
}

export const saveModeOf = (raw: unknown): SaveMode => (raw === "replace" ? "replace" : "copy");

const KEPT_TAGS = new Set<number>([PhotoTag.Favorites, PhotoTag.Screenshots, PhotoTag.Selfies, PhotoTag.Portraits, PhotoTag.Panoramas]);

/** The original's tags an edit keeps: Live, motion, burst, RAW and video belong to the file, and the edit's own are worked out anew. */
export function keptTags(tags: readonly number[] | null | undefined): number[] {
  return [...new Set((tags ?? []).filter((tag) => KEPT_TAGS.has(tag)))];
}

const mediaTypeOf = (node: any): string => String(node?.mediaType ?? "").toLowerCase().split(";")[0].trim();

const nameExt = (node: any): string => {
  const name = nodeName(node);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

/** What an edited photo of `node` is written as in its place, or null when the edit cannot be written in its format. */
export function photoFormatOf(node: any): EditFormat | null {
  const type = mediaTypeOf(node);
  if (PHOTO_FORMATS[type]) return PHOTO_FORMATS[type];
  if (type && type !== "image/*" && type !== "application/octet-stream") return null;
  return ({ jpg: "jpeg", jpeg: "jpeg", png: "png", webp: "webp" } as Record<string, EditFormat>)[nameExt(node)] ?? null;
}

/** Whether an edited video, written as MP4, can stand in for `node`. */
export function videoFitsOf(node: any): boolean {
  const type = mediaTypeOf(node);
  if (type === "video/mp4") return true;
  if (type && type !== "video/*" && type !== "application/octet-stream") return false;
  return nameExt(node) === "mp4";
}

/** Whether a replacement may be offered for this photo or video at all: null when it may. */
export function replaceBlock(node: any, uid: string, ownVolume: string, onComputers: boolean, kind: EditKind["kind"] = "photo"): "trashed" | "foreign" | "live" | null {
  if (!node || node.trashTime) return "trashed";
  if (!ownVolume || volumeOf(uid) !== ownVolume || onComputers) return "foreign";
  if (kind === "video" && isLivePhoto(node)) return "live";
  return null;
}

/** Why an offered replacement still keeps the original, the edit saved as a copy: null when it goes ahead. */
export function replaceFallback(node: any, edit: EditKind): "format" | "motion" | null {
  if (edit.kind === "video") return videoFitsOf(node) ? null : "format";
  if (!photoFormatOf(node)) return "format";
  const tags: number[] = node?.photo?.tags ?? [];
  if (isLivePhoto(node) || tags.includes(PhotoTag.LivePhotos) || tags.includes(PhotoTag.MotionPhotos) || edit.clip) return "motion";
  return null;
}

/** Whether an edit can take the place of the photo `node` is; false when that cannot be told. */
export async function canReplace(deps: EditSaveDeps, uid: string, node: any, kind: EditKind["kind"] = "photo"): Promise<boolean> {
  try {
    return replaceBlock(node, uid, await deps.ownVolume(), await deps.onComputers(uid), kind) === null;
  } catch (err) {
    note("telling whether the original can be replaced", err);
    return false;
  }
}

/**
 * Saves an edit of `uid`: `upload` sends it with what it takes over and answers the new node's uid,
 * then the copy is given the rest, or takes the original's place when `mode` asks and the photo allows.
 * `album`, the album the editor was opened in, is joined as well. Throws when the upload fails, and
 * CopyNotHidden, the copy sent to the trash, when an edit of a hidden photo could not be kept hidden.
 */
export async function saveEdit(
  deps: EditSaveDeps,
  uid: string,
  mode: SaveMode,
  upload: (carry: EditCarryOver) => Promise<string>,
  album: string | null | undefined,
  edit: EditKind,
): Promise<EditSaved> {
  const node = await freshNode(deps.photos, uid, stallOf(deps));
  const fallback = mode === "replace" ? replaceFallback(node, edit) : null;
  const replace = mode === "replace" && !fallback && !replacing.has(uid) && (await canReplace(deps, uid, node, edit.kind));
  if (replace) replacing.add(uid);
  try {
    const captureMs = Math.max(0, toMillis(node?.photo?.captureTime));
    const tags = keptTags(node?.photo?.tags);
    const albums = [...new Set([...albumUidsOf(node), ...(album ? [album] : [])])];
    const format = replace && edit.kind === "photo" ? (photoFormatOf(node) ?? "jpeg") : "jpeg";
    const newUid = await upload({ asOriginal: replace, format, tags, captureMs, place: placeOf(node, uid), ...(replace ? { replaces: uid } : {}) });
    let kept: EditSaved["kept"] = mode === "replace" && !replace ? (fallback ?? "other") : undefined;
    if (replace) {
      const e: Replacement = { uid, stage: "uploaded", newUid, albums, tags, expectMs: captureMs };
      try {
        await finishReplacement(deps, e, () => {});
        return { uid: newUid, mode: "replace" };
      } catch (err) {
        if (err instanceof CopyNotHidden) throw await dropCopy(deps, newUid, err);
        if (e.stage === "carried") await deps.carry(newUid, uid).catch((back) => note("carrying back", back));
        note("replacing the original, kept as a copy", err);
        kept = err instanceof AlbumMissed ? "album" : "other";
      }
    }
    const albumFailed = await inheritToCopy(deps, uid, newUid, albums, tags);
    return { uid: newUid, mode: "copy", ...(albumFailed ? { albumFailed: true as const } : {}), ...(kept ? { kept } : {}) };
  } finally {
    if (replace) replacing.delete(uid);
  }
}

/**
 * Gives a copy what its original has that the upload did not carry: the Hidden mark, the tags,
 * every album, the labels. Answers whether an album would not take it.
 */
export async function inheritToCopy(deps: EditSaveDeps, uid: string, newUid: string, albums: string[], tags: number[]): Promise<boolean> {
  try {
    await deps.keepHidden(uid, newUid);
  } catch (err) {
    throw await dropCopy(deps, newUid, err);
  }
  const idleMs = stallOf(deps);
  const copy = await freshNode(deps.photos, newUid, idleMs).catch(() => null);
  const lacking = missingTags(copy, tags);
  if (lacking.length > 0) {
    try {
      for await (const r of withStallGuard(deps.photos.updatePhotos([{ nodeUid: newUid, tagsToAdd: lacking, tagsToRemove: [] }]), idleMs, "updatePhotos")) {
        if (!(r as any).ok) note("marking the copy", (r as any).error ?? "refused");
      }
    } catch (err) {
      note("marking the copy", err);
    }
  }
  const joined = new Set(albumUidsOf(copy));
  let missed = false;
  for (const album of albums) {
    if (!joined.has(album) && !(await addCopyToAlbum(deps.addToAlbum, album, newUid))) missed = true;
  }
  try {
    await deps.copyLabels(uid, newUid);
  } catch (err) {
    note("copying the labels", err);
  }
  return missed;
}

/** Sends a copy that must not stay to the trash; answers `err` to throw. */
async function dropCopy(deps: EditSaveDeps, newUid: string, err: unknown): Promise<unknown> {
  await deps.trash([newUid]).catch((e) => note("trashing the copy", e));
  return err;
}

function note(what: string, err: unknown): void {
  process.stderr.write(`[editsave] ${what}: ${(err as Error)?.message ?? err}\n`);
}
