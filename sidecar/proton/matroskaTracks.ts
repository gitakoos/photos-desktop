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

/** A stream as ffprobe lists it, the fields the track menu reads. */
export type ProbedStream = {
  index: number;
  codec_type: "video" | "audio" | "subtitle";
  codec_name: string;
  channels?: number;
  tags: Record<string, string>;
  disposition: { default: number; forced: number };
};

/** Reads the bytes from `start` to `end` inclusive. */
export type ReadRange = (start: number, end: number) => Promise<Uint8Array>;

/** Ranges of a seekable stream (`seek`, then `read`), read one after another. */
export function streamRange(stream: { seek(position: number): unknown; read(count: number): Promise<{ value?: Uint8Array; done: boolean }> }): ReadRange {
  return async (start, end) => {
    await stream.seek(start);
    const parts: Uint8Array[] = [];
    let got = 0;
    while (got < end - start + 1) {
      const { value, done } = await stream.read(end - start + 1 - got);
      if (value?.byteLength) {
        parts.push(value);
        got += value.byteLength;
      }
      if (done || !value?.byteLength) break;
    }
    return Buffer.concat(parts);
  };
}

export const MATROSKA_HEAD_BYTES = 256 * 1024;
const MAX_TRACKS_BYTES = 4 * 1024 * 1024;

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const SEEK = 0x4dbb;
const SEEK_ID = 0x53ab;
const SEEK_POSITION = 0x53ac;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const CODEC_ID = 0x86;
const LANGUAGE = 0x22b59c;
const LANGUAGE_BCP47 = 0x22b59d;
const NAME = 0x536e;
const FLAG_DEFAULT = 0x88;
const FLAG_FORCED = 0x55aa;
const AUDIO = 0xe1;
const CHANNELS = 0x9f;
const CLUSTER = 0x1f43b675;
const INFO = 0x1549a966;
const TIMESTAMP_SCALE = 0x2ad7b1;
const CUES = 0x1c53bb6b;
const CUE_POINT = 0xbb;
const CUE_TIME = 0xb3;
const CUE_TRACK_POSITIONS = 0xb7;
const CUE_CLUSTER_POSITION = 0xf1;
const MAX_CUES_BYTES = 16 * 1024 * 1024;
const DURATION = 0x4489;
const CLUSTER_TIMESTAMP = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
/** How much of a Matroska file's end is read for the time of its last block. */
export const MATROSKA_TAIL_BYTES = 4 * 1024 * 1024;

const KINDS: Record<number, ProbedStream["codec_type"]> = { 1: "video", 2: "audio", 0x11: "subtitle" };

const CODECS: Record<string, string> = {
  A_EAC3: "eac3", A_AC3: "ac3", A_DTS: "dts", A_TRUEHD: "truehd", A_OPUS: "opus", A_VORBIS: "vorbis", A_FLAC: "flac",
  A_ALAC: "alac", "A_MPEG/L3": "mp3", "A_MPEG/L2": "mp2", "S_TEXT/UTF8": "subrip", "S_TEXT/ASS": "ass", "S_ASS": "ass",
  "S_TEXT/SSA": "ssa", "S_SSA": "ssa", "S_TEXT/WEBVTT": "webvtt", "S_HDMV/PGS": "hdmv_pgs_subtitle", S_VOBSUB: "dvd_subtitle",
  S_DVBSUB: "dvb_subtitle", "V_MPEGH/ISO/HEVC": "hevc", "V_MPEG4/ISO/AVC": "h264", V_AV1: "av1", V_VP9: "vp9", V_VP8: "vp8",
};

/** ffprobe's name for a Matroska codec id. */
export function codecName(id: string): string {
  if (CODECS[id]) return CODECS[id];
  if (id.startsWith("A_AAC")) return "aac";
  if (id.startsWith("A_PCM")) return "pcm";
  if (id.startsWith("A_DTS")) return "dts";
  return id.toLowerCase();
}

type Element = { id: number; dataAt: number; size: number | null };

function readId(b: Uint8Array, at: number): { id: number; length: number } | null {
  const first = b[at];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23;
  if (length > 4 || at + length > b.length) return null;
  let id = 0;
  for (let i = 0; i < length; i++) id = id * 256 + b[at + i];
  return { id, length };
}

