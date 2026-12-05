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

import { ThumbnailType } from "@protontech/drive-sdk";

import { activeRevisionOf, driveThumbnailFlags } from "./nodes.ts";
import { withStallGuard } from "./stallGuard.ts";

/** What the small pictures of My files are read with and kept in. */
export type MyThumbDeps = {
  /** A client of this call's own: the SDK's thumbnail reader keeps one batch per client, and a node read before an upload finished is not reused. */
  client: () => any;
  /** The Drive picture kept on disk for this revision of the file. */
  cached: (uid: string, revision: string) => Buffer | null;
  keep: (uid: string, revision: string, bytes: Buffer) => void;
  /** A picture made here of a file Drive keeps none of, still of this revision. */
  local: (uid: string, revision: string) => Buffer | null;
  /** Starts making that picture from the original, of that revision; the window hears of it when it is kept. */
  draw: (uid: string, revision: string, video: boolean) => void;
  /** Whether a picture can be drawn here from the file at all: a photo or a video, not a PDF or a text. */
  drawable?: (node: any) => boolean;
  /** The revision a file was at when its folder was last read, so a kept picture is served without asking Drive. */
  known: (uid: string) => string | undefined;
  log: (line: string) => void;
  stallMs: number;
};

/** A picture as the window shows it. */
export function pictureUrl(bytes: Buffer): string {
  const webp = bytes.length > 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
  const png = bytes.length > 8 && bytes[0] === 0x89 && bytes.toString("latin1", 1, 4) === "PNG";
  return `data:image/${webp ? "webp" : png ? "png" : "jpeg"};base64,${bytes.toString("base64")}`;
}

/** Plain words only, so no name or address in the SDK's message reaches the log. */
function plainWords(error: unknown): string {
  const text = String(error ?? "").split(/\s+/).filter((w) => /^[A-Za-z]{1,20}[.,:]?$/.test(w)).join(" ").slice(0, 80);
  return text || "unknown";
}

/**
 * The small pictures of `uids`, files of My files, as the window shows them by uid: the one
 * kept on disk for the file's current revision, else Drive's, else one made here from the
 * original. A file Drive keeps no picture of is drawn in the background and not answered now.
 */
export async function myFileThumbs(deps: MyThumbDeps, uids: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const unknown: string[] = [];
  for (const uid of uids) {
    const revision = deps.known(uid);
    const kept = revision ? (deps.cached(uid, revision) ?? deps.local(uid, revision)) : null;
    if (kept) out[uid] = pictureUrl(kept);
    else unknown.push(uid);
  }
  if (unknown.length === 0) return out;
  uids = unknown;
  const client = deps.client();
  const files = new Map<string, { revision: string; video: boolean; drive: boolean; drawable: boolean }>();
  const why = new Map<string, number>();
  const note = (reason: string) => why.set(reason, (why.get(reason) ?? 0) + 1);
  try {
    for await (const node of withStallGuard(client.iterateNodes(uids), deps.stallMs, "iterateNodes(my files thumbnails)")) {
      const revision = activeRevisionOf(node);
      if ((node as any).missingUid || typeof (node as any).uid !== "string" || typeof revision?.uid !== "string") {
        note("not found");
        continue;
      }
      files.set((node as any).uid, {
        revision: revision.uid,
        video: String((node as any).mediaType ?? "").startsWith("video/"),
        drive: Array.isArray(revision.thumbnails) && revision.thumbnails.some((t: any) => t?.type === ThumbnailType.Type1),
        drawable: deps.drawable?.(node) ?? true,
      });
    }
  } catch (e) {
    deps.log(`[myfiles] thumbnails failed: ${(e as Error)?.name ?? "error"}\n`);
    return out;
  }

  const listed = await driveThumbnailFlags(client, [...files.keys()].filter((uid) => !files.get(uid)!.drive), ThumbnailType.Type1, deps.stallMs);
  for (const [uid, has] of listed) if (has) files.get(uid)!.drive = true;

  const ask: string[] = [];
  const none: string[] = [];
  for (const [uid, file] of files) {
    const kept = deps.cached(uid, file.revision);
    if (kept) out[uid] = pictureUrl(kept);
    else (file.drive ? ask : none).push(uid);
  }

  if (ask.length > 0) {
    try {
      for await (const r of withStallGuard(client.iterateThumbnails(ask, ThumbnailType.Type1), deps.stallMs, "iterateThumbnails(my files)")) {
        const uid = (r as any).nodeUid;
        const file = files.get(uid);
        if (!file) continue;
        if ((r as any).ok) {
          const bytes = Buffer.from((r as any).thumbnail);
          deps.keep(uid, file.revision, bytes);
          out[uid] = pictureUrl(bytes);
        } else note(plainWords((r as any).error));
      }
    } catch (e) {
      deps.log(`[myfiles] thumbnails failed: ${(e as Error)?.name ?? "error"}\n`);
    }
  }

  for (const uid of none) {
    const file = files.get(uid)!;
    const made = deps.local(uid, file.revision);
    if (made) out[uid] = pictureUrl(made);
    else if (!file.drawable) note("none on Drive");
    else {
      note("none on Drive, drawn here");
      deps.draw(uid, file.revision, file.video);
    }
  }

  if (why.size > 0) {
    const reasons = [...why].map(([w, n]) => `${n}x ${w}`).join("; ");
    deps.log(`[myfiles] thumbnails asked=${uids.length} got=${Object.keys(out).length} none: ${reasons}\n`);
  }
  return out;
}

/** The key a Drive picture of one revision of a file in My files is kept under on disk. */
export function thumbKey(uid: string, revision: string): string {
  return `myfiles:${uid}:${revision}`;
}
