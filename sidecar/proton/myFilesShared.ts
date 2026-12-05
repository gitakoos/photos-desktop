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

// Folder uids of the Shared place are no Drive folders: a folder opened from a list carries the list's uid before its own.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { toMillis } from "./nodes.ts";

export const SHARED_BY_ME = "shared-by-me";
export const SHARED_WITH_ME = "shared-with-me";
/** A change asked of an item someone else shares that its role there does not allow. */
export const READ_ONLY = "READ_ONLY";

export type SharedSide = "by" | "with";
export type SharedRole = "viewer" | "editor" | "admin";

/** What a change touches: the item's own content, room inside a folder, or the item's place in the folder it is in. */
export type SharedWrite = "content" | "into" | "place";

/**
 * Whether `role` allows a change of `kind` on an item someone else shares; `atTop` for the item shared
 * with the account itself, whose folder it cannot reach, so it is never renamed, moved or trashed here.
 */
export function maySharedWrite(role: SharedRole, kind: SharedWrite, atTop: boolean): boolean {
  if (role !== "editor" && role !== "admin") return false;
  return kind !== "place" || !atTop;
}

const LISTS: Record<SharedSide, string> = { by: SHARED_BY_ME, with: SHARED_WITH_ME };

/** Which list a folder uid of the Shared place belongs to, and the Drive folder it opens; null for any other uid. */
export function sharedPlace(folderUid: string | undefined): { side: SharedSide; uid?: string } | null {
  if (!folderUid) return null;
  for (const side of ["by", "with"] as const) {
    const list = LISTS[side];
    if (folderUid === list) return { side };
    if (folderUid.startsWith(`${list}:`)) {
      const uid = folderUid.slice(list.length + 1);
      return uid ? { side, uid } : null;
    }
  }
  return null;
}

/** The uid of a list of the Shared place, or of a Drive folder opened from it. */
export const sharedUid = (side: SharedSide, uid?: string): string => (uid ? `${LISTS[side]}:${uid}` : LISTS[side]);

/** The volume a node uid names; empty for a uid that names none. */
export const volumeOf = (uid: string): string => (uid.includes("~") ? uid.slice(0, uid.indexOf("~")) : "");

/** Whether a node lies on another volume than the account's own My files: shared with it by someone else. */
export const onOtherVolume = (uid: string, rootUid: string): boolean =>
  !!volumeOf(uid) && !!volumeOf(rootUid) && volumeOf(uid) !== volumeOf(rootUid);

/** What the account may do with a node shared with it; a role it cannot read counts as viewing only. */
export function sharedRole(node: any): SharedRole {
  const role = String(node?.membership?.role ?? node?.directRole ?? "");
  return role === "admin" || role === "editor" ? role : "viewer";
}

/** Who shared a node with the account, as the share claims it; "" when it says nothing. */
export function sharedBy(node: any): string {
  const by = node?.membership?.sharedBy;
  const who = by?.ok ? by.value : by?.error?.claimedAuthor;
  return typeof who === "string" ? who : "";
}

/** When a node was shared with the account; undefined when it does not say. */
export function sharedAt(node: any): number | undefined {
  const at = toMillis(node?.membership?.inviteTime);
  return Number.isFinite(at) && at > 0 ? at : undefined;
}
