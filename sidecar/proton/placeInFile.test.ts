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
import sharp from "sharp";

import { crc32 } from "./embedDate.ts";
import { embedGps, gpsTiff } from "./embedGps.ts";
import { bufferSource, geoInImage } from "./filePlace.ts";
import { placeInFile } from "./placeInFile.ts";
import { videoTagsIn } from "./videoTags.ts";

const BUDAPEST = { lat: 47.497913, lon: 19.040236 };
const LISBON = { lat: 38.7223, lon: -9.1393 };
/** Budapest's degrees and minutes as the EXIF rationals 47/1 and 29/1, big-endian. */
const BUDAPEST_DEGREES = Buffer.from([0, 0, 0, 47, 0, 0, 0, 1, 0, 0, 0, 29, 0, 0, 0, 1]);
const SOI = Buffer.from([0xff, 0xd8]);
const SCAN = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 0x11, 0x22, 0x33, 0x44, 0xff, 0xd9]);
const XMP_WITH_PLACE =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="47,29.8748N" exif:GPSLongitude="19,2.4142E"/>' +
  "</rdf:RDF></x:xmpmeta>";

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n, 0);
  return b;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
}

function box(type: string, ...body: Buffer[]): Buffer {
  const content = Buffer.concat(body);
  return Buffer.concat([u32(8 + content.length), Buffer.from(type, "latin1"), content]);
}

function fullBox(type: string, version: number, ...body: Buffer[]): Buffer {
  return box(type, Buffer.from([version, 0, 0, 0]), ...body);
}

/** A JPEG whose EXIF records `place`. */
function jpegAt(place: { lat: number; lon: number }): Buffer {
  return embedGps(Buffer.concat([SOI, SCAN]), place)!;
}

const DJI_XMP =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:drone-dji="http://www.dji.com/drone-dji/1.0/" drone-dji:GpsLatitude="47.497913" drone-dji:GpsLongitude="19.040236" drone-dji:FlightYawDegree="+12.5"/>' +
  "</rdf:RDF></x:xmpmeta>";

/** A JPEG whose XMP records a place, and no EXIF. */
function jpegWithXmpPlace(xml = XMP_WITH_PLACE): Buffer {
  const body = Buffer.concat([Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1"), Buffer.from(xml, "utf8")]);
  return Buffer.concat([SOI, Buffer.from([0xff, 0xe1]), u16(body.length + 2), body, SCAN]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  return Buffer.concat([u32(data.length), typed, u32(crc32(typed))]);
}

async function plainPng(): Promise<Buffer> {
  return sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } }).png().toBuffer();
}

/** A PNG whose eXIf chunk records Budapest. */
async function pngAtBudapest(): Promise<Buffer> {
  const exif = { IFD3: { GPSLatitudeRef: "N", GPSLatitude: "47/1 29/1 52/1", GPSLongitudeRef: "E", GPSLongitude: "19/1 2/1 24/1" } };
  return sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } }).withExif(exif).png().toBuffer();
}

/** A PNG whose XMP text chunk records a place, put right after its header. */
async function pngWithXmpPlace(): Promise<Buffer> {
  const png = await plainPng();
  const afterHeader = 8 + 12 + png.readUInt32BE(8);
  const xmp = pngChunk("iTXt", Buffer.concat([Buffer.from("XML:com.adobe.xmp", "latin1"), Buffer.alloc(5), Buffer.from(XMP_WITH_PLACE, "utf8")]));
  return Buffer.concat([png.subarray(0, afterHeader), xmp, png.subarray(afterHeader)]);
}

const GIF = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.from([1, 0, 1, 0, 0, 0, 0, 0x3b])]);

/** An Android phone's place: `©xyz` in `moov > udta`. */
function androidPlace(text: string): Buffer {
  return box("udta", box("©xyz", u16(Buffer.byteLength(text, "utf8")), u16(0), Buffer.from(text, "utf8")));
}

