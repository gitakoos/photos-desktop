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

/** What the album list's selection bar needs to know about one selected album. */
export type AlbumFacts = {
  uid: string;
  photoCount: number;
  /** Kept available offline in the app. */
  offline: boolean;
  /** Someone else's album shared with this user: theirs to delete, this user's to leave. */
  sharedWithMe?: boolean;
};

/** The actions a selection of albums is offered; each one only when it applies to every album picked. */
export type AlbumBulkOffer = {
  share: boolean;
  delete: boolean;
  leave: boolean;
  hide: boolean;
  download: boolean;
  offlineAdd: boolean;
  offlineRemove: boolean;
};

const NOTHING: AlbumBulkOffer = {
  share: false,
  delete: false,
  leave: false,
  hide: false,
  download: false,
  offlineAdd: false,
  offlineRemove: false,
};

/**
 * Deleting is the owner's and leaving the guest's, so a mix of the two offers neither. Download
 * needs a photo somewhere in the selection. Of the offline pair only one is offered, the way the
 * photo bar picks: taking the copies back once every album is already kept.
 */
export function albumBulkOffer(albums: readonly AlbumFacts[]): AlbumBulkOffer {
  if (albums.length === 0) return NOTHING;
  const owned = albums.every((a) => !a.sharedWithMe);
  const allOffline = albums.every((a) => a.offline);
  return {
    // Sharing is the owner's, like deleting. The Albums view lists the owner's albums today, but
    // keeping the same gate here means a mixed or shared-with-you selection never reaches a write.
    share: owned,
    delete: owned,
    leave: albums.every((a) => !!a.sharedWithMe),
    hide: true,
    download: albums.some((a) => a.photoCount > 0),
    offlineAdd: owned && !allOffline,
    offlineRemove: owned && allOffline,
  };
}

/** The selection narrowed to the albums still on screen, so an action never reaches one the user cannot see. */
export function keepShown(selected: ReadonlySet<string>, shown: readonly string[]): Set<string> | null {
  const on = new Set(shown);
  const kept = [...selected].filter((uid) => on.has(uid));
  return kept.length === selected.size ? null : new Set(kept);
}

export type InTurnResult<T> = {
  ok: { uid: string; value: T }[];
  failed: { uid: string; error: unknown }[];
  /** Items after an answer that stopped the run; absent when every item was attempted. */
  unattempted?: string[];
};

export type InTurnOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Runs `step` over the albums one at a time. Each album is its own request on the server, and one
 * that fails leaves the rest to run unless `stopWhen` asks to stop. `onProgress` hears after each
 * attempted album how many are done.
 */
export async function runInTurn<T>(
  uids: readonly string[],
  step: (uid: string) => Promise<T>,
  onProgress?: (progress: { done: number; failed: number; total: number }) => void,
  stopWhen?: (outcome: InTurnOutcome<T>) => boolean,
): Promise<InTurnResult<T>> {
  const result: InTurnResult<T> = { ok: [], failed: [] };
  for (let i = 0; i < uids.length; i++) {
    const uid = uids[i];
    let outcome: InTurnOutcome<T>;
    try {
      const value = await step(uid);
      result.ok.push({ uid, value });
      outcome = { ok: true, value };
    } catch (error) {
      result.failed.push({ uid, error });
      outcome = { ok: false, error };
    }
    onProgress?.({ done: result.ok.length + result.failed.length, failed: result.failed.length, total: uids.length });
    if (stopWhen?.(outcome)) {
      const unattempted = uids.slice(i + 1);
      if (unattempted.length > 0) result.unattempted = unattempted;
      break;
    }
  }
  return result;
}

export type DeleteAnswer = { status: string; count?: number };

/**
 * A delete run sorted by what the server said: gone, held back because photos live only in that
 * album (with how many), or failed.
 */
export function sortDeletes(run: InTurnResult<DeleteAnswer>): {
  deleted: string[];
  stranded: { uid: string; count: number }[];
  failed: string[];
} {
  const deleted: string[] = [];
  const stranded: { uid: string; count: number }[] = [];
  for (const { uid, value } of run.ok) {
    if (value.status === "photosNotInTimeline") stranded.push({ uid, count: value.count ?? 0 });
    else deleted.push(uid);
  }
  return { deleted, stranded, failed: run.failed.map((f) => f.uid) };
}

/** Every photo of the albums once, less the ones already on this computer. */
export function photosToDownload(perAlbum: readonly (readonly string[])[], local: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const list of perAlbum) for (const uid of list) if (!local.has(uid)) out.add(uid);
  return [...out];
}
