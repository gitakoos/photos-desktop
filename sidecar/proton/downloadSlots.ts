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

/**
 * The SDK's download slots, given back when a downloader is not used.
 *
 * The SDK lets five downloads run at once. `getFileDownloader` takes a slot as it makes the
 * downloader, and the slot comes back only when a download of it ends (in that download's
 * `finally`, however it ends). A downloader made and then not used (the viewer stepped on
 * while it was set up, a file over a size cap, a pin taken back) kept its slot for good;
 * after five of those every download in the app waited for ever.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { diag, logStamp } from "./diag.ts";

export type OpenedDownloader = {
  downloader: any;
  /** Gives the slot back when no download of it has started. Does nothing once one has. */
  unused(): void;
  /** Stops a download of it under way, whose end gives the slot back; or gives it back unused. */
  stop(): void;
};

/** Downloaders holding a slot, by when each took it: what the slot log reports. */
const holding = new Map<number, number>();
let nextHolder = 0;

/** How many slots this app holds, and for how long the oldest has been held. */
export function slotsInUse(now = Date.now()): { count: number; oldestMs: number } {
  let oldest = now;
  for (const since of holding.values()) oldest = Math.min(oldest, since);
  return { count: holding.size, oldestMs: now - oldest };
}

/** How often the slot log looks. */
const SLOT_LOG_EVERY_MS = 5_000;
let slotLog: ReturnType<typeof setInterval> | null = null;
let lastLogged = 0;

/**
 * With Detailed logging on, every few seconds while any slot is held, one line in the app's
 * log saying how many and for how long the oldest:
 *   [HH:MM:SS] [sidecar] [slots] in_use=<n> oldest=<ms>
 * A slot lost, or a download that never ends, shows as a count that does not come down,
 * rather than as a hang nobody can see. Counts and ages only.
 */
function watchSlots(): void {
  if (slotLog || !diag.isDetailed()) return;
  slotLog = setInterval(() => slotLogTick(), SLOT_LOG_EVERY_MS);
  slotLog.unref?.();
}

/** One look of the slot log; stops it once nothing is held or Detailed logging is off. */
export function slotLogTick(write: (line: string) => void = (line) => process.stderr.write(line)): void {
  const { count, oldestMs } = slotsInUse();
  const on = diag.isDetailed();
  if (on && (count > 0 || lastLogged > 0)) write(`${logStamp()} [sidecar] [slots] in_use=${count} oldest=${oldestMs}\n`);
  lastLogged = on ? count : 0;
  if ((count === 0 || !on) && slotLog) {
    clearInterval(slotLog);
    slotLog = null;
  }
}

/** Counts a slot as held from now; the returned function lets it go, once. */
function holdSlot(): () => void {
  const id = nextHolder++;
  holding.set(id, Date.now());
  watchSlots();
  return () => holding.delete(id);
}

/** Lets the slot go in the log once the download whose end gives it back has ended. */
function letGoAfter(controller: any, letGo: () => void): void {
  void Promise.resolve()
    .then(() => controller?.completion())
    .catch(() => {})
    .finally(letGo);
}

/**
 * Marks each block download of a whole-file download as handled, without consuming it.
 *
 * The SDK parks every block's promise and joins them only after the block listing ends. A
 * download stopped while it waits for the listing's next page ends with that page's error,
 * and the blocks still under way then fail with AbortError owned by nobody: an
 * unhandledRejection. The SDK's own join still sees every block's failure.
 */
function ownBlockFailures(downloader: any): void {
  const downloadBlock = downloader?.downloadBlock;
  if (typeof downloadBlock !== "function") return;
  downloader.downloadBlock = (...args: unknown[]) => {
    const block = downloadBlock.apply(downloader, args);
    block?.catch?.(() => {});
    return block;
  };
}

/**
 * A downloader for `uid`, with the way to give its slot back unused. Waits for a free slot
 * as long as the SDK makes it wait, or until `signal` fires.
 */