/** An iPhone's place: QuickTime keys in `moov > meta`. */
function iphonePlace(iso6709: string): Buffer {
  const hdlr = box("hdlr", u32(0), u32(0), Buffer.from("mdta", "latin1"), Buffer.alloc(13));
  const keys = box(
    "keys",
    u32(0),
    u32(2),
    box("mdta", Buffer.from("com.apple.quicktime.make", "utf8")),
    box("mdta", Buffer.from("com.apple.quicktime.location.ISO6709", "utf8")),
  );
  const make = box(String.fromCharCode(0, 0, 0, 1), box("data", u32(1), u32(0), Buffer.from("Apple", "utf8")));
  const place = box(String.fromCharCode(0, 0, 0, 2), box("data", u32(1), u32(0), Buffer.from(iso6709, "utf8")));
  return box("meta", hdlr, keys, box("ilst", make, place));
}

function movie(...tags: Buffer[]): Buffer {
  const ftyp = box("ftyp", Buffer.from("mp42", "latin1"), u32(0));
  return Buffer.concat([ftyp, box("mdat", Buffer.alloc(64, 7)), box("moov", box("mvhd", Buffer.alloc(100, 1)), box("trak", box("tkhd", Buffer.alloc(40, 2))), ...tags)]);
}

/** A box with a 64-bit size. */
function largeBox(type: string, ...body: Buffer[]): Buffer {
  const content = Buffer.concat(body);
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(16 + content.length), 0);
  return Buffer.concat([u32(1), Buffer.from(type, "latin1"), size, content]);
}

/** A track whose samples are in `format`. */
function track(format: Buffer): Buffer {
  return box("trak", box("tkhd", Buffer.alloc(40, 2)), box("mdia", box("minf", box("stbl", fullBox("stsd", 0, u32(1), format)))));
}

/** An ffmpeg-style place: `©xyz` in an `ilst` under `udta > meta` with an `mdir` handler. */
function mdirPlace(text: string): Buffer {
  const hdlr = fullBox("hdlr", 0, u32(0), Buffer.from("mdir", "latin1"), Buffer.alloc(13));
  return box("udta", fullBox("meta", 0, hdlr, box("ilst", box("©xyz", box("data", u32(1), u32(0), Buffer.from(text, "utf8"))))));
}

/** The payload of a file's media data box. */
function mdatOf(buf: Buffer): Buffer {
  const at = buf.indexOf("mdat") - 4;
  return buf.subarray(at + 8, at + buf.readUInt32BE(at));
}

/** The types of the boxes at the top of an ISO file, or null when they do not end exactly at its end. */
function topLevelTypes(buf: Buffer): string[] | null {
  const types: string[] = [];
  let at = 0;
  while (at + 8 <= buf.length) {
    const size = buf.readUInt32BE(at);
    if (size < 8) return null;
    types.push(buf.toString("latin1", at + 4, at + 8));
    at += size;
  }
  return at === buf.length ? types : null;
}

/** Budapest's GPS as a little-endian TIFF block. */
function littleEndianGpsTiff(): Buffer {
  const b = Buffer.alloc(128);
  b.write("II*\0", 0, "latin1");
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(1, 8);
  b.writeUInt16LE(0x8825, 10);
  b.writeUInt16LE(4, 12);
  b.writeUInt32LE(1, 14);
  b.writeUInt32LE(26, 18);
  b.writeUInt16LE(4, 26);
  const entry = (i: number, tag: number, type: number, value: (o: number) => void) => {
    const o = 28 + i * 12;
    b.writeUInt16LE(tag, o);
    b.writeUInt16LE(type, o + 2);
    b.writeUInt32LE(type === 2 ? 2 : 3, o + 4);
    value(o + 8);
  };
  entry(0, 1, 2, (o) => b.write("N\0", o, "latin1"));
  entry(1, 2, 5, (o) => b.writeUInt32LE(80, o));
  entry(2, 3, 2, (o) => b.write("E\0", o, "latin1"));
  entry(3, 4, 5, (o) => b.writeUInt32LE(104, o));
  [47, 1, 29, 1, 5293, 100, 19, 1, 2, 1, 2485, 100].forEach((v, i) => b.writeUInt32LE(v, 80 + i * 4));
  return b;
}

/** A 3GPP place: a `loci` box in `moov > udta`. */
const LOCI = box("udta", box("loci", u32(0), u16(0x15c7), Buffer.from("Home\0", "latin1"), Buffer.alloc(13, 9)));

