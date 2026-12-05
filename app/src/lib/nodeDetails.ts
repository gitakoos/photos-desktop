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

// How the details panels read what Drive proves about an item: whether its signatures held,
// and its exact byte counts.

import type { AuthorCheck, NodeDetails } from "../../../sidecar/proton/nodeDetailsTypes.ts";

export type { AuthorCheck, NodeDetails };

export type SignaturePart = "key" | "name" | "content";

export type SignatureState = { verified: true; by: string | null } | { verified: false; failed: SignaturePart[] };

type Signers = { keyAuthor?: AuthorCheck; nameAuthor?: AuthorCheck; contentAuthor?: AuthorCheck };

/**
 * Verified only when every signature the item carries held: a folder's key and name, and a
 * file's content too. A file with no content signer read is not verified. Null when the
 * signers were not read at all, so nothing is claimed either way.
 */
export function signatureState(signers: Signers, folder: boolean): SignatureState | null {
  const { keyAuthor, nameAuthor, contentAuthor } = signers;
  if (!keyAuthor || !nameAuthor) return null;
  const failed: SignaturePart[] = [];
  if (!keyAuthor.ok) failed.push("key");
  if (!nameAuthor.ok) failed.push("name");
  if (!folder && !contentAuthor?.ok) failed.push("content");
  if (failed.length > 0) return { verified: false, failed };
  const by = folder ? keyAuthor : contentAuthor!;
  return { verified: true, by: by.ok ? by.value : null };
}

/** The address a signer gave: the verified one, or the one claimed when the check failed; null for an anonymous one. */
export const authorShown = (author: AuthorCheck): string | null => (author.ok ? author.value : author.claimed);

/** A byte count in full, grouped as the locale groups digits. */
export function exactBytes(n: number, locale: string): string {
  return `${new Intl.NumberFormat(locale).format(n)} B`;
}

/** The name the save dialog offers: the item's own, or only its kind for the copy without names. */
export function detailsFileName(name: string, folder: boolean, sensitive: boolean): string {
  const base = sensitive ? name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "item" : folder ? "folder" : "file";
  return `${base}-details.json`;
}
