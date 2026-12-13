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

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import "@protontech/crypto/polyfill";
import { FileDownloader } from "@protontech/drive-sdk/dist/internal/download/fileDownloader.js";
import { blockListLanes, forgetSignedBlockLists, openDownloader, openSeekable, openVerifiedSeekable, sharedSignedList, slotLogTick, slotsInUse, UNVERIFIED } from "./downloadSlots.ts";
import { diag } from "./diag.ts";
import { getOriginal, getVideo, releaseOriginal } from "./download.ts";
import { downloadWhole } from "./viewerMeta.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A photos client with the SDK's download slots as the SDK has them: five, taken when a
 * downloader is made (waiting, until its signal fires, while all are taken), and given back
 * only in the `finally` of a download of it, which fails at once if its signal has fired.
 */
function slotClient(opts: { claimed?: number; bytes?: number; setupMs?: number; mediaType?: string } = {}) {
  const { claimed = 64, bytes = 64, setupMs = 0, mediaType = "image/jpeg" } = opts;
  const slots = { inUse: 0, written: 0 };
  return {
    slots,
    getNode: async (uid: string) => ({ uid, name: { ok: true, value: `${uid}.jpg` }, mediaType }),
    async getFileDownloader(_uid: string, signal?: AbortSignal) {
      while (slots.inUse >= 5) {
        if (signal?.aborted) throw new Error("AbortError");
        await sleep(2);
      }
      slots.inUse++;
      await sleep(setupMs);
      return {
        getClaimedSizeInBytes: () => claimed,
        downloadToStream(stream: WritableStream<Uint8Array>) {
          const completion = (async () => {
            try {
              if (signal?.aborted) throw new Error("AbortError");
              const writer = stream.getWriter();
              await writer.write(new Uint8Array(bytes).fill(7));
              slots.written++;
              await writer.close();
            } finally {
              slots.inUse--;
            }
          })();
          return { completion: () => completion };
        },
      };
    },
  };
}

describe("a downloader that is not used", () => {
  it("gives its slot back without downloading anything", async () => {
    const client = slotClient();
    const { unused } = await openDownloader(client, "u");
    expect(client.slots.inUse).toBe(1);
    unused();
    unused(); // a second call gives nothing back twice
    await vi.waitFor(() => expect(client.slots.inUse).toBe(0));
    expect(client.slots.written).toBe(0);
  });

  it("leaves a download already under way alone", async () => {
    const client = slotClient();
    const { downloader, unused } = await openDownloader(client, "u");
    const run = downloader.downloadToStream(new WritableStream()).completion();
    unused();
    await run;
    expect(client.slots.written).toBe(1);
    expect(client.slots.inUse).toBe(0);
  });

  it("keeps the caller's signal: a fired one stops the download", async () => {
    const client = slotClient();
    const caller = new AbortController();
    const { downloader } = await openDownloader(client, "u", caller.signal);
    caller.abort();
    await expect(downloader.downloadToStream(new WritableStream()).completion()).rejects.toThrow();
    expect(client.slots.inUse).toBe(0);
  });

  it("stop gives back the slot of one never downloaded", async () => {
    const client = slotClient();
    (await openDownloader(client, "u")).stop();
    await vi.waitFor(() => expect(client.slots.inUse).toBe(0));
    expect(client.slots.written).toBe(0);
  });

  it("is counted in the slot log while it holds its slot, and not after", async () => {
    const client = slotClient();
    const before = slotsInUse().count;
    const used = await openDownloader(client, "a");
    const left = await openDownloader(client, "b");
    const stopped = await openDownloader(client, "c");
    expect(slotsInUse().count).toBe(before + 3);
    expect(slotsInUse().oldestMs).toBeGreaterThanOrEqual(0);
    await used.downloader.downloadToStream(new WritableStream()).completion();
    left.unused();
    stopped.stop();
    await vi.waitFor(() => expect(slotsInUse().count).toBe(before));
    expect(client.slots.inUse).toBe(0);
  });

  it("five left unused do not stop the sixth download", async () => {
    const client = slotClient();
    for (let i = 0; i < 5; i++) (await openDownloader(client, `u${i}`)).unused();
    const { downloader } = await openDownloader(client, "next");
    await downloader.downloadToStream(new WritableStream()).completion();
    expect(client.slots.inUse).toBe(0);
  });
});