/** A HEIC with one EXIF item holding `tiff`, in the media data or in the meta box's own `idat`. */
function heicWithExif(tiff: Buffer, opts: { inIdat?: boolean; pieces?: boolean } = {}): Buffer {
  const item = Buffer.concat([u32(6), Buffer.from("Exif\0\0", "latin1"), tiff]);
  const ftyp = box("ftyp", Buffer.from("heic", "latin1"), u32(0), Buffer.from("mif1heic", "latin1"));
  const hdlr = fullBox("hdlr", 0, u32(0), Buffer.from("pict", "latin1"), Buffer.alloc(13));
  const iinf = fullBox("iinf", 0, u16(1), fullBox("infe", 2, u16(1), u16(0), Buffer.from("Exif\0", "latin1")));
  if (opts.inIdat) {
    const iloc = fullBox("iloc", 1, Buffer.from([0x44, 0x00]), u16(1), u16(1), u16(1), u16(0), u16(1), u32(0), u32(item.length));
    return Buffer.concat([ftyp, fullBox("meta", 0, hdlr, iinf, iloc, box("idat", item))]);
  }
  const extents = (at: number) =>
    opts.pieces ? [u16(2), u32(at), u32(8), u32(at + 8), u32(item.length - 8)] : [u16(1), u32(at), u32(item.length)];
  const metaFor = (at: number) => fullBox("meta", 0, hdlr, iinf, fullBox("iloc", 0, Buffer.from([0x44, 0x00]), u16(1), u16(1), u16(0), ...extents(at)));
  const at = ftyp.length + metaFor(0).length + 8;
  return Buffer.concat([ftyp, metaFor(at), box("mdat", item)]);
}

/** A JPEG holding only an EXIF block with Budapest's GPS, as a camera writes a second picture. */
function jpegWithExifOnly(): Buffer {
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), gpsTiff(null, BUDAPEST)!]);
  return Buffer.concat([SOI, Buffer.from([0xff, 0xe1]), u16(body.length + 2), body, SCAN]);
}

/** A multi-picture JPEG: the first picture with Budapest in its EXIF and an MPF index, then `second`. */
function mpo(second: Buffer): Buffer {
  const index = (offset: number) =>
    Buffer.concat([
      Buffer.from("MPF\0MM\0*", "latin1"),
      u32(8),
      u16(1),
      u16(0xb002),
      u16(7),
      u32(32),
      u32(26),
      u32(0),
      Buffer.concat([u32(0x030000), u32(0), u32(0), u32(0)]),
      Buffer.concat([u32(0), u32(second.length), u32(offset), u32(0)]),
    ]);
  const first = (offset: number) => {
    const body = index(offset);
    return embedGps(Buffer.concat([SOI, Buffer.from([0xff, 0xe2]), u16(body.length + 2), body, SCAN]), BUDAPEST)!;
  };
  const draft = first(0);
  return Buffer.concat([first(draft.length - (draft.indexOf("MPF\0") + 4)), second]);
}

/** Where the second picture of a multi-picture JPEG starts, by its MPF index. */
function secondPictureAt(buf: Buffer): number {
  const base = buf.indexOf("MPF\0") + 4;
  return base + buf.readUInt32BE(base + 26 + 16 + 8);
}

