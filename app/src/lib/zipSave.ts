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

import { invoke } from "@tauri-apps/api/core";

import { rpc } from "./rpc";

export type ZipProgress = { done: number; failed: number; total: number };
export type ZipResult =
  | { outcome: "saved" | "cancelled" | "error"; done: number; failed: number; hidden: number; file: string }
  | { outcome: "dismissed" | "busy" };

type ZipStatus = ZipProgress & { running: boolean; hidden: number; outcome: "saved" | "cancelled" | "error" | null };

const POLL_MS = 300;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The key of what is wrong with a password and its repeat, or null when it can be used. */
export function zipPasswordProblem(password: string, repeat: string): string | null {
  if (!password) return "zip.empty";
  if (!/^[\x20-\x7e]+$/.test(password)) return "zip.ascii";
  if (password !== repeat) return "zip.mismatch";
  return null;
}

/** The name the save dialog suggests: "Photos" and the day, in the local calendar. */
export function zipFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `Photos ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`;
}

/** The last part of a path, for the toast. */
export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export type ZipNote = { key: string; n?: number; vars?: Record<string, string | number> };

function savedNote(done: number, failed: number, file: string): ZipNote | null {
  if (done === 0) return failed > 0 ? { key: "zip.none" } : null;
  if (failed > 0) return { key: "zip.partial", vars: { ok: done, failed, file: fileNameOf(file) } };
  return { key: "zip.saved", n: done, vars: { file: fileNameOf(file) } };
}

/** The result as message keys with their variables, one line each; empty when there is nothing to say. */
export function zipMessages(result: ZipResult): ZipNote[] {
  switch (result.outcome) {
    case "dismissed":
      return [];
    case "busy":
      return [{ key: "zip.busy" }];
    case "cancelled":
      return [{ key: "zip.cancelled" }];
    case "error":
      return [{ key: "zip.failed" }];
    case "saved": {
      const saved = savedNote(result.done, result.failed, result.file);
      const hidden: ZipNote | null = result.hidden > 0 ? { key: "zip.hiddenLeftOut", n: result.hidden } : null;
      return [saved, hidden].filter((note): note is ZipNote => note !== null);
    }
  }
}

export const cancelZipSave = () => rpc("cancelSaveZip").catch(() => {});

/** Asks where to save, then saves the photos into that one ZIP, reporting the count as it climbs. */
export async function saveZip(
  uids: string[],
  password: string | null,
  dialog: { defaultName: string; filterName: string },
  onProgress: (p: ZipProgress) => void,
): Promise<ZipResult> {
  const file = await invoke<string | null>("pick_zip_file", dialog).catch(() => null);
  if (typeof file !== "string") return { outcome: "dismissed" };
  onProgress({ done: 0, failed: 0, total: uids.length });
  const { started } = await rpc<{ started: boolean }>("startSaveZip", {
    uids,
    destFile: file,
    ...(password ? { password } : {}),
  });
  if (!started) return { outcome: "busy" };
  let misses = 0;
  for (;;) {
    let s: ZipStatus;
    try {
      s = await rpc<ZipStatus>("saveZipStatus");
    } catch (e) {
      if (++misses > 5) throw e;
      await delay(POLL_MS);
      continue;
    }
    misses = 0;
    onProgress({ done: s.done, failed: s.failed, total: s.total });
    if (!s.running) return { outcome: s.outcome ?? "error", done: s.done, failed: s.failed, hidden: s.hidden, file };
    await delay(POLL_MS);
  }
}