function readSize(b: Uint8Array, at: number): { size: number | null; length: number } | null {
  const first = b[at];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23;
  if (at + length > b.length) return null;
  let size = first & (0xff >> length);
  let unknown = size === 0xff >> length;
  for (let i = 1; i < length; i++) {
    size = size * 256 + b[at + i];
    if (b[at + i] !== 0xff) unknown = false;
  }
  return { size: unknown ? null : size, length };
}

function elementAt(b: Uint8Array, at: number): Element | null {
  const id = readId(b, at);
  if (!id) return null;
  const size = readSize(b, at + id.length);
  if (!size) return null;
  return { id: id.id, dataAt: at + id.length + size.length, size: size.size };
}

function* children(b: Uint8Array, from: number, to: number): Generator<Element> {
  let at = from;
  while (at < to) {
    const e = elementAt(b, at);
    if (!e || e.size === null || e.dataAt + e.size > to) return;
    yield e;
    at = e.dataAt + e.size;
  }
}

const uint = (b: Uint8Array, e: Element) => {
  let v = 0;
  for (let i = 0; i < (e.size ?? 0); i++) v = v * 256 + b[e.dataAt + i];
  return v;
};
const text = (b: Uint8Array, e: Element) =>
  Buffer.from(b.subarray(e.dataAt, e.dataAt + (e.size ?? 0))).toString("utf8").replace(/\0+$/, "");

function trackOf(b: Uint8Array, entry: Element, index: number): ProbedStream | null {
  let kind: ProbedStream["codec_type"] | undefined;
  let codec = "";
  let language = "eng";
  let bcp47 = "";
  let name = "";
  let isDefault = 1;
  let forced = 0;
  let channels: number | undefined;
  for (const e of children(b, entry.dataAt, entry.dataAt + (entry.size ?? 0))) {
    if (e.id === TRACK_TYPE) kind = KINDS[uint(b, e)];
    else if (e.id === CODEC_ID) codec = text(b, e);
    else if (e.id === LANGUAGE) language = text(b, e);
    else if (e.id === LANGUAGE_BCP47) bcp47 = text(b, e);
    else if (e.id === NAME) name = text(b, e);
    else if (e.id === FLAG_DEFAULT) isDefault = uint(b, e) ? 1 : 0;
    else if (e.id === FLAG_FORCED) forced = uint(b, e) ? 1 : 0;
    else if (e.id === AUDIO) for (const a of children(b, e.dataAt, e.dataAt + (e.size ?? 0))) if (a.id === CHANNELS) channels = uint(b, a);
  }
  if (!kind) return null;
  const tags: Record<string, string> = {};
  const lang = bcp47 || language;
  if (lang && lang !== "und") tags.language = lang;
  if (name) tags.title = name;
  return { index, codec_type: kind, codec_name: codecName(codec), ...(channels ? { channels } : {}), tags, disposition: { default: isDefault, forced } };
}

function tracksIn(b: Uint8Array, tracks: Element): ProbedStream[] {
  const out: ProbedStream[] = [];
  for (const e of children(b, tracks.dataAt, tracks.dataAt + (tracks.size ?? 0))) {
    if (e.id !== TRACK_ENTRY) continue;
    const track = trackOf(b, e, out.length);
    if (track) out.push(track);
  }
  return out;
}

/** Where the Tracks element starts, from a SeekHead, counted from the start of the Segment's data. */
function seekedTracks(b: Uint8Array, head: Element): number | null {
  return seekedTo(b, head, TRACKS);
}

/** Where the element `wanted` starts, from a SeekHead, counted from the start of the Segment's data. */
function seekedTo(b: Uint8Array, head: Element, wanted: number): number | null {
  for (const seek of children(b, head.dataAt, head.dataAt + (head.size ?? 0))) {
    if (seek.id !== SEEK) continue;
    let id: number | null = null;
    let position: number | null = null;
    for (const e of children(b, seek.dataAt, seek.dataAt + (seek.size ?? 0))) {
      if (e.id === SEEK_ID) id = uint(b, e);
      else if (e.id === SEEK_POSITION) position = uint(b, e);
    }
    if (id === wanted && position !== null) return position;
  }
  return null;
}

