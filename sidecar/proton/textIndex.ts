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

// The text read in each photo on this computer, for the search of a quoted phrase: kept folded,
// sealed like the rest of the store, in shards beside the search index, never sent to Drive.

import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { timeSlicer } from "./faceCluster.ts";
import { OCR_MODEL_ID } from "./ocr.ts";
import { foldText } from "./searchFold.ts";
import { TEXT_DIR, readSealedOrSetAside, storeDir, writeSealedAtomic } from "./store.ts";

const SHARDS = 64;
const MAGIC = 0x54504650; // "PFPT"
const FORMAT = 1;
const TOMBSTONE = 0x01;
const MODEL_FILE = "model.enc";
/** The most text kept for one photo, in characters: a page of print, not a book. */
export const MAX_PHOTO_TEXT = 16_384;

function shardOf(uid: string): number {
  return createHash("sha256").update(uid).digest()[0] % SHARDS;
}

/** A photo's folded text, the empty string for a photo with none, or null for one that could not be read. */
type Shard = Map<string, string | null>;

/** The blocks read in a photo as the text kept for it: each folded, its spaces made single, one per line. */
export function photoText(blocks: string[]): string {
  return blocks
    .map((b) => foldText(b).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_PHOTO_TEXT);
}

/** A typed phrase as it is looked for: folded, its spaces made single. */
export function searchPhrase(phrase: string): string {
  return foldText(phrase).replace(/\s+/g, " ").trim();
}

/** Whether a photo's kept text holds `phrase`; a phrase of several words may run from one line on to the next. */
export function textHolds(text: string, phrase: string): boolean {
  if (!phrase) return false;
  if (text.includes(phrase)) return true;
  return phrase.includes(" ") && text.includes("\n") && text.replace(/\n/g, " ").includes(phrase);
}

export function encodeTextShard(shard: Shard): Buffer {
  const parts: Buffer[] = [];
  const head = Buffer.alloc(12);
  head.writeUInt32LE(MAGIC, 0);
  head.writeUInt32LE(FORMAT, 4);
  head.writeUInt32LE(shard.size, 8);
  parts.push(head);
  for (const [uid, text] of shard) {
    const name = Buffer.from(uid, "utf8");
    const body = text === null ? Buffer.alloc(0) : Buffer.from(text, "utf8");
    const fields = Buffer.alloc(7);
    fields.writeUInt16LE(name.length, 0);
    fields.writeUInt8(text === null ? TOMBSTONE : 0, 2);
    fields.writeUInt32LE(body.length, 3);
    parts.push(fields.subarray(0, 2), name, fields.subarray(2), body);
  }
  return Buffer.concat(parts);
}