describe("the paths that made a downloader and then did not download", () => {
  beforeEach(() => releaseOriginal());

  it("the viewer stepping on while a photo's original was being set up", async () => {
    const client = slotClient({ setupMs: 20 });
    // Twenty photos stepped through faster than each downloader is made.
    for (let i = 0; i < 20; i++) {
      await getOriginal(client, `p${i}`);
      await sleep(1);
      releaseOriginal(`p${i}`);
    }
    await vi.waitFor(() => expect(client.slots.inUse).toBe(0), { timeout: 3000 });
  });

  it("a video over the size cap", async () => {
    const client = slotClient({ claimed: 500 * 1024 * 1024, mediaType: "video/mp4" });
    for (let i = 0; i < 8; i++) await expect(getVideo(client, `v${i}`)).rejects.toThrow("VIDEO_TOO_LARGE");
    await vi.waitFor(() => expect(client.slots.inUse).toBe(0));
  });

  it("a whole-file read over its cap", async () => {
    const client = slotClient({ claimed: 2048 });
    for (let i = 0; i < 8; i++) expect(await downloadWhole(client, `w${i}`, 1024)).toBeNull();
    await vi.waitFor(() => expect(client.slots.inUse).toBe(0));
  });
});

/** A client reading in ranges as the SDK does: a stream frees its slot once, an old revision makes none. */
function seekableClient(opts: { blockSizes?: boolean } = {}) {
  const slots = { inUse: 0, released: 0 };
  return {
    slots,
    async getFileDownloader(_uid: string, signal: AbortSignal) {
      slots.inUse++;
      const release = () => {
        slots.inUse--;
        slots.released++;
      };
      return {
        getClaimedSizeInBytes: () => 64,
        getSeekableStream() {
          if (opts.blockSizes === false) throw new Error("Revision does not have defined claimed block sizes");
          let finished = false;
          signal.addEventListener("abort", () => {
            if (!finished) {
              finished = true;
              release();
            }
          }, { once: true });
          return { seek: async () => {}, read: async (n: number) => ({ value: new Uint8Array(n), done: false }) };
        },
        downloadToStream() {
          const completion = (async () => {
            try {
              if (signal.aborted) throw new Error("AbortError");
            } finally {
              release();
            }
          })();
          return { completion: () => completion };
        },
      };
    },
  };
}

describe("a file read in ranges", () => {
  it("gives its slot back once when closed, however often", async () => {
    const client = seekableClient();
    const opened = (await openSeekable(client, "u"))!;
    expect(opened.size).toBe(64);
    expect(client.slots.inUse).toBe(1);
    opened.close();
    opened.close();
    await sleep(5);
    expect(client.slots.inUse).toBe(0);
    expect(client.slots.released).toBe(1);
  });

  it("gives the slot back once when the caller's signal fires first", async () => {
    const client = seekableClient();
    const caller = new AbortController();
    const opened = (await openSeekable(client, "u", caller.signal))!;
    caller.abort();
    opened.close();
    await sleep(5);
    expect(client.slots.released).toBe(1);
  });

  it("is counted in the slot log until it is closed or its caller's signal fires", async () => {
    const before = slotsInUse().count;
    const closed = (await openSeekable(seekableClient(), "u"))!;
    const caller = new AbortController();
    const called = (await openSeekable(seekableClient(), "v", caller.signal))!;
    expect(slotsInUse().count).toBe(before + 2);
    closed.close();
    closed.close();
    expect(slotsInUse().count).toBe(before + 1);
    caller.abort();
    expect(slotsInUse().count).toBe(before);
    called.close();
    expect(slotsInUse().count).toBe(before);
  });

  it("lets go of its place in the slot log when it answers null", async () => {
    const before = slotsInUse().count;
    expect(await openSeekable(seekableClient({ blockSizes: false }), "u")).toBeNull();
    await vi.waitFor(() => expect(slotsInUse().count).toBe(before));
  });

  it("answers null for a revision too old to read in ranges, its slot given back once", async () => {
    const client = seekableClient({ blockSizes: false });
    expect(await openSeekable(client, "u")).toBeNull();
    await vi.waitFor(() => expect(client.slots.inUse).toBe(0));
    await sleep(5);
    expect(client.slots.released).toBe(1);
  });
});