describe("a JPEG's own place", () => {
  it("is taken out whole, its old coordinates erased from the file", async () => {
    const out = placeInFile(jpegAt(BUDAPEST), null)!;
    expect(out.how).toBe("gps-out");
    expect(await geoInImage(out.bytes)).toBeNull();
    expect(out.bytes.includes(BUDAPEST_DEGREES)).toBe(false);
    expect(out.bytes.includes("47.497913")).toBe(false);
  });

  it("is replaced by a new place, the old one erased", async () => {
    const out = placeInFile(jpegAt(BUDAPEST), LISBON)!;
    expect(out.how).toBe("gps-set");
    const geo = await geoInImage(out.bytes);
    expect(geo![0]).toBeCloseTo(38.7223, 4);
    expect(geo![1]).toBeCloseTo(-9.1393, 4);
    expect(out.bytes.includes(BUDAPEST_DEGREES)).toBe(false);
    expect(out.bytes.includes("47.497913")).toBe(false);
  });

  it("is taken out of its XMP as well", () => {
    const out = placeInFile(jpegWithXmpPlace(), null)!;
    expect(out.bytes.includes("GPSLatitude")).toBe(false);
    expect(out.bytes.includes("GPSLongitude")).toBe(false);
  });

  it("is taken out of XMP in a namespace other than EXIF's", () => {
    const out = placeInFile(jpegWithXmpPlace(DJI_XMP), null)!;
    expect(out.bytes.includes("GpsLatitude")).toBe(false);
    expect(out.bytes.includes("47.497913")).toBe(false);
    expect(out.bytes.includes("FlightYawDegree")).toBe(true);
  });

  it("is taken out of the second picture of a multi-picture file, whose index still finds it", async () => {
    const second = jpegWithExifOnly();
    const out = placeInFile(mpo(second), null)!;
    expect(out.bytes.includes(BUDAPEST_DEGREES)).toBe(false);
    const at = secondPictureAt(out.bytes);
    expect(out.bytes.subarray(at, at + 2).equals(SOI)).toBe(true);
    expect(out.bytes.length - at).toBe(second.length);
    expect(await geoInImage(out.bytes.subarray(at))).toBeNull();
  });

  it("is taken out of the movie of a motion photo, which keeps its size and frames", async () => {
    const clip = movie(androidPlace("+47.4979+019.0402/"));
    const out = placeInFile(Buffer.concat([jpegAt(BUDAPEST), clip]), null)!;
    const tail = out.bytes.subarray(out.bytes.length - clip.length);
    expect(out.bytes.includes("+47.4979")).toBe(false);
    expect((await videoTagsIn(bufferSource(tail))).latitude).toBeUndefined();
    expect(mdatOf(tail).equals(mdatOf(clip))).toBe(true);
  });

  it("is taken out of a motion photo's movie kept in a trailer, its keys and location box too", () => {
    const fixed = Buffer.alloc(12);
    fixed.writeInt32BE(Math.round(19.0402 * 65536), 0);
    fixed.writeInt32BE(Math.round(47.4979 * 65536), 4);
    const clip = movie(iphonePlace("+47.4979+019.0402+120.000/"), box("udta", box("loci", u32(0), u16(0x15c7), Buffer.from("Home\0", "utf8"), Buffer.from([0]), fixed)));
    const trailer = Buffer.concat([Buffer.from("MotionPhoto_Data", "latin1"), clip, Buffer.from("SEFH\0\0\0\0SEFT", "latin1")]);
    const out = placeInFile(Buffer.concat([jpegAt(BUDAPEST), trailer]), LISBON)!;
    expect(out.bytes.includes("+47.4979")).toBe(false);
    expect(out.bytes.includes(fixed.subarray(0, 8))).toBe(false);
    expect(out.bytes.subarray(out.bytes.length - 12).toString("latin1")).toBe("SEFH\0\0\0\0SEFT");
  });

  it("refuses a motion photo whose movie records its place frame by frame", () => {
    expect(placeInFile(Buffer.concat([jpegAt(BUDAPEST), movie(track(box("gpmd", Buffer.alloc(8))))]), null)).toBeNull();
  });

  it("keeps the picture data untouched", () => {
    const out = placeInFile(jpegAt(BUDAPEST), LISBON)!;
    expect(out.bytes.subarray(out.bytes.length - SCAN.length).equals(SCAN)).toBe(true);
  });
});

describe("a PNG's own place", () => {
  it("is taken out of its EXIF", async () => {
    const png = await pngAtBudapest();
    expect(await geoInImage(png)).not.toBeNull();
    const out = placeInFile(png, null)!;
    expect(out.how).toBe("gps-out");
    expect(await geoInImage(out.bytes)).toBeNull();
  });

  it("is replaced by a new place in its EXIF", async () => {
    const out = placeInFile(await pngAtBudapest(), LISBON)!;
    expect(out.how).toBe("gps-set");
    const geo = await geoInImage(out.bytes);
    expect(geo![0]).toBeCloseTo(38.7223, 4);
  });

  it("is written into a PNG with no EXIF, which still decodes", async () => {
    const out = placeInFile(await plainPng(), BUDAPEST)!;
    expect((await geoInImage(out.bytes))![0]).toBeCloseTo(47.4979, 4);
    expect((await sharp(out.bytes).metadata()).width).toBe(4);
  });

  it("is taken out of its XMP", async () => {
    const out = placeInFile(await pngWithXmpPlace(), null)!;
    expect(out.bytes.includes("GPSLatitude")).toBe(false);
    expect((await sharp(out.bytes).metadata()).width).toBe(4);
  });
});

