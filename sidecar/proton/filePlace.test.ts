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

import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

import { embedGps } from "./embedGps.ts";
import {
  FilePlaces,
  HELD_RETRY_MS,
  Held,
  IMAGE_HEAD_BYTES,
  NotReadable,
  PartlyRead,
  WHOLE_READ_MAX,
  jpegHeaderIn,
  bufferSource,
  geoInImage,
  geoInVideo,
  rangeSource,
  readFileGeo,
  readableStart,
  type Geo,
} from "./filePlace.ts";
import { SourceError } from "./videoTags.ts";

const flush = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SOI = Buffer.from([0xff, 0xd8]);
const SCAN = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 0x11, 0x22, 0x33, 0x44, 0xff, 0xd9]);
const BUDAPEST = { lat: 47.497913, lon: 19.040236 };

/** A JPEG whose EXIF records `place`, followed by `padding` bytes of picture. */
function jpegAt(place: { lat: number; lon: number }, padding = 0): Buffer {
  return Buffer.concat([embedGps(Buffer.concat([SOI, SCAN]), place)!, Buffer.alloc(padding)]);
}

function box(type: string, ...body: Buffer[]): Buffer {
  const content = Buffer.concat(body);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + content.length, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, content]);
}

/** An Android phone's place: `©xyz` in `moov > udta`. */
function androidPlace(text: string): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(Buffer.byteLength(text, "utf8"), 0);
  return box("udta", box("©xyz", head, Buffer.from(text, "utf8")));
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
}

/** An iPhone's place: QuickTime keys in `moov > meta`. */
function iphonePlace(iso6709: string): Buffer {
  const hdlr = box("hdlr", u32(0), u32(0), Buffer.from("mdta", "latin1"), Buffer.alloc(13));
  const keys = box("keys", u32(0), u32(1), box("mdta", Buffer.from("com.apple.quicktime.location.ISO6709", "utf8")));
  const item = box(String.fromCharCode(0, 0, 0, 1), box("data", u32(1), u32(0), Buffer.from(iso6709, "utf8")));
  return box("meta", hdlr, keys, box("ilst", item));
}

/** An iPhone video: `wide` before the frames, then a movie box with six tracks and its tags last. */
function iphoneVideo(mdatBytes: number): Buffer {
  const traks = [1, 2, 3, 4, 5, 6].map(() => box("trak", Buffer.alloc(300_000)));
  const moov = box("moov", box("mvhd", Buffer.alloc(100)), ...traks, iphonePlace("-33.8568+151.2153+010.000/"));
  return Buffer.concat([box("ftyp", Buffer.from("qt  ", "latin1"), u32(0)), box("wide"), box("mdat", Buffer.alloc(mdatBytes)), moov]);
}

/** A PNG whose EXIF records a place, with `padding` bytes of a private chunk ahead of it. */
async function pngWithPlaceAfter(padding: number): Promise<Buffer> {
  const exif = { IFD3: { GPSLatitudeRef: "N", GPSLatitude: "47/1 29/1 52/1", GPSLongitudeRef: "E", GPSLongitude: "19/1 2/1 24/1" } };
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#808080" } }).withExif(exif).png().toBuffer();
  const filler = Buffer.alloc(12 + padding);
  filler.writeUInt32BE(padding, 0);
  filler.write("prVt", 4, "latin1");
  const afterHeader = 8 + 12 + png.readUInt32BE(8);
  return Buffer.concat([png.subarray(0, afterHeader), filler, png.subarray(afterHeader)]);
}

/** A video with its movie box after `mdatBytes` of frames, as a camera that writes it last lays it out. */
function videoMoovLast(mdatBytes: number, place = "+47.4979+019.0402/"): Buffer {
  const ftyp = box("ftyp", Buffer.from("mp42", "latin1"), Buffer.alloc(4));
  const moov = box("moov", box("mvhd", Buffer.alloc(100)), box("trak", Buffer.alloc(2000)), androidPlace(place));
  return Buffer.concat([ftyp, box("mdat", Buffer.alloc(mdatBytes)), moov]);
}