describe("the slot log", () => {
  it("writes nothing with Detailed logging off, however many slots are held", async () => {
    diag.setDetailed(false);
    const held = await openDownloader(slotClient(), "a");
    const lines: string[] = [];
    slotLogTick((line) => lines.push(line));
    held.unused();
    expect(lines).toEqual([]);
  });

  it("writes the count and the oldest age with Detailed logging on", async () => {
    diag.setDetailed(true);
    try {
      const held = await openDownloader(slotClient(), "a");
      const lines: string[] = [];
      slotLogTick((line) => lines.push(line));
      held.unused();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] \[sidecar\] \[slots\] in_use=\d+ oldest=\d+\n$/);
    } finally {
      diag.setDetailed(false);
    }
  });
});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64");

function named(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

const BLOCK = 1000;

type DriveFile = {
  /** The blocks as uploaded: the signed list is made of their hashes. */
  blocks: Buffer[];
  /** What Drive serves for a block, by its 1-based index, in place of the uploaded one. */
  served?: Map<number, Buffer>;
  /** The hash a block's own lookup brings, by index, in place of the signed one. */
  lookupHash?: Map<number, string>;
  signatureValid?: boolean;
  listingFails?: boolean;
  claimedBlocks?: number;
};

/**
 * A photos client whose downloaders are the SDK's own, over a Drive stand-in whose "encryption"
 * leaves a block as it is and whose manifest signature is valid unless told otherwise.
 */
function sdkClient(file: DriveFile, revisionUid = `rev-${Math.random()}`) {
  const counts = { inUse: 0, listings: 0, blockFetches: 0 };
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const telemetry = { getLoggerForRevision: () => logger, downloadFailed() {}, downloadFinished() {} };
  const hashes = file.blocks.map(sha256);
  const api = {
    async *iterateRevisionBlocks(_uid: string, signal?: AbortSignal, from = 1) {
      counts.listings++;
      if (file.listingFails) throw new Error("network down");
      if (from === 1) yield { type: "manifestSignature", armoredManifestSignature: "signature" };
      for (let i = from - 1; i < hashes.length; i++) {
        if (signal?.aborted) return;
        yield { type: "block", index: i + 1, base64sha256Hash: hashes[i], bareUrl: `block-${i + 1}`, token: "t" };
      }
    },
    async getRevisionBlockToken(_uid: string, index: number) {
      return { index, base64sha256Hash: file.lookupHash?.get(index) ?? hashes[index - 1], bareUrl: `block-${index}`, token: "t" };
    },
    async downloadBlock(bareUrl: string) {
      counts.blockFetches++;
      const index = Number(bareUrl.slice("block-".length));
      return new Uint8Array(file.served?.get(index) ?? file.blocks[index - 1]);
    },
  };
  const crypto = {
    async getRevisionKeys() {
      return {};
    },
    async decryptBlock(block: Uint8Array) {
      return block;
    },
    async verifyBlockIntegrity(block: Uint8Array, hash: string) {
      if (sha256(block) !== hash) throw named("IntegrityError", "Part of the file appears to be corrupted");
    },
    async verifyManifest(_revision: unknown, _key: unknown, listed: Uint8Array[], signature?: string) {
      if (!signature) throw named("IntegrityError", "Cannot verify who uploaded this file");
      const whole = sha256(Buffer.concat(listed)) === sha256(Buffer.concat(hashes.map((h) => Buffer.from(h, "base64"))));
      if (!whole || file.signatureValid === false) throw named("SignatureVerificationError", "Cannot verify who uploaded this file");
    },
  };
  const revision = {
    uid: revisionUid,
    claimedSize: file.blocks.reduce((n, b) => n + b.length, 0),
    claimedBlockSizes: file.blocks.slice(0, file.claimedBlocks ?? file.blocks.length).map((b) => b.length),
  };
  return {
    counts,
    async getFileDownloader(_uid: string, signal: AbortSignal) {
      counts.inUse++;
      return new FileDownloader(telemetry as any, api as any, crypto as any, { key: "node key" } as any, revision as any, signal, () => {
        counts.inUse--;
      });
    },
  };
}

async function readAll(opened: { stream: { seek(p: number): unknown; read(n: number): Promise<{ value: Uint8Array; done: boolean }> }; size: number }) {
  await opened.stream.seek(0);
  const parts: Uint8Array[] = [];
  let got = 0;
  while (got < opened.size) {
    const { value, done } = await opened.stream.read(opened.size - got);
    if (value?.byteLength) {
      parts.push(value);
      got += value.byteLength;
    }
    if (done || !value?.byteLength) break;
  }
  return Buffer.concat(parts);
}

const blocks = () => [Buffer.alloc(BLOCK, 1), Buffer.alloc(BLOCK, 2), Buffer.alloc(BLOCK, 3)];

describe("a file read in ranges, checked against its signed block list", () => {
  beforeEach(() => forgetSignedBlockLists());

  it("lists a long file's blocks in lanes side by side and checks them as one signed list", async () => {
    const many = Array.from({ length: 170 }, (_, i) => Buffer.alloc(16, i));
    const client = sdkClient({ blocks: many });
    const opened = await openVerifiedSeekable(client, "u");
    if (!opened || opened === UNVERIFIED) throw new Error("not opened");

    const bytes = await readAll(opened);
    opened.close();

    expect(bytes.equals(Buffer.concat(many))).toBe(true);
    expect(client.counts.listings).toBe(5);
  });

  it("gives the bytes of a file whose blocks match its signed list", async () => {
    const client = sdkClient({ blocks: blocks() });
    const opened = await openVerifiedSeekable(client, "u");
    if (!opened || opened === UNVERIFIED) throw new Error("not opened");

    const bytes = await readAll(opened);
    opened.close();

    expect(bytes.equals(Buffer.concat(blocks()))).toBe(true);
    expect(opened.refused()).toBe(false);
    await vi.waitFor(() => expect(client.counts.inUse).toBe(0));
  });

  it("refuses a block whose bytes do not match the signed list, and gives none of them", async () => {
    const client = sdkClient({ blocks: blocks(), served: new Map([[2, Buffer.alloc(BLOCK, 9)]]) });
    const opened = await openVerifiedSeekable(client, "u");
    if (!opened || opened === UNVERIFIED) throw new Error("not opened");

    await opened.stream.seek(BLOCK);
    const read = opened.stream.read(BLOCK);

    await expect(read).rejects.toThrow();
    expect(opened.refused()).toBe(true);
    await vi.waitFor(() => expect(client.counts.inUse).toBe(0));
  });

  it("refuses a block that matches the hash its own lookup brings but not the signed list", async () => {
    const swapped = Buffer.alloc(BLOCK, 9);
    const client = sdkClient({ blocks: blocks(), served: new Map([[3, swapped]]), lookupHash: new Map([[3, sha256(swapped)]]) });
    const opened = await openVerifiedSeekable(client, "u");
    if (!opened || opened === UNVERIFIED) throw new Error("not opened");

    await opened.stream.seek(2 * BLOCK);

    await expect(opened.stream.read(BLOCK)).rejects.toThrow();
    expect(opened.refused()).toBe(true);
  });

  it("answers UNVERIFIED, before any block is read, when the list's signature does not check out", async () => {
    const client = sdkClient({ blocks: blocks(), signatureValid: false });

    const opened = await openVerifiedSeekable(client, "u");

    expect(opened).toBe(UNVERIFIED);
    expect(client.counts.blockFetches).toBe(0);
    await vi.waitFor(() => expect(client.counts.inUse).toBe(0));
  });

  it("throws, slot given back, when the list cannot be had, rather than calling the file unverified", async () => {
    const client = sdkClient({ blocks: blocks(), listingFails: true });

    await expect(openVerifiedSeekable(client, "u")).rejects.toThrow("network down");
    await vi.waitFor(() => expect(client.counts.inUse).toBe(0));
  });

  it("answers null, slot given back, when the signed list and the claimed block sizes disagree", async () => {
    const client = sdkClient({ blocks: blocks(), claimedBlocks: 2 });

    expect(await openVerifiedSeekable(client, "u")).toBeNull();
    await vi.waitFor(() => expect(client.counts.inUse).toBe(0));
  });

  it("answers null, slot given back, for a downloader without what a checked ranged read uses", async () => {
    const client = seekableClient();

    expect(await openVerifiedSeekable(client, "u")).toBeNull();
    await vi.waitFor(() => expect(client.slots.inUse).toBe(0));
  });

  it("checks a revision's list once for every read of it", async () => {
    const client = sdkClient({ blocks: blocks() }, "rev-kept");

    for (let i = 0; i < 3; i++) {
      const opened = await openVerifiedSeekable(client, "u");
      if (!opened || opened === UNVERIFIED) throw new Error("not opened");
      opened.close();
    }

    expect(client.counts.listings).toBe(1);
  });
});

/**
 * A photos client whose downloaders are the SDK's own, over a Drive stand-in where the first
 * block is under way and the listing's next page is still coming when the download is stopped:
 * both then fail with the SDK's AbortError.
 */
function stoppedMidDownloadClient() {
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const telemetry = { getLoggerForRevision: () => logger, downloadFailed() {}, downloadFinished() {} };
  const untilAborted = (signal?: AbortSignal) =>
    new Promise<never>((_, reject) => {
      const fail = () => reject(named("AbortError", "Operation aborted"));
      if (signal?.aborted) fail();
      else signal?.addEventListener("abort", fail, { once: true });
    });
  const api = {
    async *iterateRevisionBlocks(_uid: string, signal?: AbortSignal) {
      yield { type: "manifestSignature", armoredManifestSignature: "signature" };
      yield { type: "block", index: 1, base64sha256Hash: "", bareUrl: "block-1", token: "t" };
      await untilAborted(signal);
    },
    downloadBlock: (_url: string, _token: string, _progress: unknown, signal?: AbortSignal) => untilAborted(signal),
  };
  const crypto = { getRevisionKeys: async () => ({}) };
  const revision = { uid: "rev-stopped", claimedSize: 64, claimedBlockSizes: [64] };
  return {
    async getFileDownloader(_uid: string, signal: AbortSignal) {
      return new FileDownloader(telemetry as any, api as any, crypto as any, { key: "node key" } as any, revision as any, signal);
    },
  };
}

describe("a download stopped while its blocks are under way", () => {
  it("fails its completion with the abort and leaves no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", record);
    try {
      const stop = new AbortController();
      const { downloader } = await openDownloader(stoppedMidDownloadClient(), "u", stop.signal);
      const completion = downloader.downloadToStream(new WritableStream<Uint8Array>()).completion();
      await sleep(5);

      stop.abort();

      await expect(completion).rejects.toThrow("Operation aborted");
      await sleep(20);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", record);
    }
  });
});