export async function openDownloader(client: any, uid: string, signal?: AbortSignal): Promise<OpenedDownloader> {
  const stop = new AbortController();
  const downloader = await client.getFileDownloader(uid, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal);
  ownBlockFailures(downloader);
  const letGo = holdSlot();
  let started = false;
  const start = downloader.downloadToStream?.bind(downloader);
  if (start) {
    downloader.downloadToStream = (...args: unknown[]) => {
      started = true;
      const controller = start(...args);
      letGoAfter(controller, letGo);
      return controller;
    };
  } else {
    letGo();
  }
  const unused = () => {
    if (started) return;
    started = true;
    releaseUnusedDownloader(start, stop, letGo);
  };
  return {
    downloader,
    unused,
    stop() {
      if (started) stop.abort();
      else unused();
    },
  };
}

/**
 * Hands back the slot of a downloader that will not be used. The SDK gives a slot back
 * only when a download ends, so one is started with `stop` already fired: it ends at once,
 * and its end gives the slot back.
 */
function releaseUnusedDownloader(
  start: ((...args: unknown[]) => any) | undefined,
  stop: AbortController,
  letGo: () => void,
): void {
  stop.abort();
  try {
    letGoAfter(start?.(new WritableStream<Uint8Array>({ write() {} })), letGo);
  } catch {
    /* a downloader that will not even start has nothing to give back */
    letGo();
  }
}

/** A file read in ranges: only the blocks holding the bytes asked for are downloaded. */
export type OpenedSeekable = {
  /** The SDK's seekable stream: `seek(position)`, then `read(count)`. */
  stream: { seek(position: number): void | Promise<void>; read(count: number): Promise<{ value: Uint8Array; done: boolean }> };
  /** The size Drive records for the file; 0 when it records none. */
  size: number;
  /** Ends the reads and gives the slot back, once however often it is called. */
  close(): void;
};

/**
 * A ranged read of `uid`, holding a slot until `close`; null, slot given back, for a revision with no block sizes.
 * Its blocks are decrypted but checked against nothing: for a look at a file's first bytes, never for bytes that are kept or played.
 */
// The stream gives its slot back when aborted, so it is ended by aborting alone: `unused` would give it back twice.
export async function openSeekable(client: any, uid: string, signal?: AbortSignal): Promise<OpenedSeekable | null> {
  const stop = new AbortController();
  const ended = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const downloader = await client.getFileDownloader(uid, ended);
  const letGo = holdSlot();
  let stream: OpenedSeekable["stream"];
  try {
    stream = downloader.getSeekableStream();
  } catch {
    releaseUnusedDownloader(downloader.downloadToStream?.bind(downloader), stop, letGo);
    return null;
  }
  if (ended.aborted) letGo();
  else ended.addEventListener("abort", letGo, { once: true });
  return {
    stream,
    size: Number(downloader.getClaimedSizeInBytes?.() ?? 0),
    close: () => stop.abort(),
  };
}

/** The answer for a file whose signed block list did not check out, or whose block did not match it: it is never read. */
export const UNVERIFIED = "unverified";

/** A ranged read whose every block is checked against the file's signed block list before any of its bytes are given. */
export type VerifiedSeekable = OpenedSeekable & {
  /** True once a block did not match the signed list: the read gives nothing more. */
  refused(): boolean;
  /** Another stream of the same file, its blocks checked as this one's, to read blocks side by side. */
  another?: () => OpenedSeekable["stream"];
  /** The size of each block as the revision claims it, in order. */
  blockSizes?: number[];
};

/** A revision's block hashes, by block index, from a listing whose manifest signature checked out. */
type SignedBlocks = Map<number, string>;

const SIGNED_LISTS_KEPT = 32;
const signedLists = new Map<string, SignedBlocks>();

/** Forgets the block lists checked so far: at lock and sign-out. */
export function forgetSignedBlockLists(): void {
  signedLists.clear();
  listing.clear();
}

const isIntegrityError = (error: unknown) => {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "IntegrityError" || name === "SignatureVerificationError";
};

