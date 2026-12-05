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

import type { MyFilesHit } from "./myFilesBrowse.ts";
import type { KeptFile } from "./myFilesKept.ts";
import { foldText } from "./searchFold.ts";

/** How long the kept index answers before a search reads My files again in the background. */
export const INDEX_FRESH_MS = 10 * 60_000;
/** The most names the index holds; a larger My files is searched by the walk alone past it. */
export const INDEX_MAX = 200_000;

type Stored = { at: number; entries: MyFilesHit[] };

/**
 * Every name in My files with its folder, as the last full read found them, kept sealed on disk so
 * a search answers at once on the next start too. A hit is only a pointer: opening it still goes
 * through the browser's checks against Drive.
 */
export class KeptIndex {
  private stored: Stored | null = null;
  private loaded = false;
  private stale = false;
  /** The folded names, worked out once per index rather than on every search. */
  private folded: string[] | null = null;

  constructor(private readonly file: KeptFile) {}

  private load(): Stored | null {
    if (this.loaded) return this.stored;
    this.loaded = true;
    try {
      const raw = this.file.read();
      const parsed = raw ? JSON.parse(raw.toString("utf8")) : null;
      if (parsed && Number.isFinite(parsed.at) && Array.isArray(parsed.entries)) {
        this.stored = { at: parsed.at, entries: parsed.entries.filter(isHit) };
      }
    } catch {
      /* an unreadable index is built again */
    }
    return this.stored;
  }

  /** Whether there is an index to answer from. */
  has(): boolean {
    return this.load() !== null;
  }

  /** Whether the index should be read again: never built, older than `INDEX_FRESH_MS`, or changed here since. */
  due(now: number): boolean {
    const stored = this.load();
    return !stored || this.stale || now - stored.at > INDEX_FRESH_MS;
  }

  /** Something changed in My files here, so the next search reads it again. */
  markStale(): void {
    this.stale = true;
  }

  /** The names holding `folded` (already folded), in the order they were read. */
  search(folded: string, limit: number): MyFilesHit[] {
    const entries = this.load()?.entries ?? [];
    this.folded ??= entries.map((e) => foldText(e.name));
    const hits: MyFilesHit[] = [];
    for (let i = 0; i < entries.length && hits.length < limit; i++) {
      if (this.folded[i].includes(folded)) hits.push(entries[i]);
    }
    return hits;
  }

  /** The index a full read built, written over the one before; `changed` when My files changed here during the read. */
  replace(entries: MyFilesHit[], at: number, changed = false): void {
    this.stored = { at, entries: entries.slice(0, INDEX_MAX) };
    this.folded = null;
    this.loaded = true;
    this.stale = changed;
    try {
      this.file.write(Buffer.from(JSON.stringify(this.stored)));
    } catch {
      /* an index not written is built again next time */
    }
  }
}

function isHit(v: any): v is MyFilesHit {
  return (
    !!v &&
    typeof v.uid === "string" &&
    typeof v.name === "string" &&
    (v.kind === "file" || v.kind === "folder") &&
    typeof v.parentUid === "string" &&
    typeof v.parentPath === "string"
  );
}
