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

import { describe, expect, it } from "vitest";
import { codecName, MATROSKA_HEAD_BYTES, MATROSKA_TAIL_BYTES, matroskaFeed, matroskaLengthS, matroskaStreams, streamRange } from "./matroskaTracks.ts";

const idBytes = (id: number) => {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  return out;
};
const sizeBytes = (n: number) => [0x08, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const el = (id: number, ...data: number[][]) => {
  const body = data.flat();
  return [...idBytes(id), ...sizeBytes(body.length), ...body];
};
const str = (id: number, s: string) => el(id, [...Buffer.from(s, "utf8")]);
const num = (id: number, n: number) => el(id, [n]);

const header = el(0x1a45dfa3, str(0x4282, "matroska"));
const track = (...fields: number[][]) => el(0xae, ...fields);
const tracks = (...entries: number[][]) => el(0x1654ae6b, ...entries);
const segment = (...children: number[][]) => el(0x18538067, ...children);

const reader = (bytes: number[]) => {
  const file = Buffer.from(bytes);
  const asked: [number, number][] = [];
  const read = async (start: number, end: number) => {
    asked.push([start, end]);
    return file.subarray(start, end + 1);
  };
  return { read, size: file.length, asked };
};

const jackal = tracks(
  track(num(0x83, 1), str(0x86, "V_MPEGH/ISO/HEVC")),
  track(num(0x83, 2), str(0x86, "A_EAC3"), str(0x22b59c, "hun"), str(0x536e, "DDP5.1"), el(0xe1, num(0x9f, 6))),
  track(num(0x83, 2), str(0x86, "A_EAC3"), str(0x22b59c, "eng"), str(0x536e, "DDP5.1 Atmos"), num(0x88, 0), el(0xe1, num(0x9f, 6))),
  track(num(0x83, 0x11), str(0x86, "S_TEXT/UTF8"), str(0x22b59c, "hun"), str(0x536e, "Forced"), num(0x55aa, 1)),
  track(num(0x83, 0x11), str(0x86, "S_TEXT/UTF8"), str(0x22b59c, "eng"), str(0x536e, "Full"), num(0x88, 0)),
);

describe("a Matroska file's tracks read from its head", () => {
  it("lists every track in file order with its language, title, flags and channels", async () => {
    const { read, size } = reader([...header, ...segment(jackal)]);
    const streams = await matroskaStreams(read, size);
    expect(streams).toEqual([
      { index: 0, codec_type: "video", codec_name: "hevc", tags: { language: "eng" }, disposition: { default: 1, forced: 0 } },
      { index: 1, codec_type: "audio", codec_name: "eac3", channels: 6, tags: { language: "hun", title: "DDP5.1" }, disposition: { default: 1, forced: 0 } },
      { index: 2, codec_type: "audio", codec_name: "eac3", channels: 6, tags: { language: "eng", title: "DDP5.1 Atmos" }, disposition: { default: 0, forced: 0 } },
      { index: 3, codec_type: "subtitle", codec_name: "subrip", tags: { language: "hun", title: "Forced" }, disposition: { default: 1, forced: 1 } },
      { index: 4, codec_type: "subtitle", codec_name: "subrip", tags: { language: "eng", title: "Full" }, disposition: { default: 0, forced: 0 } },
    ]);
  });

  it("prefers the BCP 47 language over the old three-letter one", async () => {
    const { read, size } = reader([...header, ...segment(tracks(track(num(0x83, 2), str(0x86, "A_AAC"), str(0x22b59c, "hun"), str(0x22b59d, "hu-HU"))))]);
    expect((await matroskaStreams(read, size))?.[0].tags.language).toBe("hu-HU");
  });

  it("leaves out an undetermined language", async () => {
    const { read, size } = reader([...header, ...segment(tracks(track(num(0x83, 2), str(0x86, "A_OPUS"), str(0x22b59c, "und"))))]);
    expect((await matroskaStreams(read, size))?.[0].tags).toEqual({});
  });

  it("reads only the head when the tracks are in it", async () => {
    const { read, size, asked } = reader([...header, ...segment(jackal, el(0x1f43b675, new Array(MATROSKA_HEAD_BYTES).fill(0)))]);
    await matroskaStreams(read, size);
    expect(asked).toEqual([[0, MATROSKA_HEAD_BYTES - 1]]);
  });

  it("follows the SeekHead to tracks past the head, reading only their range", async () => {
    const filler = el(0xec, new Array(MATROSKA_HEAD_BYTES).fill(0));
    const seekHeadLength = 4 + 5 + (2 + 5 + 2 + 5 + 4 + 2 + 5 + 4);
    const tracksAt = seekHeadLength + filler.length;
    const seekHead = el(0x114d9b74, el(0x4dbb, el(0x53ab, idBytes(0x1654ae6b)), el(0x53ac, [(tracksAt >>> 24) & 0xff, (tracksAt >>> 16) & 0xff, (tracksAt >>> 8) & 0xff, tracksAt & 0xff])));
    expect(seekHead.length).toBe(seekHeadLength);
    const { read, size, asked } = reader([...header, ...segment(seekHead, filler, jackal)]);
    const streams = await matroskaStreams(read, size);
    expect(streams?.map((s) => s.tags.title ?? "")).toEqual(["", "DDP5.1", "DDP5.1 Atmos", "Forced", "Full"]);
    expect(asked.length).toBe(3);
    expect(asked.slice(1).every(([start]) => start === header.length + 4 + 5 + tracksAt)).toBe(true);
  });

  it("is null for a file that is not Matroska", async () => {
    const { read, size } = reader([0, 0, 0, 0x18, ...Buffer.from("ftypisom")]);
    expect(await matroskaStreams(read, size)).toBeNull();
  });

  it("is null when the tracks cannot be found", async () => {
    const { read, size } = reader([...header, ...segment(el(0x1f43b675, [1, 2, 3]))]);
    expect(await matroskaStreams(read, size)).toBeNull();
  });

  it("is null for an empty file", async () => {
    const { read } = reader([]);
    expect(await matroskaStreams(read, 0)).toBeNull();
  });
});

describe("a Matroska codec's name", () => {
  it("is the one ffprobe gives", () => {
    expect(codecName("A_EAC3")).toBe("eac3");
    expect(codecName("A_AAC/MPEG4/LC")).toBe("aac");
    expect(codecName("S_TEXT/UTF8")).toBe("subrip");
    expect(codecName("S_HDMV/PGS")).toBe("hdmv_pgs_subtitle");
    expect(codecName("S_VOBSUB")).toBe("dvd_subtitle");
  });

  it("is the id in lower case when it is not known", () => {
    expect(codecName("S_TEXT/USF")).toBe("s_text/usf");
  });
});

describe("ranges of a seekable stream", () => {
  const stream = (bytes: Buffer, piece: number) => {
    let at = 0;
    return {
      seek: (position: number) => {
        at = position;
      },
      read: async (count: number) => {
        const value = bytes.subarray(at, at + Math.min(count, piece));
        at += value.length;
        return { value, done: value.length === 0 };
      },
    };
  };

  it("gathers a range the stream hands over in small pieces", async () => {
    const read = streamRange(stream(Buffer.from("abcdefghij"), 3));
    expect(Buffer.from(await read(2, 8)).toString()).toBe("cdefghi");
  });

  it("stops at the end of the stream", async () => {
    const read = streamRange(stream(Buffer.from("abc"), 2));
    expect(Buffer.from(await read(1, 9)).toString()).toBe("bc");
  });

  it("reads a Matroska file's tracks through the stream", async () => {
    const file = Buffer.from([...header, ...segment(jackal)]);
    const streams = await matroskaStreams(streamRange(stream(file, 7)), file.length);
    expect(streams?.map((s) => s.codec_type)).toEqual(["video", "audio", "audio", "subtitle", "subtitle"]);
  });
});

describe("where a Matroska file is fed from to play from a place", () => {
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const info = el(0x1549a966, el(0x2ad7b1, u32(1_000_000)));
  const cluster = el(0x1f43b675, new Array(1000).fill(0));
  const cuePoint = (ms: number, at: number) => el(0xbb, el(0xb3, u32(ms)), el(0xb7, el(0xf7, [1]), el(0xf1, u32(at))));
  const cueLength = cuePoint(0, 0).length;
  const cuesLength = 4 + 5 + 3 * cueLength;
  const front = info.length + jackal.length + cuesLength;
  const cues = el(0x1c53bb6b, cuePoint(0, front), cuePoint(10_000, front + cluster.length), cuePoint(20_000, front + 2 * cluster.length));
  const segmentAt = header.length + 4 + 5;

  it("feeds the head up to the first cluster, then the last cluster cued at or before the place", async () => {
    expect(cues.length).toBe(cuesLength);
    const { read, size } = reader([...header, ...segment(info, jackal, cues, cluster, cluster, cluster)]);

    expect(await matroskaFeed(read, size, 15)).toEqual({ headEnd: segmentAt + front, from: segmentAt + front + cluster.length, atS: 10 });
  });

  it("follows the SeekHead to Cues after the clusters", async () => {
    const seekHeadLength = 4 + 5 + (2 + 5 + 2 + 5 + 4 + 2 + 5 + 4);
    const first = seekHeadLength + info.length + jackal.length;
    const tail = el(0x1c53bb6b, cuePoint(0, first), cuePoint(10_000, first + cluster.length), cuePoint(20_000, first + 2 * cluster.length));
    const cuesAt = first + 3 * cluster.length;
    const seekHead = el(0x114d9b74, el(0x4dbb, el(0x53ab, idBytes(0x1c53bb6b)), el(0x53ac, u32(cuesAt))));
    const { read, size } = reader([...header, ...segment(seekHead, info, jackal, cluster, cluster, cluster, tail)]);

    expect(await matroskaFeed(read, size, 25)).toEqual({ headEnd: segmentAt + first, from: segmentAt + first + 2 * cluster.length, atS: 20 });
  });

  it("is null for a place in the first cluster, which is fed from the start", async () => {
    const { read, size } = reader([...header, ...segment(info, jackal, cues, cluster, cluster, cluster)]);

    expect(await matroskaFeed(read, size, 5)).toBeNull();
  });

  it("is null for a file with no Cues", async () => {
    const { read, size } = reader([...header, ...segment(info, jackal, cluster, cluster)]);

    expect(await matroskaFeed(read, size, 15)).toBeNull();
  });

  it("is null for a file that is not Matroska", async () => {
    const { read, size } = reader([1, 2, 3, 4, 5, 6, 7, 8]);

    expect(await matroskaFeed(read, size, 15)).toBeNull();
  });
});

describe("how long a Matroska file plays", () => {
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const f64 = (n: number) => {
    const b = Buffer.alloc(8);
    b.writeDoubleBE(n);
    return [...b];
  };
  const f32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeFloatBE(n);
    return [...b];
  };
  const simpleBlock = (relMs: number) => el(0xa3, [0x81, (relMs >> 8) & 0xff, relMs & 0xff, 0x80, 1, 2, 3]);
  const blockGroup = (relMs: number) => el(0xa0, el(0xa1, [0x81, (relMs >> 8) & 0xff, relMs & 0xff, 0x00, 9]));
  const cluster = (ms: number, ...blocks: number[][]) => el(0x1f43b675, el(0xe7, u32(ms)), ...blocks);

  it("is the Info's Duration in its timestamp scale", async () => {
    const info = el(0x1549a966, el(0x2ad7b1, u32(1_000_000)), el(0x4489, f64(2_453_984)));
    const { read, size } = reader([...header, ...segment(info, jackal, cluster(0, simpleBlock(0)))]);

    expect(await matroskaLengthS(read, size)).toBe(2453.984);
  });

  it("reads a 4-byte Duration and a scale other than a millisecond", async () => {
    const info = el(0x1549a966, el(0x2ad7b1, u32(100_000)), el(0x4489, f32(600_000)));
    const { read, size } = reader([...header, ...segment(info, cluster(0, simpleBlock(0)))]);

    expect(await matroskaLengthS(read, size)).toBe(60);
  });

  it("without a Duration, is the time of the latest block of the last cluster", async () => {
    const info = el(0x1549a966, el(0x2ad7b1, u32(1_000_000)));
    const { read, size, asked } = reader([...header, ...segment(info, jackal, cluster(0, simpleBlock(0)), cluster(1_800_000, simpleBlock(0), blockGroup(4_960), simpleBlock(4_920)))]);

    expect(await matroskaLengthS(read, size)).toBe(1804.96);
    expect(asked.at(-1)).toEqual([Math.max(0, size - MATROSKA_TAIL_BYTES), size - 1]);
  });

  it("reads the last cluster of a live recording whose sizes are unknown", async () => {
    const info = el(0x1549a966, el(0x2ad7b1, u32(1_000_000)));
    const open = [...idBytes(0x1f43b675), 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, ...el(0xe7, u32(90_000)), ...simpleBlock(500)];
    const { read, size } = reader([...header, ...idBytes(0x18538067), 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, ...info, ...open]);

    expect(await matroskaLengthS(read, size)).toBe(90.5);
  });

  it("is null for a file that is not Matroska, or says no time at all", async () => {
    expect(await matroskaLengthS(reader([1, 2, 3, 4, 5, 6, 7, 8]).read, 8)).toBeNull();
    const bare = reader([...header, ...segment(el(0x1549a966, el(0x2ad7b1, u32(1_000_000))), jackal)]);
    expect(await matroskaLengthS(bare.read, bare.size)).toBeNull();
    expect(await matroskaLengthS(reader([]).read, 0)).toBeNull();
  });
});
