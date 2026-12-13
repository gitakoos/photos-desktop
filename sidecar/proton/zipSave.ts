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

/* eslint-disable @typescript-eslint/no-explicit-any */

import { isAbsolute } from "node:path";

import { markFromInternet, savedName, streamDownload, takenMillis } from "./download.ts";
import { openDownloader, type OpenedDownloader } from "./downloadSlots.ts";
import { ZipFileWriter } from "./zipWriter.ts";

export type ZipSaveOutcome = "saved" | "cancelled" | "error";
export type ZipSaveStatus = {
  running: boolean;
  total: number;
  done: number;
  failed: number;
  /** Hidden photos asked for and left out, never written into the ZIP. */
  hidden: number;
  outcome: ZipSaveOutcome | null;
};

const state: ZipSaveStatus = { running: false, total: 0, done: 0, failed: 0, hidden: 0, outcome: null };
let stopper: AbortController | null = null;

export function getZipSaveStatus(): ZipSaveStatus {
  return state;
}

export function cancelSaveZip(): void {
  stopper?.abort();
}

/** Stops a running save, which then deletes its file, and forgets a finished one; for a lock. */
export function resetZipSaveState(): void {
  cancelSaveZip();
  if (state.running) return;
  Object.assign(state, { total: 0, done: 0, failed: 0, hidden: 0, outcome: null });
}

// 7-Zip refuses a ZIP AES password outside printable ASCII, so such a ZIP would open nowhere.
export function zipPasswordUsable(password: string): boolean {
  return /^[\x20-\x7e]+$/.test(password);
}

/** `name`, or `name (2).jpg` and on, so no two entries share a name in any letter case. */
export function uniqueEntryName(taken: Set<string>, name: string): string {
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Rejects once `signal` fires, so a stopped save never waits on a download that does not notice. */
function abortedBy(signal: AbortSignal): { promise: Promise<never>; release: () => void } {
  let release = () => {};
  const promise = new Promise<never>((_, reject) => {
    const fire = () => reject(new Error("cancelled"));
    if (signal.aborted) return fire();
    signal.addEventListener("abort", fire, { once: true });
    release = () => signal.removeEventListener("abort", fire);
  });
  promise.catch(() => {});
  return { promise, release };
}

async function addOriginal(photos: any, zip: ZipFileWriter, uid: string, taken: Set<string>, signal: AbortSignal): Promise<boolean> {
  let opened: OpenedDownloader | null = null;
  const stopped = abortedBy(signal);
  const stopDownload = () => opened?.stop();
  signal.addEventListener("abort", stopDownload, { once: true });
  try {
    const node = await Promise.race([photos.getNode(uid), stopped.promise]);
    const name = uniqueEntryName(taken, savedName(node, uid));
    opened = await Promise.race([openDownloader(photos, uid, signal), stopped.promise]);
    const { downloader } = opened;
    const claimed = Number(downloader.getClaimedSizeInBytes?.() ?? 0);
    const when = takenMillis(node);
    await zip.add(name, new Date(when > 0 ? when : Date.now()), claimed, (write) =>
      Promise.race([
        streamDownload(downloader, (chunk) => {
          if (signal.aborted) throw new Error("cancelled");
          return write(chunk);
        }),
        stopped.promise,
      ]),
    );
    taken.add(name.toLowerCase());
    return true;
  } catch {
    opened?.unused();
    return false;
  } finally {
    stopped.release();
    signal.removeEventListener("abort", stopDownload);
  }
}

/** Saves the originals, but for the hidden ones, into one new ZIP file in the background; the UI polls `getZipSaveStatus`. */
export function startSaveZip(
  photos: any,
  uids: string[],
  destFile: string,
  isHidden: (uid: string) => boolean,
  password?: string,
): boolean {
  if (state.running) return false;
  if (!isAbsolute(destFile)) throw new Error("the ZIP file must be a full path");
  if (password && !zipPasswordUsable(password)) throw new Error("the ZIP password must use plain letters, digits and symbols");
  const allowed = uids.filter((uid) => !isHidden(uid));
  const hidden = uids.length - allowed.length;
  if (allowed.length === 0) {
    Object.assign(state, { running: false, total: 0, done: 0, failed: 0, hidden, outcome: "saved" });
    return true;
  }
  const controller = new AbortController();
  stopper = controller;
  Object.assign(state, { running: true, total: allowed.length, done: 0, failed: 0, hidden, outcome: null });
  void runZip(photos, allowed, destFile, password || undefined, controller.signal);
  return true;
}

async function runZip(photos: any, uids: string[], destFile: string, password: string | undefined, signal: AbortSignal): Promise<void> {
  // The count and whether a password is set, never the password, the names or the path.
  process.stderr.write(`[download] zip start: ${uids.length} files, ${state.hidden} hidden left out${password ? ", encrypted" : ""}\n`);
  let zip: ZipFileWriter | null = null;
  try {
    zip = await ZipFileWriter.create(destFile, { password });
    const taken = new Set<string>();
    for (const uid of uids) {
      if (signal.aborted) break;
      if (await addOriginal(photos, zip, uid, taken, signal)) state.done++;
      else if (!signal.aborted) state.failed++;
    }
    if (signal.aborted) {
      await zip.discard();
      state.outcome = "cancelled";
    } else if (state.done === 0) {
      await zip.discard();
      state.outcome = "saved";
    } else {
      await zip.finish();
      markFromInternet(destFile);
      state.outcome = "saved";
    }
  } catch {
    await zip?.discard();
    state.outcome = signal.aborted ? "cancelled" : "error";
  } finally {
    if (stopper?.signal === signal) stopper = null;
    state.running = false;
    process.stderr.write(`[download] zip ${state.outcome}: ${state.done}/${state.total} saved\n`);
  }
}