/** The streams of a Matroska or WebM file read from its head, and from where its SeekHead points when its tracks sit further on; null when it is not one. */
export async function matroskaStreams(read: ReadRange, size: number): Promise<ProbedStream[] | null> {
  if (size <= 0) return null;
  const head = await read(0, Math.min(size, MATROSKA_HEAD_BYTES) - 1);
  const header = elementAt(head, 0);
  if (!header || header.id !== EBML || header.size === null) return null;
  const segment = elementAt(head, header.dataAt + header.size);
  if (!segment || segment.id !== SEGMENT) return null;
  const segmentEnd = segment.size === null ? head.length : Math.min(head.length, segment.dataAt + segment.size);
  let tracksAt: number | null = null;
  let at = segment.dataAt;
  while (at < segmentEnd) {
    const e = elementAt(head, at);
    if (!e || e.id === CLUSTER) break;
    if (e.size === null || e.dataAt + e.size > head.length) {
      if (e.id === TRACKS) tracksAt = at - segment.dataAt;
      break;
    }
    if (e.id === TRACKS) return tracksIn(head, e);
    if (e.id === SEEK_HEAD) tracksAt = seekedTracks(head, e) ?? tracksAt;
    at = e.dataAt + e.size;
  }
  if (tracksAt === null) return null;
  const from = segment.dataAt + tracksAt;
  if (from >= size) return null;
  const top = await read(from, Math.min(size, from + 16) - 1);
  const tracks = elementAt(top, 0);
  if (!tracks || tracks.id !== TRACKS || tracks.size === null || tracks.size > MAX_TRACKS_BYTES) return null;
  const whole = await read(from, Math.min(size, tracks.dataAt + tracks.size + from) - 1);
  const placed = elementAt(whole, 0);
  if (!placed || placed.dataAt + (placed.size ?? 0) > whole.length) return null;
  return tracksIn(whole, placed);
}

/** A feed of a Matroska file from a cluster: its head up to the first cluster, then the file from `from`, which plays from `atS`. */
export type MatroskaFeed = { headEnd: number; from: number; atS: number };

/** The cue times in seconds and their clusters' offsets in the file, in order, from a Cues element. */
function cuesIn(b: Uint8Array, cues: Element, segmentAt: number, scale: number): { s: number; at: number }[] {
  const out: { s: number; at: number }[] = [];
  for (const point of children(b, cues.dataAt, cues.dataAt + (cues.size ?? 0))) {
    if (point.id !== CUE_POINT) continue;
    let time: number | null = null;
    let cluster: number | null = null;
    for (const e of children(b, point.dataAt, point.dataAt + (point.size ?? 0))) {
      if (e.id === CUE_TIME) time = uint(b, e);
      else if (e.id === CUE_TRACK_POSITIONS && cluster === null)
        for (const t of children(b, e.dataAt, e.dataAt + (e.size ?? 0))) if (t.id === CUE_CLUSTER_POSITION) cluster = uint(b, t);
    }
    if (time !== null && cluster !== null) out.push({ s: (time * scale) / 1e9, at: segmentAt + cluster });
  }
  return out;
}

/** Where to feed a Matroska file from to play `startS` in by its Cues; null without Cues or for a place in the first cluster. */
export async function matroskaFeed(read: ReadRange, size: number, startS: number): Promise<MatroskaFeed | null> {
  if (size <= 0 || startS <= 0) return null;
  const head = await read(0, Math.min(size, MATROSKA_HEAD_BYTES) - 1);
  const header = elementAt(head, 0);
  if (!header || header.id !== EBML || header.size === null) return null;
  const segment = elementAt(head, header.dataAt + header.size);
  if (!segment || segment.id !== SEGMENT) return null;
  let scale = 1_000_000;
  let cuesAt: number | null = null;
  let firstCluster: number | null = null;
  let at = segment.dataAt;
  while (at < head.length) {
    const e = elementAt(head, at);
    if (!e) return null;
    if (e.id === CLUSTER) {
      firstCluster = at;
      break;
    }
    if (e.size === null || e.dataAt + e.size > head.length) return null;
    if (e.id === SEEK_HEAD) cuesAt = seekedTo(head, e, CUES) ?? cuesAt;
    else if (e.id === CUES) cuesAt = at - segment.dataAt;
    else if (e.id === INFO) {
      for (const i of children(head, e.dataAt, e.dataAt + e.size)) if (i.id === TIMESTAMP_SCALE) scale = uint(head, i) || scale;
    }
    at = e.dataAt + e.size;
  }
  if (firstCluster === null || cuesAt === null) return null;
  const cuesFrom = segment.dataAt + cuesAt;
  if (cuesFrom >= size) return null;
  const top = await read(cuesFrom, Math.min(size, cuesFrom + 16) - 1);
  const cues = elementAt(top, 0);
  if (!cues || cues.id !== CUES || cues.size === null || cues.size > MAX_CUES_BYTES) return null;
  const whole = await read(cuesFrom, Math.min(size, cuesFrom + cues.dataAt + cues.size) - 1);
  const placed = elementAt(whole, 0);
  if (!placed || placed.dataAt + (placed.size ?? 0) > whole.length) return null;
  const points = cuesIn(whole, placed, segment.dataAt, scale);
  let chosen: { s: number; at: number } | null = null;
  for (const p of points) if (p.s <= startS && p.at > firstCluster && p.at < size && (!chosen || p.s >= chosen.s)) chosen = p;
  return chosen ? { headEnd: firstCluster, from: chosen.at, atS: chosen.s } : null;
}