/** The SDK's seekable stream over `bytes`, counting what is read from it. */
function fakeStream(bytes: Buffer, failRead = false) {
  let at = 0;
  const seen = { reads: 0, bytes: 0, positions: [] as number[] };
  return {
    seen,
    async seek(position: number) {
      at = position;
    },
    async read(count: number) {
      if (failRead) throw new Error("network down");
      seen.reads++;
      seen.positions.push(at);
      const value = new Uint8Array(bytes.subarray(at, at + count));
      seen.bytes += value.byteLength;
      at += value.byteLength;
      return { value, done: at >= bytes.length };
    },
  };
}

/** What a checked ranged read finds on the SDK's downloader, for a file of one block of `size` bytes whose signed list checks out. */
function signedInRanges(size: number, signed = true) {
  return {
    revision: { uid: signed ? "rev-one-block" : "rev-unsigned", claimedBlockSizes: [size] },
    nodeKey: { key: "node key" },
    apiService: {
      async *iterateRevisionBlocks() {
        yield { type: "manifestSignature", armoredManifestSignature: "signature" };
        yield { type: "block", index: 1, base64sha256Hash: "AA==" };
      },
      getRevisionBlockToken: async () => ({}),
    },
    cryptoService: {
      verifyManifest: async () => {
        if (signed) return;
        const error = new Error("Cannot verify who uploaded this file");
        error.name = "SignatureVerificationError";
        throw error;
      },
    },
    downloadBlockData: async () => new Uint8Array(),
  };
}

/** A photos client that reads `bytes` in ranges, unless the revision is too old to. */
function rangeClient(bytes: Buffer, opts: { blockSizes?: boolean; signed?: boolean } = {}) {
  const state = { closed: 0, wholeReads: 0, stream: fakeStream(bytes) };
  return {
    state,
    async getFileDownloader(_uid: string, signal: AbortSignal) {
      signal.addEventListener("abort", () => state.closed++, { once: true });
      return {
        ...(opts.blockSizes === false ? {} : signedInRanges(bytes.length, opts.signed ?? true)),
        getClaimedSizeInBytes: () => bytes.length,
        getSeekableStream() {
          if (opts.blockSizes === false) throw new Error("Revision does not have defined claimed block sizes");
          return state.stream;
        },
        downloadToStream(sink: WritableStream<Uint8Array>) {
          const completion = (async () => {
            if (signal.aborted) throw new Error("AbortError");
            state.wholeReads++;
            const writer = sink.getWriter();
            await writer.write(new Uint8Array(bytes));
            await writer.close();
          })();
          return { completion: () => completion };
        },
      };
    },
  };
}

const nothingHere = async () => null;
const allowed = async () => true;
const heldBack = async () => false;

describe("a picture's place", () => {
  it("is read from its EXIF", async () => {
    const geo = await geoInImage(jpegAt(BUDAPEST));
    expect(geo![0]).toBeCloseTo(47.497913, 5);
    expect(geo![1]).toBeCloseTo(19.040236, 5);
  });

  it("is nowhere at the 0,0 a camera without a fix writes, or in a file with no EXIF", async () => {
    expect(await geoInImage(jpegAt({ lat: 0, lon: 0 }))).toBeNull();
    expect(await geoInImage(Buffer.from("not a picture"))).toBeNull();
  });
});

describe("a video's place", () => {
  it("is read from its tags in memory", async () => {
    expect(await geoInVideo(bufferSource(videoMoovLast(64)))).toEqual([47.4979, 19.0402]);
  });

  it("is read from Drive with a few small reads when the movie box sits after the frames", async () => {
    const file = videoMoovLast(8 << 20);
    const stream = fakeStream(file);
    expect(await geoInVideo(rangeSource(stream, file.length))).toEqual([47.4979, 19.0402]);
    expect(stream.seen.bytes).toBeLessThan(2048);
  });

  it("reads each range from Drive once, however often it is looked at", async () => {
    const stream = fakeStream(Buffer.alloc(64, 1));
    const source = rangeSource(stream, 64);
    await source.read(Buffer.alloc(16), 0, 16, 8);
    await source.read(Buffer.alloc(16), 0, 16, 8);
    await source.read(Buffer.alloc(8), 0, 8, 12);
    expect(stream.seen.reads).toBe(1);
  });

  it("is read from an iPhone video with many tracks, whose tags come last", async () => {
    const file = iphoneVideo(20 << 20);
    const stream = fakeStream(file);
    expect(await geoInVideo(rangeSource(stream, file.length))).toEqual([-33.8568, 151.2153]);
    expect(stream.seen.bytes).toBeLessThan(4096);
  });

  it("is nowhere in a video with no movie box, found within the reads allowed", async () => {
    const file = Buffer.concat([box("ftyp", Buffer.from("mp42", "latin1"), u32(0)), box("mdat", Buffer.alloc(30 << 20))]);
    expect(await geoInVideo(rangeSource(fakeStream(file), file.length))).toBeNull();
  });

  it("is read only partly, and said so, when it would take more blocks than allowed", async () => {
    const file = videoMoovLast(8 << 20);
    await expect(geoInVideo(rangeSource(fakeStream(file), file.length, 1))).rejects.toBeInstanceOf(PartlyRead);
  });

  it("fails, to be tried again, when Drive fails a read", async () => {
    const file = videoMoovLast(64);
    await expect(geoInVideo(rangeSource(fakeStream(file, true), file.length))).rejects.toBeInstanceOf(SourceError);
  });
});