/** An error by the name the SDK gives a block that does not match its file's signed list. */
function blockMismatch(index: number): Error {
  const error = new Error(`block ${index} does not match the file's signed block list`);
  error.name = "IntegrityError";
  return error;
}

/**
 * True for a downloader with what a checked ranged read uses. These are not the SDK's public
 * interface: a release that moves them reads the file the whole way instead.
 */
function checkableInRanges(d: any): boolean {
  const sizes = d?.revision?.claimedBlockSizes;
  return (
    typeof d?.getSeekableStream === "function" &&
    typeof d.downloadBlockData === "function" &&
    typeof d.apiService?.iterateRevisionBlocks === "function" &&
    typeof d.apiService?.getRevisionBlockToken === "function" &&
    typeof d.cryptoService?.verifyManifest === "function" &&
    typeof d.revision?.uid === "string" &&
    !!d.nodeKey?.key &&
    Array.isArray(sizes) &&
    sizes.length > 0
  );
}

/** The revision's block list with its manifest signature checked, as the SDK checks it after a whole download. */
/** Pages of the block list read side by side: Drive gives 20 blocks a page, so a 5 GB file is some 65 pages. */
export const BLOCK_LIST_LANES = 8;
const BLOCKS_PAGE = 20;

/** The first block index of each lane over `count` blocks, the last entry one past the end; whole pages each. */
export function blockListLanes(count: number, lanes = BLOCK_LIST_LANES): number[] {
  const pages = Math.max(1, Math.ceil(count / BLOCKS_PAGE));
  const perLane = Math.ceil(pages / Math.min(lanes, pages)) * BLOCKS_PAGE;
  const starts: number[] = [];
  for (let from = 1; from <= count; from += perLane) starts.push(from);
  return [...(starts.length ? starts : [1]), count + 1];
}

async function signedBlockList(d: any, signal: AbortSignal): Promise<SignedBlocks> {
  const starts = blockListLanes(d.revision.claimedBlockSizes.length);
  let signature: string | undefined;
  const thumbnails: Uint8Array[] = [];
  const lane = async (from: number, to: number) => {
    const found: [number, string][] = [];
    for await (const block of d.apiService.iterateRevisionBlocks(d.revision.uid, signal, from)) {
      if (block.type === "manifestSignature") {
        if (from === 1) signature = block.armoredManifestSignature;
      } else if (block.type !== "block") {
        if (from === 1) thumbnails.push(Buffer.from(block.base64sha256Hash, "base64"));
      } else if (block.index >= to) {
        break;
      } else if (block.index >= from) {
        found.push([block.index, block.base64sha256Hash]);
      }
    }
    return found;
  };
  const lanes = await Promise.all(starts.slice(0, -1).map((from, i) => lane(from, i === starts.length - 2 ? Infinity : starts[i + 1])));
  // The listing stops quietly when aborted: a short list is no verdict on the file.
  if (signal.aborted) throw new Error("AbortError");
  const blocks: SignedBlocks = new Map(lanes.flat());
  const manifest = [...thumbnails, ...lanes.flat().map(([, hash]) => Buffer.from(hash, "base64"))];
  await d.cryptoService.verifyManifest(d.revision, d.nodeKey.key, manifest, signature);
  return blocks;
}

/** Block lists being read now, by revision: a second reader of the same file waits for that read instead of listing it again. */
const listing = new Map<string, Promise<SignedBlocks>>();

/** The revision's checked block list: kept, being read by another reader, or read here. */
export async function sharedSignedList(revisionUid: string, read: () => Promise<SignedBlocks>, signal: AbortSignal): Promise<SignedBlocks> {
  const kept = signedLists.get(revisionUid);
  if (kept) return kept;
  const running = listing.get(revisionUid);
  if (running) {
    try {
      return await untilAborted(running, signal);
    } catch (error) {
      // A list that did not check out is the verdict for this reader too; one that stopped is read again here.
      if (isIntegrityError(error) || signal.aborted) throw error;
    }
  }
  const mine = read();
  listing.set(revisionUid, mine);
  try {
    return await mine;
  } finally {
    if (listing.get(revisionUid) === mine) listing.delete(revisionUid);
  }
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("AbortError"));
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error("AbortError"));
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function keepSignedList(revisionUid: string, blocks: SignedBlocks): void {
  signedLists.delete(revisionUid);
  signedLists.set(revisionUid, blocks);
  if (signedLists.size > SIGNED_LISTS_KEPT) signedLists.delete(signedLists.keys().next().value!);
}