describe("the lanes a block list is read in", () => {
  it("is one lane for a file of a page or less", () => {
    expect(blockListLanes(1)).toEqual([1, 2]);
    expect(blockListLanes(20)).toEqual([1, 21]);
  });

  it("splits a long list into whole pages, one lane each up to eight", () => {
    expect(blockListLanes(60)).toEqual([1, 21, 41, 61]);
    expect(blockListLanes(170)).toEqual([1, 41, 81, 121, 161, 171]);
  });

  it("gives each of the eight lanes several pages for a 5 GB file", () => {
    expect(blockListLanes(1307)).toEqual([1, 181, 361, 541, 721, 901, 1081, 1261, 1308]);
  });
});

describe("a block list two readers of one file ask for at once", () => {
  beforeEach(() => forgetSignedBlockLists());

  const list = () => new Map([[1, "a"], [2, "b"]]);

  it("is read once and given to both", async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      await sleep(20);
      return list();
    };
    const live = new AbortController().signal;

    const [first, second] = await Promise.all([sharedSignedList("rev-1", read, live), sharedSignedList("rev-1", read, live)]);

    expect(reads).toBe(1);
    expect(second).toBe(first);
  });

  it("is read again by the second reader when the first one stopped", async () => {
    let reads = 0;
    const stopped = async () => {
      reads++;
      await sleep(10);
      throw new Error("AbortError");
    };
    const fine = async () => {
      reads++;
      return list();
    };
    const live = new AbortController().signal;

    const first = sharedSignedList("rev-2", stopped, live).catch((e) => e);
    const second = await sharedSignedList("rev-2", fine, live);

    expect((await first).message).toBe("AbortError");
    expect([...second.keys()]).toEqual([1, 2]);
    expect(reads).toBe(2);
  });

  it("gives a list that did not check out to the second reader as well", async () => {
    const bad = async () => {
      await sleep(10);
      const e = new Error("manifest");
      e.name = "SignatureVerificationError";
      throw e;
    };
    const live = new AbortController().signal;

    const first = sharedSignedList("rev-3", bad, live).catch((e) => e.name);
    const second = await sharedSignedList("rev-3", async () => list(), live).catch((e) => e.name);

    expect(await first).toBe("SignatureVerificationError");
    expect(second).toBe("SignatureVerificationError");
  });

  it("lets a second reader go as soon as its own signal fires", async () => {
    const slow = () => new Promise<Map<number, string>>((resolve) => setTimeout(() => resolve(list()), 200));
    const live = new AbortController().signal;
    const leaving = new AbortController();

    void sharedSignedList("rev-4", slow, live);
    const second = sharedSignedList("rev-4", slow, leaving.signal).catch((e) => e.message);
    leaving.abort();

    expect(await second).toBe("AbortError");
  });
});