describe("reading a photo's file for its place", () => {
  it("uses the copy already on this computer, without Drive", async () => {
    const geo = await readFileGeo({ client: null, local: async () => jpegAt(BUDAPEST), mayDownload: allowed }, "u", "image/jpeg");
    expect(geo![0]).toBeCloseTo(47.497913, 5);
  });

  it("reads only the start of a large picture from Drive, and gives the slot back", async () => {
    const client = rangeClient(jpegAt(BUDAPEST, 5 << 20));
    const geo = await readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "image/jpeg");
    expect(geo![1]).toBeCloseTo(19.040236, 5);
    expect(client.state.stream.seen.bytes).toBe(IMAGE_HEAD_BYTES);
    expect(client.state.closed).toBe(1);
  });

  it("reads a video's place from Drive in ranges", async () => {
    const client = rangeClient(videoMoovLast(6 << 20));
    expect(await readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "video/mp4")).toEqual([47.4979, 19.0402]);
    expect(client.state.stream.seen.bytes).toBeLessThan(2048);
    expect(client.state.closed).toBe(1);
  });

  it("reads nothing of a file whose signed block list does not check out", async () => {
    const client = rangeClient(jpegAt(BUDAPEST, 5 << 20), { signed: false });

    await expect(readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "image/jpeg")).rejects.toBeInstanceOf(NotReadable);
    expect(client.state.stream.seen.bytes).toBe(0);
    expect(client.state.wholeReads).toBe(0);
  });

  it("reads a picture whose EXIF can lie past its first block on, to the end", async () => {
    const client = rangeClient(await pngWithPlaceAfter(5 << 20));
    const geo = await readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "image/png");
    expect(geo![0]).toBeCloseTo(47.4978, 3);
    expect(client.state.closed).toBe(1);
  });

  it("reads such a picture only partly, and says so, past its size cap", async () => {
    const client = rangeClient(await pngWithPlaceAfter(WHOLE_READ_MAX));
    await expect(readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "image/png")).rejects.toBeInstanceOf(PartlyRead);
    expect(client.state.stream.seen.bytes).toBe(IMAGE_HEAD_BYTES);
  });

  it("reads a small picture too old to read in ranges whole", async () => {
    const client = rangeClient(jpegAt(BUDAPEST), { blockSizes: false });
    const geo = await readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "image/jpeg");
    expect(geo![0]).toBeCloseTo(47.497913, 5);
    expect(client.state.wholeReads).toBe(1);
  });

  it("does not look through a video too old to read in ranges, downloading none of it", async () => {
    const client = rangeClient(videoMoovLast(64), { blockSizes: false });
    await expect(readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "video/mp4")).rejects.toBeInstanceOf(NotReadable);
    expect(client.state.wholeReads).toBe(0);
  });

  it("does not look through a file that is neither a picture nor a video", async () => {
    await expect(readFileGeo({ client: null, local: nothingHere, mayDownload: allowed }, "u", "application/pdf")).rejects.toBeInstanceOf(NotReadable);
  });

  it("downloads nothing on a metered connection or while saving power, and says it was held", async () => {
    const client = rangeClient(jpegAt(BUDAPEST, 5 << 20));
    await expect(readFileGeo({ client, local: nothingHere, mayDownload: heldBack }, "u", "image/jpeg")).rejects.toBeInstanceOf(Held);
    expect(client.state.stream.seen.reads).toBe(0);
    expect(client.state.wholeReads).toBe(0);
  });

  it("still reads the copy already on this computer while downloads are held", async () => {
    const geo = await readFileGeo({ client: null, local: async () => jpegAt(BUDAPEST), mayDownload: heldBack }, "u", "image/jpeg");
    expect(geo![0]).toBeCloseTo(47.497913, 5);
  });

  it("does not look through a type its readers do not understand, downloading none of it", async () => {
    const client = rangeClient(jpegAt(BUDAPEST));
    await expect(readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "image/webp")).rejects.toBeInstanceOf(NotReadable);
    await expect(readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "image/gif")).rejects.toBeInstanceOf(NotReadable);
    await expect(readFileGeo({ client, local: nothingHere, mayDownload: allowed }, "u", "video/webm")).rejects.toBeInstanceOf(NotReadable);
    expect(client.state.stream.seen.reads).toBe(0);
  });

  it("does not take a file whose bytes are not of its type as having no place", async () => {
    const webp = Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 ", "latin1");
    await expect(readFileGeo({ client: null, local: async () => webp, mayDownload: allowed }, "u", "image/jpeg")).rejects.toBeInstanceOf(NotReadable);
    await expect(readFileGeo({ client: rangeClient(webp), local: nothingHere, mayDownload: allowed }, "u", "image/jpeg")).rejects.toBeInstanceOf(NotReadable);
    const mkv = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await expect(readFileGeo({ client: rangeClient(mkv), local: nothingHere, mayDownload: allowed }, "u", "video/mp4")).rejects.toBeInstanceOf(NotReadable);
  });

  it("fails without a client when nothing is on this computer", async () => {
    await expect(readFileGeo({ client: null, local: nothingHere, mayDownload: allowed }, "u", "image/jpeg")).rejects.toThrow("Not signed in");
  });
});

