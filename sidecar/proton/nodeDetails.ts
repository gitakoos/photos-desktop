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

// What Drive proves about one file or folder, for the details panels: who made its key, its
// name and its content and whether each signature held, its sizes, times and digest, and the
// same facts written out as a JSON file, whole or without names and addresses.

import { stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import { activeRevisionOf, nodeName, toMillis } from "./nodes.ts";
import type { AuthorCheck, NodeDetails } from "./nodeDetailsTypes.ts";

export type { AuthorCheck, NodeDetails };

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const finite = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const millis = (v: unknown): number | undefined => (v ? finite(toMillis(v)) : undefined);

export function authorCheck(result: any): AuthorCheck {
  if (result?.ok === true) return { ok: true, value: text(result.value) };
  return { ok: false, claimed: text(result?.error?.claimedAuthor) };
}

export function nodeDetails(node: any): NodeDetails {
  const folder = node?.type === "folder";
  const rev = folder ? null : activeRevisionOf(node);
  const storageSize = finite(rev?.storageSize) ?? finite(node?.totalStorageSize);
  const claimedSize = finite(rev?.claimedSize);
  const modified = millis(folder ? node?.folder?.claimedModificationTime : rev?.claimedModificationTime);
  const sha1 = text(rev?.claimedDigests?.sha1);
  return {
    uid: String(node?.uid ?? ""),
    name: nodeName(node),
    type: String(node?.type ?? ""),
    ...(text(node?.mediaType) ? { mediaType: node.mediaType } : {}),
    keyAuthor: authorCheck(node?.keyAuthor),
    nameAuthor: authorCheck(node?.nameAuthor),
    ...(rev ? { contentAuthor: authorCheck(rev.contentAuthor) } : {}),
    isShared: !!node?.isShared,
    creationTime: millis(node?.creationTime) ?? 0,
    ...(modified !== undefined ? { claimedModificationTime: modified } : {}),
    ...(storageSize !== undefined ? { storageSize } : {}),
    ...(claimedSize !== undefined ? { claimedSize } : {}),
    ...(sha1 ? { sha1, sha1Verified: !!rev?.claimedDigests?.sha1Verified } : {}),
    imported: !!(folder ? node?.folder?.isImported : rev?.isImported),
  };
}

const iso = (v: unknown): string | undefined => {
  const ms = millis(v);
  return ms === undefined ? undefined : new Date(ms).toISOString();
};

/** Drops the keys whose value is undefined, so the JSON lists only what Drive gave. */
function defined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

function authorJson(result: any, sensitive: boolean): Record<string, unknown> {
  if (!sensitive) return { ok: result?.ok === true };
  if (result?.ok === true) return { ok: true, value: text(result.value) };
  return { ok: false, error: defined({ claimedAuthor: text(result?.error?.claimedAuthor) ?? undefined, error: text(result?.error?.error) ?? undefined }) };
}

/**
 * The node as a JSON object, by a list of its fields. Without `sensitive`, the name, every
 * address, every author and the digest are left out; the signature results, uid, type, sizes
 * and times stay.
 */
export function detailsJson(node: any, sensitive: boolean): Record<string, unknown> {
  const folder = node?.type === "folder";
  const rev = folder ? null : activeRevisionOf(node);
  return defined({
    uid: text(node?.uid) ?? undefined,
    parentUid: text(node?.parentUid) ?? undefined,
    name: sensitive ? nodeName(node) : undefined,
    keyAuthor: authorJson(node?.keyAuthor, sensitive),
    nameAuthor: authorJson(node?.nameAuthor, sensitive),
    directRole: text(node?.directRole) ?? undefined,
    type: text(node?.type) ?? undefined,
    mediaType: text(node?.mediaType) ?? undefined,
    isShared: !!node?.isShared,
    isSharedByUrl: typeof node?.isSharedByUrl === "boolean" ? node.isSharedByUrl : undefined,
    creationTime: iso(node?.creationTime),
    modificationTime: iso(node?.modificationTime),
    totalStorageSize: finite(node?.totalStorageSize),
    folder: folder && node?.folder ? defined({ isImported: !!node.folder.isImported, claimedModificationTime: iso(node.folder.claimedModificationTime) }) : undefined,
    activeRevision: rev
      ? defined({
          uid: text(rev.uid) ?? undefined,
          creationTime: iso(rev.creationTime),
          contentAuthor: authorJson(rev.contentAuthor, sensitive),
          storageSize: finite(rev.storageSize),
          claimedSize: finite(rev.claimedSize),
          claimedModificationTime: iso(rev.claimedModificationTime),
          claimedDigests:
            sensitive && text(rev.claimedDigests?.sha1)
              ? { sha1: rev.claimedDigests.sha1, sha1Verified: !!rev.claimedDigests.sha1Verified }
              : undefined,
          isImported: !!rev.isImported,
        })
      : undefined,
  });
}

/** Writes the node's details as JSON to the file the user picked in the save dialog, replacing it. */
export async function saveDetails(node: any, path: string, sensitive: boolean): Promise<{ path: string }> {
  const target = resolve(path);
  if (!isAbsolute(path) || !target.toLowerCase().endsWith(".json") || !(await stat(dirname(target)).catch(() => null))?.isDirectory()) {
    throw new Error("NOT_FOUND");
  }
  await writeFile(target, `${JSON.stringify(detailsJson(node, sensitive), null, 2)}\n`, "utf8");
  return { path: target };
}