describe("a GIF's own place", () => {
  it("has none to take out, so the file stays as it is", () => {
    const out = placeInFile(GIF, BUDAPEST)!;
    expect(out.how).toBe("gps-out");
    expect(out.bytes.equals(GIF)).toBe(true);
  });

  it("refuses a GIF whose XMP records a place it cannot take out", () => {
    expect(placeInFile(Buffer.concat([GIF, Buffer.from(`XMP DataXMP${XMP_WITH_PLACE}`, "utf8")]), null)).toBeNull();
  });

  it("refuses a GIF whose XMP records a place in any namespace", () => {
    expect(placeInFile(Buffer.concat([GIF, Buffer.from(`XMP DataXMP${DJI_XMP}`, "utf8")]), null)).toBeNull();
  });
});

describe("a video's own place", () => {
  it("is taken out of an Android phone's tags, the file the same size", async () => {
    const video = movie(androidPlace("+47.4979+019.0402/"));
    const out = placeInFile(video, null)!;
    expect(out.how).toBe("gps-out");
    expect(out.bytes.length).toBe(video.length);
    expect((await videoTagsIn(bufferSource(out.bytes))).latitude).toBeUndefined();
    expect(out.bytes.includes("+47.4979")).toBe(false);
  });

  it("is taken out of an iPhone's keys, its other tags kept", async () => {
    const video = movie(iphonePlace("+47.4979+019.0402+120.000/"));
    const out = placeInFile(video, null)!;
    expect(out.bytes.length).toBe(video.length);
    const tags = await videoTagsIn(bufferSource(out.bytes));
    expect(tags.latitude).toBeUndefined();
    expect(tags.make).toBe("Apple");
  });

  it("loses its old place for a new one it cannot hold, the frames untouched", async () => {
    const video = movie(androidPlace("+47.4979+019.0402/"));
    const out = placeInFile(video, LISBON)!;
    expect(out.how).toBe("gps-out");
    expect((await videoTagsIn(bufferSource(out.bytes))).latitude).toBeUndefined();
    expect(mdatOf(out.bytes).equals(mdatOf(video))).toBe(true);
  });

  it("is taken out of a movie box with a 64-bit size", () => {
    const video = Buffer.concat([box("ftyp", Buffer.from("mp42", "latin1"), u32(0)), largeBox("moov", box("mvhd", Buffer.alloc(100)), androidPlace("+47.4979+019.0402/"))]);
    const out = placeInFile(video, null)!;
    expect(out.bytes.includes("+47.4979")).toBe(false);
    expect(out.bytes.length).toBe(video.length);
  });

  it("is taken out of an ffmpeg-style tag list", () => {
    const out = placeInFile(movie(mdirPlace("+47.4979+019.0402/")), null)!;
    expect(out.bytes.includes("+47.4979")).toBe(false);
  });

  it("is taken out of a track's own tags", () => {
    const out = placeInFile(movie(box("trak", box("tkhd", Buffer.alloc(40)), androidPlace("+47.4979+019.0402/"))), null)!;
    expect(out.bytes.includes("+47.4979")).toBe(false);
  });

  it("keeps a picture track, which records no place", () => {
    expect(placeInFile(movie(track(box("avc1", Buffer.alloc(78)))), null)).not.toBeNull();
  });

  it("refuses a video with a GoPro or camera-motion track, whose place is in every frame", () => {
    expect(placeInFile(movie(track(box("gpmd", Buffer.alloc(8)))), null)).toBeNull();
    expect(placeInFile(movie(track(box("camm", Buffer.alloc(8)))), null)).toBeNull();
  });

  it("refuses a video with a timed metadata track that names a place", () => {
    const keys = box("keys", box("mdta", Buffer.from("com.apple.quicktime.location.ISO6709", "utf8")));
    expect(placeInFile(movie(track(box("mebx", Buffer.alloc(8), keys))), null)).toBeNull();
  });

  it("refuses a drone video whose subtitles give its position", () => {
    const video = Buffer.concat([movie(track(box("tx3g", Buffer.alloc(38)))), box("mdat", Buffer.from("[latitude: 47.4979] [longitude: 19.0402]"))]);
    expect(placeInFile(video, null)).toBeNull();
  });

  it("is taken out of a 3GPP location box", () => {
    const video = movie(LOCI);
    const out = placeInFile(video, null)!;
    expect(out.bytes.includes("loci")).toBe(false);
    expect(out.bytes.includes("Home")).toBe(false);
    expect(out.bytes.length).toBe(video.length);
  });

  it("takes a real 3GPP location out, so the reader finds none", async () => {
    const fixed = Buffer.alloc(12);
    fixed.writeInt32BE(Math.round(19.0402 * 65536), 0);
    fixed.writeInt32BE(Math.round(47.4979 * 65536), 4);
    const video = movie(box("udta", box("loci", u32(0), u16(0x15c7), Buffer.from("Home\0", "utf8"), Buffer.from([0]), fixed, Buffer.from("earth\0\0", "latin1"))));
    expect((await videoTagsIn(bufferSource(video))).latitude).toBeCloseTo(47.4979, 4);
    const out = placeInFile(video, null)!;
    expect((await videoTagsIn(bufferSource(out.bytes))).latitude).toBeUndefined();
  });

  it("refuses a video whose XMP records a place it cannot take out", () => {
    const xmp = box("uuid", Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex"), Buffer.from(XMP_WITH_PLACE, "utf8"));
    expect(placeInFile(Buffer.concat([movie(), xmp]), null)).toBeNull();
  });

  it("refuses a video whose boxes run past its end", () => {
    const video = movie(androidPlace("+47.4979+019.0402/"));
    expect(placeInFile(video.subarray(0, video.length - 4), null)).toBeNull();
  });
});

describe("a HEIC's own place", () => {
  it("is blanked inside its EXIF item, the file the same size", async () => {
    const tiff = gpsTiff(null, BUDAPEST)!;
    expect(await geoInImage(tiff)).not.toBeNull();
    const heic = heicWithExif(tiff);
    const out = placeInFile(heic, null)!;
    expect(out.how).toBe("gps-out");
    expect(out.bytes.length).toBe(heic.length);
    expect(await geoInImage(out.bytes.subarray(out.bytes.length - tiff.length))).toBeNull();
    expect(out.bytes.includes(BUDAPEST_DEGREES)).toBe(false);
  });

  it("is left a whole file: every box where it was and only the EXIF item's TIFF changed", () => {
    const tiff = gpsTiff(null, BUDAPEST)!;
    const heic = heicWithExif(tiff);
    const out = placeInFile(heic, null)!;
    expect(topLevelTypes(out.bytes)).toEqual(["ftyp", "meta", "mdat"]);
    const tiffAt = heic.length - tiff.length;
    expect(out.bytes.subarray(0, tiffAt).equals(heic.subarray(0, tiffAt))).toBe(true);
    expect(out.bytes.toString("latin1", tiffAt, tiffAt + 4)).toBe("MM\0*");
  });

  it("is blanked in a little-endian EXIF item", async () => {
    const tiff = littleEndianGpsTiff();
    expect(await geoInImage(tiff)).not.toBeNull();
    const out = placeInFile(heicWithExif(tiff), null)!;
    expect(await geoInImage(out.bytes.subarray(out.bytes.length - tiff.length))).toBeNull();
  });

  it("is blanked in an EXIF item kept in the meta box itself", () => {
    const heic = heicWithExif(gpsTiff(null, BUDAPEST)!, { inIdat: true });
    expect(heic.includes(BUDAPEST_DEGREES)).toBe(true);
    const out = placeInFile(heic, LISBON)!;
    expect(out.bytes.length).toBe(heic.length);
    expect(out.bytes.includes(BUDAPEST_DEGREES)).toBe(false);
  });

  it("refuses an EXIF item laid out in pieces", () => {
    expect(placeInFile(heicWithExif(gpsTiff(null, BUDAPEST)!, { pieces: true }), null)).toBeNull();
  });
});

describe("a file of another type", () => {
  it("is refused", () => {
    expect(placeInFile(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"), null)).toBeNull();
  });
});