/**
 * Makes the downloader's ranged reads check each encrypted block against `signed` before it is
 * decrypted, rather than against the hash its own block lookup brings (or nothing, as the SDK's
 * ranged read does), and calls `onMismatch` on the first block that does not match.
 */
function checkBlocksAgainst(d: any, signed: SignedBlocks, onMismatch: () => void): void {
  const api = d.apiService;
  d.apiService = Object.create(api, {
    getRevisionBlockToken: {
      value: async (revisionUid: string, index: number, signal?: AbortSignal) => {
        const block = await api.getRevisionBlockToken(revisionUid, index, signal);
        const hash = signed.get(index);
        if (!hash) {
          onMismatch();
          throw blockMismatch(index);
        }
        return { ...block, base64sha256Hash: hash };
      },
    },
  });
  const download = d.downloadBlockData.bind(d);
  d.downloadBlockData = async (block: unknown, _ignoreIntegrity: boolean, keys: unknown, onProgress?: unknown) => {
    try {
      return await download(block, false, keys, onProgress);
    } catch (error) {
      if (isIntegrityError(error)) onMismatch();
      throw error;
    }
  };
}

/**
 * A ranged read of `uid` whose blocks are each checked against the file's signed block list
 * before their bytes are given: the list's manifest signature is checked first, once per
 * revision, before any block is read. Holds a slot until `close`. UNVERIFIED when the list does
 * not check out; null, slot given back, when the file cannot be read in ranges this way. Throws,
 * slot given back, when the list could not be had (a network error, or `signal` fired).
 */
export async function openVerifiedSeekable(client: any, uid: string, signal?: AbortSignal): Promise<VerifiedSeekable | typeof UNVERIFIED | null> {
  const stop = new AbortController();
  const ended = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const downloader: any = await diag.time("drive", "video_downloader", () => client.getFileDownloader(uid, ended), { in_use: slotsInUse().count });
  const letGo = holdSlot();
  const unused = () => releaseUnusedDownloader(downloader.downloadToStream?.bind(downloader), stop, letGo);
  if (!checkableInRanges(downloader)) {
    unused();
    return null;
  }
  const revisionUid: string = downloader.revision.uid;
  let signed: SignedBlocks;
  try {
    const listedAt = performance.now();
    signed = await sharedSignedList(revisionUid, () => signedBlockList(downloader, ended), ended);
    diag.record("drive", "video_signed_list", performance.now() - listedAt, true, { blocks: signed.size });
  } catch (error) {
    const verdict = isIntegrityError(error) && !ended.aborted;
    unused();
    if (verdict) return UNVERIFIED;
    throw error;
  }
  if (signed.size !== downloader.revision.claimedBlockSizes.length) {
    unused();
    return null;
  }
  keepSignedList(revisionUid, signed);
  let refused = false;
  checkBlocksAgainst(downloader, signed, () => {
    refused = true;
    stop.abort();
  });
  let stream: OpenedSeekable["stream"];
  try {
    stream = downloader.getSeekableStream();
  } catch {
    unused();
    return null;
  }
  if (ended.aborted) letGo();
  else ended.addEventListener("abort", letGo, { once: true });
  return {
    stream,
    size: Number(downloader.getClaimedSizeInBytes?.() ?? 0),
    close: () => stop.abort(),
    refused: () => refused,
    another: () => downloader.getSeekableStream(),
    blockSizes: [...downloader.revision.claimedBlockSizes],
  };
}
