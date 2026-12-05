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

import { downloadRevision } from "./myFilesContent.ts";
import { openDownloader } from "./downloadSlots.ts";
import { activeRevisionOf, nodeName } from "./nodes.ts";
import { namedMediaType } from "./documentTypes.ts";

export const NOT_FOUND = "NOT_FOUND";
/** The version asked for is already the file's current one. */
export const IS_CURRENT = "IS_CURRENT";

/** One version of a file in My files, newest first in a list. */
export type FileVersion = {
  uid: string;
  current: boolean;
  createdMs: number;
  size: number;
  /** Who uploaded it as the server signed it; null when it does not say or the signature did not check out. */
  author: string | null;
};

function authorOf(revision: any): string | null {
  const author = revision?.contentAuthor;
  return author?.ok && typeof author.value === "string" ? author.value : null;
}

/** The versions Drive keeps of the file, newest first, the current one marked. */
export async function listVersions(client: any, uid: string, signal?: AbortSignal): Promise<FileVersion[]> {
  const out: FileVersion[] = [];
  for await (const revision of client.iterateRevisions(uid, signal)) {
    out.push({
      uid: String(revision.uid),
      current: revision.state === "active",
      createdMs: new Date(revision.creationTime).getTime(),
      size: Number(revision.claimedSize ?? revision.storageSize ?? 0),
      author: authorOf(revision),
    });
  }
  return out;
}

/** The version `revisionUid` of `uid`, refused when it is not one of that file's own. */
async function versionOf(client: any, uid: string, revisionUid: string): Promise<FileVersion> {
  const found = (await listVersions(client, uid)).find((v) => v.uid === revisionUid);
  if (!found) throw new Error(NOT_FOUND);
  return found;
}

/** An older version, whole, for the viewer to show; within `cap`. */
export async function readVersion(
  client: any,
  uid: string,
  revisionUid: string,
  cap: number,
  signal?: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<Buffer> {
  await versionOf(client, uid, revisionUid);
  return downloadRevision(client, uid, revisionUid, cap, signal, progress);
}

/** Makes an older version the current one again; Drive keeps the one it replaces as a version. */
export async function restoreVersion(client: any, uid: string, revisionUid: string): Promise<void> {
  const version = await versionOf(client, uid, revisionUid);
  if (version.current) throw new Error(IS_CURRENT);
  await client.restoreRevision(revisionUid);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "<name> (version <date>).<ext>", the date in local time with no character a file system refuses. */
export function versionCopyName(name: string, createdMs: number, attempt = 1): string {
  const d = new Date(createdMs);
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  return `${base} (version ${stamp}${attempt > 1 ? ` ${attempt}` : ""})${ext}`;
}

/** How many names a copy tries before it gives up. */
const COPY_NAME_TRIES = 20;

/**
 * An older version saved as a new file beside the original, never over anything: a name in
 * use is tried again with a number. The bytes stream from the download into the upload.
 */
export async function copyVersion(
  client: any,
  uid: string,
  revisionUid: string,
  isSameName: (e: unknown) => boolean,
  now = () => new Date(),
): Promise<{ uid: string; name: string }> {
  const version = await versionOf(client, uid, revisionUid);
  const node = await client.getNode(uid);
  if (!node?.parentUid) throw new Error(NOT_FOUND);
  const mediaType = namedMediaType(nodeName(node) || "", node.mediaType || activeRevisionOf(node)?.mediaType);
  for (let attempt = 1; attempt <= COPY_NAME_TRIES; attempt++) {
    const name = versionCopyName(nodeName(node), version.createdMs, attempt);
    let uploader: any;
    try {
      uploader = await client.getFileUploader(node.parentUid, name, {
        mediaType,
        expectedSize: version.size || null,
        modificationTime: now(),
      });
    } catch (e) {
      if (isSameName(e)) continue;
      throw e;
    }
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    const stop = new AbortController();
    const byRevision = { getFileDownloader: (_uid: string, s?: AbortSignal) => client.getFileRevisionDownloader(revisionUid, s) };
    const downloading = openDownloader(byRevision, uid, stop.signal).then(({ downloader }) =>
      downloader.downloadToStream(pipe.writable).completion(),
    );
    try {
      const upload = await uploader.uploadFromStream(pipe.readable, []);
      const [done] = await Promise.all([upload.completion(), downloading]);
      return { uid: String(done?.nodeUid ?? ""), name };
    } catch (e) {
      stop.abort();
      await pipe.writable.abort().catch(() => {});
      await downloading.catch(() => {});
      if (isSameName(e)) continue;
      throw e;
    }
  }
  throw new Error("NAME_TAKEN");
}