const float = (b: Uint8Array, e: Element): number | null => {
  const bytes = Buffer.from(b.subarray(e.dataAt, e.dataAt + (e.size ?? 0)));
  return e.size === 4 ? bytes.readFloatBE(0) : e.size === 8 ? bytes.readDoubleBE(0) : null;
};

/** A block's time relative to its cluster: the signed 16 bits after its track number. */
function blockTicks(b: Uint8Array, block: Element): number | null {
  const track = readSize(b, block.dataAt);
  const at = block.dataAt + (track?.length ?? 0);
  if (!track || at + 2 > block.dataAt + (block.size ?? 0)) return null;
  return Buffer.from(b.subarray(at, at + 2)).readInt16BE(0);
}

/** The time in ticks of the last block of the last cluster whose start is in `tail`, null when none reads. */
function lastBlockTicks(tail: Uint8Array): number | null {
  for (let at = tail.length - 4; at >= 0; at--) {
    if (tail[at] !== 0x1f || tail[at + 1] !== 0x43 || tail[at + 2] !== 0xb6 || tail[at + 3] !== 0x75) continue;
    const cluster = elementAt(tail, at);
    if (!cluster) continue;
    const to = cluster.size === null ? tail.length : Math.min(tail.length, cluster.dataAt + cluster.size);
    let base: number | null = null;
    let last = 0;
    for (const e of children(tail, cluster.dataAt, to)) {
      if (base === null) {
        if (e.id !== CLUSTER_TIMESTAMP) break;
        base = uint(tail, e);
      } else if (e.id === SIMPLE_BLOCK) last = Math.max(last, blockTicks(tail, e) ?? 0);
      else if (e.id === BLOCK_GROUP)
        for (const g of children(tail, e.dataAt, e.dataAt + (e.size ?? 0))) if (g.id === BLOCK) last = Math.max(last, blockTicks(tail, g) ?? 0);
    }
    if (base !== null) return base + last;
  }
  return null;
}

/** How long a Matroska or WebM file plays in seconds: its Info's Duration, else the time of its last block; null when it is not one or says neither. */
export async function matroskaLengthS(read: ReadRange, size: number): Promise<number | null> {
  if (size <= 0) return null;
  const head = await read(0, Math.min(size, MATROSKA_HEAD_BYTES) - 1);
  const header = elementAt(head, 0);
  if (!header || header.id !== EBML || header.size === null) return null;
  const segment = elementAt(head, header.dataAt + header.size);
  if (!segment || segment.id !== SEGMENT) return null;
  let scale = 1_000_000;
  let duration: number | null = null;
  let at = segment.dataAt;
  while (at < head.length) {
    const e = elementAt(head, at);
    if (!e || e.id === CLUSTER || e.size === null || e.dataAt + e.size > head.length) break;
    if (e.id === INFO) {
      for (const i of children(head, e.dataAt, e.dataAt + e.size)) {
        if (i.id === TIMESTAMP_SCALE) scale = uint(head, i) || scale;
        else if (i.id === DURATION) duration = float(head, i);
      }
    }
    at = e.dataAt + e.size;
  }
  if (duration !== null && Number.isFinite(duration) && duration > 0) return (duration * scale) / 1e9;
  const from = Math.max(0, size - MATROSKA_TAIL_BYTES);
  const ticks = lastBlockTicks(await read(from, size - 1));
  return ticks !== null && ticks > 0 ? (ticks * scale) / 1e9 : null;
}