/** A store in memory. */
function memoryStore() {
  const kept = new Map<string, Geo | null>();
  return {
    kept,
    get: (uid: string) => (kept.has(uid) ? { geo: kept.get(uid)! } : null),
    put: (uid: string, geo: Geo | null) => void kept.set(uid, geo),
  };
}

/** Reads that write down each file asked for and find nothing in it. */
function recording(read: string[]) {
  return async (uid: string): Promise<Geo | null> => {
    read.push(uid);
    return null;
  };
}

/** Reads that wait until the test settles them, one by one. */
function heldReads() {
  const calls: { uid: string; signal: AbortSignal; resolve: (geo: Geo | null) => void; reject: (e: Error) => void }[] = [];
  const read = (uid: string, signal: AbortSignal) =>
    new Promise<Geo | null>((resolve, reject) => calls.push({ uid, signal, resolve, reject }));
  return { calls, read };
}

describe("the start of a file the readers understand", () => {
  it("is a JPEG, PNG, TIFF or ISO media picture, and ISO media for a video", () => {
    expect(readableStart(Buffer.from([0xff, 0xd8, 0xff, 0xe1]), false)).toBe(true);
    expect(readableStart(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), false)).toBe(true);
    expect(readableStart(Buffer.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]), false)).toBe(true);
    expect(readableStart(Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]), false)).toBe(true);
    expect(readableStart(Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]), false)).toBe(true);
    expect(readableStart(Buffer.from([0, 0, 0, 8, 0x77, 0x69, 0x64, 0x65]), true)).toBe(true);
  });

  it("is not a GIF, a WebP or an empty file", () => {
    expect(readableStart(Buffer.from("GIF89a\x01\x00", "latin1"), false)).toBe(false);
    expect(readableStart(Buffer.from("RIFF\x00\x00\x00\x00WEBP", "latin1"), false)).toBe(false);
    expect(readableStart(Buffer.alloc(0), true)).toBe(false);
  });
});