export function decodeTextShard(buf: Buffer): Shard {
  for (const steps = decodeSteps(buf); ; ) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

function* decodeSteps(buf: Buffer): Generator<void, Shard> {
  if (buf.length < 12 || buf.readUInt32LE(0) !== MAGIC || buf.readUInt32LE(4) !== FORMAT) {
    throw new Error("not a text shard");
  }
  const shard: Shard = new Map();
  const count = buf.readUInt32LE(8);
  let o = 12;
  for (let i = 0; i < count; i++) {
    const len = buf.readUInt16LE(o);
    o += 2;
    const uid = buf.toString("utf8", o, o + len);
    o += len;
    const flags = buf.readUInt8(o++);
    const size = buf.readUInt32LE(o);
    o += 4;
    if (o + size > buf.length) throw new Error("a cut text shard");
    shard.set(uid, flags & TOMBSTONE ? null : buf.toString("utf8", o, o + size));
    o += size;
    yield;
  }
  return shard;
}

/**
 * The text of every photo read here, held in memory and written back shard by shard. Text read by
 * other models is dropped on load, so the scan reads those photos again.
 */
export class TextStore {
  private shards: Shard[] = [];
  private dirty = new Set<number>();
  private loaded = false;
  /** Counts each load, emptying and letting go, so a sliced load can tell the store changed meanwhile. */
  private holding = 0;

  private dir(): string {
    return join(storeDir(), TEXT_DIR);
  }

  private shardPath(n: number): string {
    return join(this.dir(), `t${String(n).padStart(2, "0")}.enc`);
  }

  load(): void {
    if (this.loaded) return;
    for (const steps = this.loadSteps(); ; ) {
      const step = steps.next();
      if (step.done) return this.take(step.value);
    }
  }

  /** `load`, giving the rest of the process its turn between photos; one loaded, emptied or let go meanwhile wins. */
  async loadSliced(slice: () => Promise<void> | undefined = timeSlicer()): Promise<void> {
    if (this.loaded) return;
    const holding = this.holding;
    const steps = this.loadSteps();
    for (;;) {
      const step = steps.next();
      if (step.done) return void (this.loaded || this.holding !== holding || this.take(step.value));
      const turn = slice();
      if (!turn) continue;
      await turn;
      if (this.loaded || this.holding !== holding) return;
    }
  }

  private *loadSteps(): Generator<void, Shard[]> {
    const shards: Shard[] = Array.from({ length: SHARDS }, () => new Map());
    mkdirSync(this.dir(), { recursive: true });
    const model = readSealedOrSetAside(join(this.dir(), MODEL_FILE))?.toString("utf8");
    if (model === OCR_MODEL_ID) {
      for (let n = 0; n < SHARDS; n++) {
        const blob = readSealedOrSetAside(this.shardPath(n));
        if (!blob) continue;
        yield;
        try {
          shards[n] = yield* decodeSteps(blob);
        } catch {
          shards[n] = new Map();
        }
      }
    } else {
      for (let n = 0; n < SHARDS; n++) rmSync(this.shardPath(n), { force: true });
      writeSealedAtomic(join(this.dir(), MODEL_FILE), Buffer.from(OCR_MODEL_ID, "utf8"));
    }
    return shards;
  }

  private take(shards: Shard[]): void {
    this.shards = shards;
    this.loaded = true;
    this.holding++;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  has(uid: string): boolean {
    return this.loaded && this.shards[shardOf(uid)].has(uid);
  }

  /** A photo's folded text; "" for one with none, null for one that could not be read, undefined for one not read. */
  get(uid: string): string | null | undefined {
    return this.loaded ? this.shards[shardOf(uid)].get(uid) : undefined;
  }

  put(uid: string, text: string | null): void {
    if (!this.loaded) return;
    const n = shardOf(uid);
    this.shards[n].set(uid, text === null ? null : text.slice(0, MAX_PHOTO_TEXT));
    this.dirty.add(n);
  }

  /** Drops a photo's record, so the next pass reads it again. */
  forget(uid: string): void {
    if (!this.loaded) return;
    const n = shardOf(uid);
    if (this.shards[n].delete(uid)) this.dirty.add(n);
  }

  /** Moves a photo's text to the uid of the copy that replaced it. False when there was none to move. */
  move(oldUid: string, newUid: string): boolean {
    if (!this.loaded || oldUid === newUid || this.has(newUid)) return false;
    const from = shardOf(oldUid);
    if (!this.shards[from].has(oldUid)) return false;
    const text = this.shards[from].get(oldUid) ?? null;
    this.shards[from].delete(oldUid);
    this.dirty.add(from);
    this.put(newUid, text);
    return true;
  }

  keepOnly(uids: Set<string>): void {
    for (let n = 0; n < this.shards.length; n++) {
      for (const uid of [...this.shards[n].keys()]) {
        if (uids.has(uid)) continue;
        this.shards[n].delete(uid);
        this.dirty.add(n);
      }
    }
  }

  /** For each phrase, the Drive link ids of the photos whose text holds it. */
  matching(phrases: string[]): { phrase: string; keys: string[] }[] {
    const wanted = phrases.map((phrase) => ({ phrase, folded: searchPhrase(phrase), keys: [] as string[] }));
    if (this.loaded) {
      for (const shard of this.shards) {
        for (const [uid, text] of shard) {
          if (!text) continue;
          for (const w of wanted) if (textHolds(text, w.folded)) w.keys.push(uid.slice(uid.indexOf("~") + 1));
        }
      }
    }
    return wanted.map(({ phrase, keys }) => ({ phrase, keys }));
  }

  flush(): void {
    if (!this.loaded) return;
    mkdirSync(this.dir(), { recursive: true });
    for (const n of [...this.dirty]) {
      writeSealedAtomic(this.shardPath(n), encodeTextShard(this.shards[n]));
      this.dirty.delete(n);
    }
  }

  clear(): void {
    this.shards = Array.from({ length: SHARDS }, () => new Map());
    this.dirty.clear();
    for (let n = 0; n < SHARDS; n++) rmSync(this.shardPath(n), { force: true });
    this.loaded = true;
    this.holding++;
  }

  unload(): void {
    this.shards = [];
    this.dirty.clear();
    this.loaded = false;
    this.holding++;
  }
}
