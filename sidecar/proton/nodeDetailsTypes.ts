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

// The details of one item as the sidecar hands them to the window; no Node.js in here, so the window can import it.

/** A signer as checked: the verified address (null for an anonymous one), or the address claimed when the check failed. */
export type AuthorCheck = { ok: true; value: string | null } | { ok: false; claimed: string | null };

export type NodeDetails = {
  uid: string;
  name: string;
  type: string;
  mediaType?: string;
  keyAuthor: AuthorCheck;
  nameAuthor: AuthorCheck;
  /** Left out for a folder, and for a file whose revision could not be read. */
  contentAuthor?: AuthorCheck;
  isShared: boolean;
  /** When Drive got the item. */
  creationTime: number;
  /** The modification time the uploader's file system gave it. */
  claimedModificationTime?: number;
  /** The bytes Drive stores, encrypted. */
  storageSize?: number;
  /** The size before encryption, as the uploader claims it. */
  claimedSize?: number;
  sha1?: string;
  sha1Verified?: boolean;
  /** Brought in by Easy Switch on the account's behalf. */
  imported: boolean;
};