describe("the files waiting to be read for their place", () => {
  it("keeps nothing for a read held back, answers held, and tries it again after the pause without counting a failure", async () => {
    const store = memoryStore();
    let now = 0;
    let reads = 0;
    const places = new FilePlaces(
      async () => {
        reads++;
        if (reads === 1) throw new Held("metered");
        return [7, 8];
      },
      store,
      { now: () => now },
    );
    expect(places.ask("a")).toEqual({ state: "working" });
    await flush();
    expect(store.kept.has("a")).toBe(false);
    expect(places.ask("a")).toEqual({ state: "held" });
    expect(places.busy("a")).toBe(true);
    now += HELD_RETRY_MS + 1;
    expect(places.want("a")).toBe(true);
    await flush();
    expect(places.stored("a")).toEqual([7, 8]);
    expect(reads).toBe(2);
  });

  it("never gives a file up for being held back, however often", async () => {
    let now = 0;
    const places = new FilePlaces(async () => Promise.reject(new Held("metered")), memoryStore(), { now: () => now });
    const holdOnce = async () => {
      now += HELD_RETRY_MS + 1;
      places.want("a");
      await flush();
    };
    await holdOnce();
    await holdOnce();
    await holdOnce();
    await holdOnce();
    await holdOnce();
    await holdOnce();
    now += HELD_RETRY_MS + 1;
    expect(places.want("a")).toBe(true);
  });

  it("keeps what a read found, nothing included", async () => {
    const store = memoryStore();
    const places = new FilePlaces(async (uid) => (uid === "a" ? [1.5, 2.5] : null), store);
    places.want("a");
    places.want("b");
    await flush();
    expect(places.stored("a")).toEqual([1.5, 2.5]);
    expect(places.stored("b")).toBeNull();
    expect(places.stored("c")).toBeUndefined();
  });

  it("keeps a failed read out of the store and tries it again only after its pause", async () => {
    const store = memoryStore();
    let now = 1_000;
    let reads = 0;
    const places = new FilePlaces(
      async () => {
        reads++;
        if (reads === 1) throw new Error("network down");
        return [3, 4];
      },
      store,
      { now: () => now },
    );
    places.want("a");
    await flush();
    expect(store.kept.has("a")).toBe(false);
    expect(places.want("a")).toBe(true);
    await flush();
    expect(reads).toBe(1);
    now += 60_001;
    places.want("a");
    await flush();
    expect(reads).toBe(2);
    expect(places.stored("a")).toEqual([3, 4]);
  });

  it("gives a file up for the session after five failed reads", async () => {
    let now = 0;
    const places = new FilePlaces(async () => Promise.reject(new Error("broken")), memoryStore(), { now: () => now });
    const failOnce = async () => {
      now += 3_600_000;
      places.want("a");
      await flush();
    };
    await failOnce();
    await failOnce();
    await failOnce();
    await failOnce();
    await failOnce();
    now += 3_600_000;
    expect(places.want("a")).toBe(false);
    expect(places.ask("a")).toEqual({ state: "done", geo: null });
  });

  it("leaves a file it will not look through until the next session, keeping nothing", async () => {
    const store = memoryStore();
    const places = new FilePlaces(async () => Promise.reject(new NotReadable("too large")), store);
    places.want("a");
    await flush();
    expect(store.kept.has("a")).toBe(false);
    expect(places.busy("a")).toBe(false);
    expect(places.want("a")).toBe(false);
  });

  it("keeps a file read only partly as nothing found, and does not read it again", async () => {
    const store = memoryStore();
    let reads = 0;
    const places = new FilePlaces(async () => {
      reads++;
      throw new PartlyRead("too large");
    }, store);
    places.want("a");
    await flush();
    expect(places.stored("a")).toBeNull();
    expect(places.ask("a")).toEqual({ state: "done", geo: null });
    expect(reads).toBe(1);
  });

  it("reads two of the map's files at once, and the viewer's at once in a lane of its own", async () => {
    const held = heldReads();
    const places = new FilePlaces(held.read, memoryStore());
    places.want("a");
    places.want("b");
    places.want("c");
    expect(places.ask("d")).toEqual({ state: "working" });
    expect(held.calls.map((c) => c.uid)).toEqual(["a", "b", "d"]);
    held.calls[0]!.resolve(null);
    await flush();
    expect(held.calls.map((c) => c.uid)).toEqual(["a", "b", "d", "c"]);
  });

  it("reads at once a file the map already put in line, when the viewer asks for it after the pass is spent", async () => {
    const read: string[] = [];
    const places = new FilePlaces(recording(read), memoryStore(), { now: () => 0, passReads: 1, passGapMs: 1_000 });
    places.want("a");
    places.want("b");
    await flush();
    expect(read).toEqual(["a"]);
    expect(places.ask("b")).toEqual({ state: "working" });
    await flush();
    expect(read).toEqual(["a", "b"]);
    expect(places.ask("b")).toEqual({ state: "done", geo: null });
  });

  it("writes one line for the reads of a pass once they are done, naming no file", async () => {
    const lines: string[] = [];
    const places = new FilePlaces(async (uid) => (uid === "a" ? [1, 2] : null), memoryStore(), { log: (l) => lines.push(l) });
    places.want("a");
    places.want("b");
    await flush();
    await flush();
    expect(lines).toEqual(["[fileplace] pass: 2 read, 1 with a place, 0 held, 0 failed, 0 waiting"]);
  });

  it("counts a read that outlasts its deadline as failed, and stops it", async () => {
    const held = heldReads();
    const store = memoryStore();
    let now = 0;
    const places = new FilePlaces(held.read, store, { deadlineMs: 10, now: () => now });
    places.want("a");
    await sleep(30);
    expect(held.calls[0]!.signal.aborted).toBe(true);
    expect(store.kept.has("a")).toBe(false);
    expect(places.busy("a")).toBe(true);
    now = 60_001;
    expect(places.busy("a")).toBe(false);
  });

  it("reads at most a pass of files for the map, then goes on where it stopped once the gap has passed", async () => {
    let now = 0;
    const read: string[] = [];
    const places = new FilePlaces(recording(read), memoryStore(), { now: () => now, passReads: 2, passGapMs: 1_000 });
    places.want("a");
    places.want("b");
    places.want("c");
    places.want("d");
    await flush();
    await flush();
    expect(read).toEqual(["a", "b"]);
    expect(places.busy("c")).toBe(true);
    now += 1_001;
    places.want("e");
    await flush();
    await flush();
    expect(read).toEqual(["a", "b", "c", "d"]);
  });

  it("reads the viewer's file at once while the pass is spent", async () => {
    const read: string[] = [];
    const places = new FilePlaces(recording(read), memoryStore(), { now: () => 0, passReads: 1, passGapMs: 1_000 });
    places.want("a");
    places.want("b");
    await flush();
    expect(places.ask("v")).toEqual({ state: "working" });
    await flush();
    expect(read).toEqual(["a", "v"]);
  });

  it("does not count a read held back against the pass", async () => {
    const read: string[] = [];
    let held = true;
    const places = new FilePlaces(
      async (uid) => {
        read.push(uid);
        if (held) throw new Held("metered");
        return null;
      },
      memoryStore(),
      { now: () => 0, passReads: 1, passGapMs: 1_000 },
    );
    places.want("a");
    await flush();
    held = false;
    places.want("b");
    await flush();
    expect(read).toEqual(["a", "b"]);
  });

  it("takes a failed read up again by itself once its pause is over", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let now = 0;
      let reads = 0;
      const places = new FilePlaces(
        async () => {
          reads++;
          if (reads === 1) throw new Error("network down");
          return [1, 2];
        },
        memoryStore(),
        { now: () => now },
      );
      places.want("a");
      await vi.advanceTimersByTimeAsync(0);
      now = 60_001;
      await vi.advanceTimersByTimeAsync(60_001);
      expect(places.stored("a")).toEqual([1, 2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the reads under way on a sign-out and keeps nothing they find", async () => {
    const held = heldReads();
    const store = memoryStore();
    const places = new FilePlaces(held.read, store);
    places.want("a");
    places.want("b");
    places.want("c");
    places.clear();
    held.calls[0]!.resolve([5, 6]);
    await flush();
    expect(held.calls[0]!.signal.aborted).toBe(true);
    expect(store.kept.size).toBe(0);
    expect(places.busy("c")).toBe(false);
    expect(held.calls.length).toBe(2);
  });
});

describe("a JPEG's header", () => {
  it("is whole once the picture data begins", () => {
    expect(jpegHeaderIn(jpegAt(BUDAPEST))).toBe(true);
  });

  it("is not whole when cut before the picture data, or in a file that is no JPEG", () => {
    const jpeg = jpegAt(BUDAPEST);
    expect(jpegHeaderIn(jpeg.subarray(0, 40))).toBe(false);
    expect(jpegHeaderIn(Buffer.from("\x89PNG\r\n\x1a\n", "latin1"))).toBe(false);
  });
});
