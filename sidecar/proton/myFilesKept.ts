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

import type { MyFilesEntry, MyFilesListing } from "./myFilesBrowse.ts";

/** The most folders kept; past it the ones read longest ago go. */
export const KEPT_FOLDERS_MAX = 400;

type Kept = { root: string | null; folders: Record<string, { at: number; listing: MyFilesListing }> };

/** Where the listings are read from and written to: sealed with the account's key in the store. */
export type KeptFile = { read: () => Buffer | null; write: (plain: Buffer) => void };

/**
 * The folders of My files as last read from Drive, kept on disk so a folder opens at once on the
 * next start and is then read again. Nothing here is trusted for an action: every change still
 * goes through the browser's own checks against Drive.
 */
export class KeptListings {
  private kept: Kept | null = null;

  constructor(private readonly file: KeptFile) {}

  private load(): Kept {
    if (this.kept) return this.kept;
    let kept: Kept = { root: null, folders: {} };
    try {
      const raw = this.file.read();
      const parsed = raw ? JSON.parse(raw.toString("utf8")) : null;
      if (parsed && typeof parsed === "object" && parsed.folders && typeof parsed.folders === "object") {
        kept = { root: typeof parsed.root === "string" ? parsed.root : null, folders: parsed.folders };
      }
    } catch {
      /* an unreadable copy is read again from Drive */
    }
    this.kept = kept;
    return kept;
  }

  private save(): void {
    try {
      this.file.write(Buffer.from(JSON.stringify(this.kept)));
    } catch {
      /* a copy not written is read from Drive next time */
    }
  }

  /** The folder as last read, the root when no uid is given; null for one never read. */
  get(folderUid?: string): MyFilesListing | null {
    const kept = this.load();
    const uid = folderUid || kept.root;
    return (uid && kept.folders[uid]?.listing) || null;
  }

  /** The revision a file was at when its folder was last read; undefined for one not kept. */
  revisionOf(uid: string): string | undefined {
    for (const folder of Object.values(this.load().folders)) {
      const found = folder.listing.items.find((i) => i.uid === uid);
      if (found) return found.revisionUid;
    }
    return undefined;
  }

  /** A file as its folder was last read, with that folder; null for one not kept. */
  placeOf(uid: string): { entry: MyFilesEntry; parentUid: string } | null {
    for (const folder of Object.values(this.load().folders)) {
      const entry = folder.listing.items.find((i) => i.uid === uid);
      if (entry) return { entry, parentUid: folder.listing.folderUid };
    }
    return null;
  }

  /** Keeps a folder just read from Drive; `root` marks it as the top of My files. */
  put(listing: MyFilesListing, at: number, root: boolean): void {
    const kept = this.load();
    if (root) kept.root = listing.folderUid;
    kept.folders[listing.folderUid] = { at, listing };
    const uids = Object.keys(kept.folders);
    if (uids.length > KEPT_FOLDERS_MAX) {
      uids
        .sort((a, b) => kept.folders[a].at - kept.folders[b].at)
        .slice(0, uids.length - KEPT_FOLDERS_MAX)
        .forEach((uid) => delete kept.folders[uid]);
    }
    this.save();
  }

  /** Changes an item wherever it is kept, as a rename here did on Drive. */
  update(uid: string, change: Partial<MyFilesEntry>): void {
    this.edit((items) => items.map((i) => (i.uid === uid ? { ...i, ...change, uid } : i)));
  }

  /** Takes items out wherever they are kept, as a move to the trash here did on Drive; a folder's own listing goes too. */
  remove(uids: string[]): void {
    const gone = new Set(uids);
    const kept = this.load();
    for (const uid of gone) delete kept.folders[uid];
    this.edit((items) => items.filter((i) => !gone.has(i.uid)));
  }

  private edit(change: (items: MyFilesEntry[]) => MyFilesEntry[]): void {
    const kept = this.load();
    let changed = false;
    for (const folder of Object.values(kept.folders)) {
      const items = change(folder.listing.items);
      if (items.length !== folder.listing.items.length || items.some((i, n) => i !== folder.listing.items[n])) {
        folder.listing = { ...folder.listing, items };
        changed = true;
      }
    }
    if (changed) this.save();
  }
}
