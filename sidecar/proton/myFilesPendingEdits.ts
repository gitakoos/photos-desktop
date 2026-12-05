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

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

import { NodeType } from "@protontech/drive-sdk";

import { isSameName } from "./myFilesBrowse.ts";
import type { KeptFile } from "./myFilesKept.ts";
import type { OfflineSink } from "./myFilesOffline.ts";
import type { Thumbnail } from "./myFilesContent.ts";
import { activeRevisionOf, nodeName } from "./nodes.ts";
import { isTransient } from "./transient.ts";

/** The first wait after a failed upload; each further failure doubles it up to `RETRY_MAX_MS`. */
export const RETRY_FIRST_MS = 30_000;
export const RETRY_MAX_MS = 60 * 60_000;

export const LOCKED = "LOCKED";
export const CANCELLED = "CANCELLED";
export const CONTENT_MISSING = "CONTENT_MISSING";

/** Bytes as a stream, or the path of a file holding them. */
export type PendingSource = AsyncIterable<Uint8Array> | string;

export type PendingEditInput = {
  uid: string;
  name: string;
  parentUid: string;
  /** The revision the edit was made from. */
  baseRevisionUid: string;
  content: PendingSource;
  mediaType: string;
  modificationTime: Date | number;
  additionalMetadata?: object;
  /** A video's length after the edit. */
  durationMs?: number;
};

/** Sealed blobs under keys of their own, never the kept copy's: unpinning or a sync must not take an edit. */
export type PendingBlobs = {
  open(key: string): OfflineSink;
  has(key: string): boolean;
  read(key: string, signal?: AbortSignal): AsyncIterable<Uint8Array>;
  /** Writes the plaintext over `dest`, removing it when it fails; answers the byte count. */
  copyTo(key: string, dest: string, cancelled?: () => boolean): Promise<number>;
  remove(key: string): void;
};

/** The part of the Drive client the queue uses, as the SDK names it. */
export type PendingClient = {
  getNode(uid: string): Promise<any>;
  getMyFilesRootFolder(): Promise<any>;
  getAvailableName(parentUid: string, name: string, type: NodeType): Promise<string>;
  getFileRevisionUploader(uid: string, metadata: any, signal?: AbortSignal): Promise<any>;
  getFileUploader(parentUid: string, name: string, metadata: any, signal?: AbortSignal): Promise<any>;
  iterateFolderChildren(parentUid: string, filterOptions?: { type?: NodeType }, signal?: AbortSignal): AsyncIterable<any>;
};

export type PendingEditsDeps = {
  file: KeptFile;
  blobs: PendingBlobs;
  /** Null when Drive cannot be reached. */
  client: () => PendingClient | null;
  now?: () => number;
  log?: (line: string) => void;
  /** False while the account is locked: nothing is read, queued or written then. */
  ready?: () => boolean;
  /** Asked to call `drain` again after `delayMs`, when a failed upload waits for its next try. */
  wake?: (delayMs: number) => void;
  thumbnails?: (edit: PendingContent) => Promise<Thumbnail[]>;
  /** Told of an edit that became the file's next revision, while its bytes are still here. */
  adopt?: (edit: PendingContent, revisionUid: string) => Promise<void>;
};

export type PendingState = "queued" | "uploading" | "failed";

export type PendingEditView = {
  uid: string;
  name: string;
  state: PendingState;
  error?: string;
  queuedAt: number;
  attempts: number;
  nextAt: number;
  size: number;
};

/** An edit waiting here, as readers of the kept copy see it. */
export type PendingContent = {
  uid: string;
  key: string;
  name: string;
  parentUid: string;
  mediaType: string;
  size: number;
  sha1: string;
  baseRevisionUid: string;
  modifiedMs: number;
  durationMs?: number;
};

export type DrainResult =
  | { uid: string; kind: "uploaded"; revisionUid: string; size: number; modifiedMs: number }
  | { uid: string; kind: "conflictCopy"; newUid: string; name: string }
  | { uid: string; kind: "failed"; error: string };

type Entry = PendingContent & {
  additionalMetadata?: object;
  queuedAt: number;
  attempts: number;
  nextAt: number;
  error?: string;
  /** Written before a copy is sent, so a copy that landed before the entry could be dropped is found, not sent twice. */
  copy?: { folderUid: string; name: string };
};

type Queue = {
  v: 1;
  seq: number;
  items: Record<string, Entry>;
  /** The revision each file's last upload from here replaced, so a later edit made on the kept copy follows it. */
  landed: Record<string, { from: string; to: string }>;
};

const GONE = Symbol("gone");
const DEEPEST = 64;
const NOT_EXISTS_CODE = 2501;

/** Drive's own word that an item does not exist; a failed connection never counts. */
export function isMissing(e: unknown): boolean {
  const err = (e && typeof e === "object" ? e : {}) as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown };
  if (Number(err.code) === NOT_EXISTS_CODE) return true;
  const status = Number(err.statusCode ?? err.status ?? 0);
  if (status === 404 || status === 410) return true;
  return err.name === "ValidationError" && err.code === undefined;
}

/**
 * Whether a change of a file goes into the queue rather than failing: always once an edit of it
 * waits there, else only when Drive could not be reached (`error` transient, or none tried). A file
 * kept offline queues any change; any other file only a save whose folder and name are known here.
 */
export function editGoesToQueue(at: { pending: boolean; kept: boolean; saving: boolean; placeKnown: boolean; error?: unknown; tried: boolean }): boolean {
  if (at.pending) return true;
  if (at.tried && !isTransient(at.error)) return false;
  if (at.kept) return true;
  return at.tried && at.saving && at.placeKnown;
}

/** "<base> (edited offline).<ext>". */
export function editedOfflineName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (edited offline)${name.slice(dot)}` : `${name} (edited offline)`;
}

/** Whether a revision holds exactly the edit: by its digest, and by its size where Drive claims one. */
function holdsEdit(revision: any, entry: { sha1: string; size: number }): boolean {
  const sha1 = revision?.claimedDigests?.sha1;
  if (typeof sha1 !== "string" || sha1.toLowerCase() !== entry.sha1) return false;
  const size = revision?.claimedSize;
  return size === undefined || size === null || Number(size) === entry.size;
}

/**
 * Whether a copy found under the name written for it is that copy: by its digest when Drive
 * claims one, else by its size. The name was taken free for this copy, so a match is not chance.
 */
function isOurCopy(revision: any, entry: { sha1: string; size: number }): boolean {
  if (typeof revision?.claimedDigests?.sha1 === "string") return holdsEdit(revision, entry);
  return revision?.claimedSize !== undefined && Number(revision.claimedSize) === entry.size;
}

const errorText = (e: unknown): string => String((e as Error)?.message ?? e) || "error";

/**
 * Edits saved with no network, of files kept offline or open in an editor, each sealed here until Drive takes it. One
 * edit per file: a newer one replaces the older. An entry goes only once Drive confirmed its
 * upload, as the file's next revision when the file is still at the revision the edit was made
 * from, otherwise as a new file beside it.
 */
export class MyFilesPendingEdits {
  private queue: Queue | null = null;
  private running: Promise<DrainResult[]> | null = null;
  private again = false;
  private stopped = false;
  private current: { uid: string; key: string; stop: AbortController } | null = null;
  private retired = new Set<string>();

  constructor(private readonly deps: PendingEditsDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private isReady(): boolean {
    return !this.deps.ready || this.deps.ready();
  }

  private load(): Queue {
    if (this.queue) return this.queue;
    const empty: Queue = { v: 1, seq: 0, items: {}, landed: {} };
    if (!this.isReady()) return empty;
    let queue = empty;
    try {
      const raw = this.deps.file.read();
      const parsed = raw ? JSON.parse(raw.toString("utf8")) : null;
      if (parsed && parsed.items && typeof parsed.items === "object") {
        queue = {
          v: 1,
          seq: Number(parsed.seq) || 0,
          items: parsed.items,
          landed: parsed.landed && typeof parsed.landed === "object" ? parsed.landed : {},
        };
      }
    } catch {
      /* an unreadable queue reads as empty; its blobs stay until freed */
    }
    this.queue = queue;
    return queue;
  }

  private save(): void {
    if (!this.queue || !this.isReady()) return;
    this.deps.file.write(Buffer.from(JSON.stringify(this.queue)));
  }

  /** Seals an edit; the file's earlier edit waiting here, if any, is replaced only once this one is whole. */
  async enqueue(input: PendingEditInput): Promise<PendingEditView> {
    if (!this.isReady()) throw new Error(LOCKED);
    const seq = ++this.load().seq;
    const key = `pending:${input.uid}:${seq}`;
    const sink = this.deps.blobs.open(key);
    const hash = createHash("sha1");
    let size = 0;
    try {
      const source = typeof input.content === "string" ? createReadStream(input.content) : input.content;
      for await (const chunk of source) {
        const bytes = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk as string);
        hash.update(bytes);
        size += bytes.byteLength;
        await sink.write(bytes);
      }
      await sink.finish();
    } catch (e) {
      await sink.abort();
      throw e;
    }
    if (!this.isReady()) {
      this.deps.blobs.remove(key);
      throw new Error(LOCKED);
    }
    const queue = this.load();
    const before = queue.items[input.uid];
    const landed = queue.landed[input.uid];
    const base = before?.baseRevisionUid ?? (landed?.from === input.baseRevisionUid ? landed.to : input.baseRevisionUid);
    const at = this.now();
    queue.items[input.uid] = {
      uid: input.uid,
      key,
      name: input.name,
      parentUid: input.parentUid,
      mediaType: input.mediaType,
      size,
      sha1: hash.digest("hex"),
      baseRevisionUid: base,
      modifiedMs: input.modificationTime instanceof Date ? input.modificationTime.getTime() : input.modificationTime,
      ...(input.additionalMetadata ? { additionalMetadata: input.additionalMetadata } : {}),
      ...(input.durationMs ? { durationMs: input.durationMs } : {}),
      queuedAt: before?.queuedAt ?? at,
      attempts: 0,
      nextAt: 0,
    };
    try {
      this.save();
    } catch (e) {
      if (before) queue.items[input.uid] = before;
      else delete queue.items[input.uid];
      this.deps.blobs.remove(key);
      throw e;
    }
    if (before) this.release(before.key);
    this.deps.log?.(`[myfiles pending] queued an edit of ${size} bytes\n`);
    return this.view(queue.items[input.uid]);
  }

  /** The edit waiting for a file, which the kept copy is read as until it is uploaded; null for none. */
  pending(uid: string): PendingContent | null {
    const entry = this.load().items[uid];
    if (!entry) return null;
    const { additionalMetadata: _m, queuedAt: _q, attempts: _a, nextAt: _n, error: _e, ...content } = entry;
    return content;
  }

  has(uid: string): boolean {
    return uid in this.load().items;
  }

  /** The waiting edit's bytes; null for a file with none. */
  read(uid: string, signal?: AbortSignal): AsyncIterable<Uint8Array> | null {
    const entry = this.load().items[uid];
    return entry ? this.deps.blobs.read(entry.key, signal) : null;
  }

  /** Writes the waiting edit's bytes to `dest`; throws NOT_FOUND for a file with none. */
  async copyTo(uid: string, dest: string, cancelled?: () => boolean): Promise<number> {
    const entry = this.load().items[uid];
    if (!entry) throw new Error("NOT_FOUND");
    return this.deps.blobs.copyTo(entry.key, dest, cancelled);
  }

  list(): PendingEditView[] {
    return Object.values(this.load().items)
      .sort((a, b) => a.queuedAt - b.queuedAt)
      .map((e) => this.view(e));
  }

  /** Gives up a file's waiting edit and its bytes; an upload of it in flight is stopped. */
  discard(uid: string): boolean {
    const queue = this.load();
    const entry = queue.items[uid];
    if (!entry) return false;
    if (this.current?.uid === uid) this.current.stop.abort();
    delete queue.items[uid];
    this.save();
    this.release(entry.key);
    return true;
  }

  /** Makes a file's waiting edit, or every one when no uid is given, due now; the caller runs `drain`. */
  retry(uid?: string): boolean {
    const items = this.load().items;
    const due = uid === undefined ? Object.values(items) : items[uid] ? [items[uid]] : [];
    if (due.length === 0) return false;
    for (const entry of due) entry.nextAt = 0;
    try {
      this.save();
    } catch {
      /* due now for this run all the same */
    }
    return true;
  }

  /** Stops the upload in flight and the run; nothing is dropped and no try is counted. */
  cancel(): void {
    this.stopped = true;
    this.current?.stop.abort();
  }

  /** Drops what is held in memory, as the account locks; the sealed queue stays for the next unlock. */
  reset(): void {
    this.cancel();
    this.queue = null;
  }

  /** When the next waiting edit may be tried, or null when nothing waits. */
  nextAttemptAt(): number | null {
    const items = Object.values(this.load().items);
    return items.length === 0 ? null : Math.min(...items.map((e) => e.nextAt));
  }

  /** Uploads every edit whose time has come, one at a time; a call during a run joins it and runs it once more. */
  drain(): Promise<DrainResult[]> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.stopped = false;
    this.running = (async () => {
      const results: DrainResult[] = [];
      try {
        do {
          this.again = false;
          results.push(...(await this.pass()));
        } while (this.again && !this.stopped);
      } finally {
        this.running = null;
        this.planWake();
      }
      return results;
    })();
    return this.running;
  }

  /** Only a failed try waiting for its time asks to be woken: one due now waits for Drive, which `drain` is called on. */
  private planWake(): void {
    if (!this.deps.wake || !this.isReady()) return;
    const at = this.now();
    const later = Object.values(this.load().items).filter((e) => e.nextAt > at);
    if (later.length > 0) this.deps.wake(Math.min(...later.map((e) => e.nextAt)) - at);
  }

  private async pass(): Promise<DrainResult[]> {
    const results: DrainResult[] = [];
    const tried = new Set<string>();
    for (;;) {
      if (this.stopped || !this.isReady()) break;
      const client = this.deps.client();
      if (!client) break;
      const at = this.now();
      const entry = Object.values(this.load().items)
        .filter((e) => !tried.has(e.key) && e.nextAt <= at)
        .sort((a, b) => a.queuedAt - b.queuedAt)[0];
      if (!entry) break;
      tried.add(entry.key);
      results.push(await this.uploadOne(client, entry));
    }
    return results;
  }

  private async uploadOne(client: PendingClient, entry: Entry): Promise<DrainResult> {
    const stop = new AbortController();
    this.current = { uid: entry.uid, key: entry.key, stop };
    try {
      if (!this.deps.blobs.has(entry.key)) throw new Error(CONTENT_MISSING);
      const done = await this.place(client, entry, stop.signal);
      if (done.kind === "uploaded" && this.deps.adopt) {
        const { additionalMetadata: _m, queuedAt: _q, attempts: _a, nextAt: _n, error: _e, copy: _c, ...content } = entry;
        await this.deps.adopt(content, done.revisionUid).catch(() => this.deps.log?.("[myfiles pending] kept copy not updated\n"));
      }
      this.landed(entry, done);
      this.deps.log?.(`[myfiles pending] ${done.kind}\n`);
      return done;
    } catch (e) {
      const cancelled = stop.signal.aborted;
      const error = cancelled ? CANCELLED : errorText(e);
      const now = this.load().items[entry.uid];
      if (now && now.key === entry.key && !cancelled) {
        now.attempts++;
        now.error = error;
        now.nextAt = this.now() + Math.min(RETRY_FIRST_MS * 2 ** (now.attempts - 1), RETRY_MAX_MS);
        try {
          this.save();
        } catch {
          /* the try is counted again next run */
        }
      }
      this.deps.log?.(`[myfiles pending] upload failed: ${cancelled ? CANCELLED : ((e as Error)?.name ?? "error")}\n`);
      return { uid: entry.uid, kind: "failed", error };
    } finally {
      this.current = null;
      if (this.retired.delete(entry.key)) this.deps.blobs.remove(entry.key);
    }
  }

  /** Where the edit goes on Drive, decided from the file and its folder as Drive has them now. */
  private async place(client: PendingClient, entry: Entry, signal: AbortSignal): Promise<Exclude<DrainResult, { kind: "failed" }>> {
    const landed = await this.landedCopy(client, entry, signal);
    if (landed) return landed;
    const rootUid = String((await client.getMyFilesRootFolder()).uid);
    const node = await this.inMyFiles(client, entry.uid, rootUid);
    if (node !== GONE) {
      const active = activeRevisionOf(node);
      if (active?.uid === entry.baseRevisionUid) {
        const uploader = await client.getFileRevisionUploader(entry.uid, this.metadata(entry), signal);
        const done = await this.send(uploader, entry, signal);
        return { uid: entry.uid, kind: "uploaded", revisionUid: String(done?.nodeRevisionUid ?? ""), size: entry.size, modifiedMs: entry.modifiedMs };
      }
      // An upload that landed before its entry could be dropped: the active revision is this very edit.
      if (typeof active?.uid === "string" && holdsEdit(active, entry)) {
        return { uid: entry.uid, kind: "uploaded", revisionUid: active.uid, size: entry.size, modifiedMs: entry.modifiedMs };
      }
      return this.copy(client, entry, typeof node.parentUid === "string" ? node.parentUid : entry.parentUid, editedOfflineName(entry.name), signal);
    }
    const parent = await this.inMyFiles(client, entry.parentUid, rootUid);
    const folderUid = parent !== GONE && parent.type !== "file" ? entry.parentUid : rootUid;
    return this.copy(client, entry, folderUid, entry.name, signal);
  }

  /** A node still in My files: neither it nor a folder above it trashed or gone; else GONE. */
  private async inMyFiles(client: PendingClient, uid: string, rootUid: string): Promise<any> {
    const node = await this.look(client, uid);
    for (let at = node, depth = 0; at !== GONE; depth++) {
      if (at.uid === rootUid) return node;
      if (depth >= DEEPEST || typeof at.parentUid !== "string") return GONE;
      at = await this.look(client, at.parentUid);
    }
    return GONE;
  }

  /** A node as Drive has it now; GONE once Drive says it is trashed or does not exist. A failed connection throws. */
  private async look(client: PendingClient, uid: string): Promise<any> {
    try {
      const node = await client.getNode(uid);
      return !node || node.trashTime ? GONE : node;
    } catch (e) {
      if (isMissing(e)) return GONE;
      throw e;
    }
  }

  /** The copy an earlier run sent under the name it wrote down, when it is on Drive already. */
  private async landedCopy(client: PendingClient, entry: Entry, signal: AbortSignal) {
    if (!entry.copy) return null;
    const { folderUid, name } = entry.copy;
    try {
      for await (const node of client.iterateFolderChildren(folderUid, { type: NodeType.File }, signal)) {
        if (node && !node.trashTime && nodeName(node) === name && isOurCopy(activeRevisionOf(node), entry)) {
          return { uid: entry.uid, kind: "conflictCopy" as const, newUid: String(node.uid), name };
        }
      }
    } catch (e) {
      if (!isMissing(e)) throw e;
    }
    return null;
  }

  private async copy(client: PendingClient, entry: Entry, folderUid: string, wanted: string, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      const name = await client.getAvailableName(folderUid, wanted, NodeType.File);
      this.noteCopy(entry, { folderUid, name });
      try {
        const uploader = await client.getFileUploader(folderUid, name, this.metadata(entry), signal);
        const done = await this.send(uploader, entry, signal);
        return { uid: entry.uid, kind: "conflictCopy" as const, newUid: String(done?.nodeUid ?? ""), name };
      } catch (e) {
        if (!isSameName(e) || attempt > 0) throw e;
      }
    }
  }

  private noteCopy(entry: Entry, copy: { folderUid: string; name: string }): void {
    const now = this.load().items[entry.uid];
    entry.copy = copy;
    if (now?.key !== entry.key) return;
    now.copy = copy;
    this.save();
  }

  private metadata(entry: Entry) {
    return {
      mediaType: entry.mediaType,
      expectedSize: entry.size,
      expectedSha1: entry.sha1,
      modificationTime: new Date(entry.modifiedMs),
      ...(entry.additionalMetadata ? { additionalMetadata: entry.additionalMetadata } : {}),
    };
  }

  private async send(uploader: any, entry: Entry, signal: AbortSignal): Promise<any> {
    const thumbnails = this.deps.thumbnails ? await this.deps.thumbnails(this.pending(entry.uid) ?? entry).catch(() => []) : [];
    const stream = Readable.toWeb(Readable.from(this.deps.blobs.read(entry.key, signal)));
    const controller = await uploader.uploadFromStream(stream, thumbnails);
    return controller.completion();
  }

  /** Drops an uploaded edit, unless a newer one came meanwhile: that one then follows the revision just made. */
  private landed(entry: Entry, done: Exclude<DrainResult, { kind: "failed" }>): void {
    const queue = this.load();
    const now = queue.items[entry.uid];
    if (done.kind === "uploaded") queue.landed[entry.uid] = { from: entry.baseRevisionUid, to: done.revisionUid };
    const drop = now?.key === entry.key;
    if (drop) delete queue.items[entry.uid];
    else if (now && done.kind === "uploaded" && now.baseRevisionUid === entry.baseRevisionUid) now.baseRevisionUid = done.revisionUid;
    try {
      this.save();
    } catch {
      // The entry stays on disk with its bytes; the next run finds the upload already done by its digest.
      return;
    }
    if (drop) this.retired.add(entry.key);
  }

  /** Removes a blob, or after the upload reading it ends. */
  private release(key: string): void {
    if (this.current?.key === key) this.retired.add(key);
    else this.deps.blobs.remove(key);
  }

  private view(e: Entry): PendingEditView {
    const state: PendingState = this.current?.uid === e.uid ? "uploading" : e.error ? "failed" : "queued";
    return {
      uid: e.uid,
      name: e.name,
      state,
      ...(e.error ? { error: e.error } : {}),
      queuedAt: e.queuedAt,
      attempts: e.attempts,
      nextAt: e.nextAt,
      size: e.size,
    };
  }
}
