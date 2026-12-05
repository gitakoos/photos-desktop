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

import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CHUNK_BYTES, TAIL_BYTES, declaredClipLength, fileHasMotionClip, findMotionClip, mayHoldMotionClip } from "./motionPhoto.ts";

const reads = vi.hoisted(() => ({ total: 0, largest: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const readSync = (fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
    const n = fs.readSync(fd, buffer, offset, length, position);
    reads.total += n;
    reads.largest = Math.max(reads.largest, length);
    return n;
  };
  return { ...fs, default: { ...fs, readSync }, readSync };
});

const latin1 = (text: string) => Buffer.from(text, "latin1");

const u16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v);
  return b;
};

const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  return b;
};

const u32le = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return b;
};

/** The head of an MP4 clip: an `ftyp` box, then bytes that are not a box. */
const MP4 = Buffer.concat([u32(0x18), latin1("ftypisom"), Buffer.alloc(4), latin1("isommp41"), latin1("moov-and-the-rest-of-the-clip")]);

/** A whole MP4 written the way a phone's recorder does it, closing with its `moov` box. */
const MOOV_LAST_MP4 = Buffer.concat([
  u32(0x18),
  latin1("ftypmp42"),
  Buffer.alloc(4),
  latin1("isommp42"),
  box("mdat", Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 7) & 0xff))),
  box("moov", latin1("mvhd-trak-trak-udta")),
]);

const SCAN = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 0x11, 0x22, 0xff, 0xd9]);

/** Junk bytes that are no box: a size field and a type that is not printable. */
const JUNK = Buffer.from([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4]);

/** A JPEG whose APP1 carries `xmp`, with `tail` appended after the picture. */
function jpeg(xmp: string | null, tail: Buffer): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  if (xmp !== null) {
    const body = Buffer.concat([latin1("http://ns.adobe.com/xap/1.0/\0"), latin1(xmp)]);
    parts.push(Buffer.from([0xff, 0xe1]), u16(body.length + 2), body);
  }
  parts.push(SCAN, tail);
  return Buffer.concat(parts);
}

const packet = (inner: string) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF>${inner}</rdf:RDF></x:xmpmeta>`;

const FLAG_XMP = packet(`<rdf:Description GCamera:MotionPhoto="1"/>`);

/** An ISO box of `type` around `body`. */
function box(type: string, body: Buffer): Buffer {
  return Buffer.concat([u32(body.length + 8), latin1(type), body]);
}

/** A box with the 64-bit size form. */
function largeBox(type: string, body: Buffer): Buffer {
  return Buffer.concat([u32(1), latin1(type), u32(0), u32(body.length + 16), body]);
}

/** A HEIF file of `major` brand made of `boxes` after its `ftyp`. */
function heif(major: string, boxes: Buffer[], compatible = "mif1"): Buffer {
  return Buffer.concat([box("ftyp", latin1(`${major}\0\0\0\0${compatible}`)), ...boxes]);
}

const meta = (xmp = "") => box("meta", latin1(`iinf-iloc-iprp${xmp}`));

/** A HEIF whose XMP item sits in its `mdat` box, placed there by the `iinf` and `iloc` boxes of its `meta` box, followed by `tail`. */
function heifWithXmpItem(xmp: string, tail: Buffer): Buffer {
  const ftyp = box("ftyp", latin1("heic\0\0\0\0mif1"));
  const infe = box("infe", Buffer.concat([Buffer.from([2, 0, 0, 0]), u16(7), u16(0), latin1("mime"), latin1("XMP\0"), latin1("application/rdf+xml\0")]));
  const iinf = box("iinf", Buffer.concat([Buffer.from([0, 0, 0, 0]), u16(1), infe]));
  const xmpBytes = latin1(xmp);
  const iloc = (offset: number) =>
    box("iloc", Buffer.concat([Buffer.from([0, 0, 0, 0, 0x44, 0x00]), u16(1), u16(7), u16(0), u16(1), u32(offset), u32(xmpBytes.length)]));
  const metaBox = (offset: number) => box("meta", Buffer.concat([Buffer.from([0, 0, 0, 0]), box("hdlr", Buffer.alloc(24)), iinf, iloc(offset)]));
  const xmpAt = ftyp.length + metaBox(0).length + 8 + 16;
  const mdatBox = box("mdat", Buffer.concat([latin1("hevc-tiles-here!"), xmpBytes, Buffer.alloc(32)]));
  return Buffer.concat([ftyp, metaBox(xmpAt), mdatBox, tail]);
}

/** Image data that happens to hold the bytes of an MP4 box header. */
const mdat = () => box("mdat", Buffer.concat([latin1("hevc-tiles"), MP4.subarray(0, 24), Buffer.alloc(16)]));

/** A Samsung SEF record: its type, the length of its name, the name, then `data`. */
function sefRecord(name: string, data: Buffer, type = 0x0a30): Buffer {
  return Buffer.concat([Buffer.from([0, 0, type & 0xff, type >>> 8]), u32le(name.length), latin1(name), data]);
}

/** A Samsung SEF trailer: the records, the `SEFH` directory indexing each by its distance back from it, then the footer. */
function sef(...records: Buffer[]): Buffer {
  const body = Buffer.concat(records);
  const entries: Buffer[] = [];
  let at = 0;
  for (const record of records) {
    entries.push(record.subarray(0, 4), u32le(body.length - at), u32le(record.length));
    at += record.length;
  }
  const dir = Buffer.concat([latin1("SEFH"), u32le(101), u32le(records.length), ...entries]);
  return Buffer.concat([body, dir, u32le(dir.length), latin1("SEFT")]);
}

/** The `MotionPhoto_Data` record of a Samsung HEIC: `mpv2`, then the clip's offset and size. */
const clipPointer = (offset: number, size: number) => sefRecord("MotionPhoto_Data", Buffer.concat([latin1("mpv2"), u32(offset), u32(size)]));

/** A Samsung `sefd` box whose `MotionPhoto_Data` record gives the clip's offset and size. */
const sefd = (offset: number, size: number) =>
  box("sefd", sef(sefRecord("Image_UTC_Data", latin1("1700000000000"), 0x0a01), clipPointer(offset, size)));

/** The trailer an older Samsung JPEG appends after its picture: the clip inside a SEF record. */
const samsungJpegTail = (clip: Buffer) =>
  sef(sefRecord("MotionPhoto_Data", clip), sefRecord("MotionPhoto_Version", latin1("mpv2"), 0x0a31));

const motionXmp = (length: number) =>
  packet(
    `<rdf:Description Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1"/>` +
      `<Container:Item Item:Mime="image/heic" Item:Semantic="Primary" Item:Length="0" Item:Padding="8"/>` +
      `<Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${length}"/>`,
  );

const MiB = 1024 * 1024;

describe("findMotionClip in a JPEG", () => {
  it("finds the clip a Motion Photo container names", () => {
    const xmp = packet(
      `<Container:Directory><rdf:Seq>` +
        `<rdf:li><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Length="0"/></rdf:li>` +
        `<rdf:li><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${MP4.length}"/></rdf:li>` +
        `</rdf:Seq></Container:Directory>`,
    );
    const file = jpeg(xmp, MP4);
    const clip = findMotionClip(file);
    expect(clip).toEqual({ start: file.length - MP4.length, end: file.length });
    expect(file.subarray(clip!.start, clip!.end).equals(MP4)).toBe(true);
  });

  it("reads the container attributes in either order", () => {
    const xmp = packet(`<Container:Item Item:Length="${MP4.length}" Item:Mime="video/mp4" Item:Semantic="MotionPhoto"/>`);
    expect(findMotionClip(jpeg(xmp, MP4))).not.toBeNull();
  });

  it("finds the clip a MicroVideo offset names", () => {
    const xmp = packet(`<rdf:Description GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${MP4.length}"/>`);
    const file = jpeg(xmp, MP4);
    expect(findMotionClip(file)?.start).toBe(file.length - MP4.length);
  });

  it("falls back to the first MP4 box when the XMP flags a motion photo without a length", () => {
    const file = jpeg(FLAG_XMP, MP4);
    const clip = findMotionClip(file);
    expect(file.subarray(clip!.start, clip!.end).equals(MP4)).toBe(true);
  });

  it("reads a Motion Photo container written as elements", () => {
    const xmp = packet(
      `<rdf:Description><GCamera:MotionPhoto>1</GCamera:MotionPhoto><Container:Directory><rdf:Seq>` +
        `<rdf:li rdf:parseType="Resource"><Container:Item rdf:parseType="Resource">` +
        `<Item:Mime>image/jpeg</Item:Mime><Item:Semantic>Primary</Item:Semantic><Item:Length>0</Item:Length></Container:Item></rdf:li>` +
        `<rdf:li rdf:parseType="Resource"><Container:Item rdf:parseType="Resource">` +
        `<Item:Mime>video/mp4</Item:Mime><Item:Semantic>MotionPhoto</Item:Semantic><Item:Length>${MP4.length}</Item:Length></Container:Item></rdf:li>` +
        `</rdf:Seq></Container:Directory></rdf:Description>`,
    );
    const file = jpeg(xmp, MP4);
    expect(declaredClipLength(file)).toBe(MP4.length);
    expect(findMotionClip(file)).toEqual({ start: file.length - MP4.length, end: file.length });
  });

  it("reads a MicroVideo offset written as elements", () => {
    const xmp = packet(
      `<rdf:Description><GCamera:MicroVideo>1</GCamera:MicroVideo><GCamera:MicroVideoOffset>${MP4.length}</GCamera:MicroVideoOffset></rdf:Description>`,
    );
    const file = jpeg(xmp, MP4);
    expect(findMotionClip(file)?.start).toBe(file.length - MP4.length);
  });

  it("falls back to the first MP4 box when an element flags a motion photo without a length", () => {
    const file = jpeg(packet(`<rdf:Description><GCamera:MotionPhoto>1</GCamera:MotionPhoto></rdf:Description>`), Buffer.concat([JUNK, MP4]));
    expect(findMotionClip(file)).toEqual({ start: file.length - MP4.length, end: file.length });
  });

  it("does not take a version number for the motion flag", () => {
    const xmp = packet(`<rdf:Description Camera:MotionPhotoVersion="1"/><Camera:MotionPhotoVersion>1</Camera:MotionPhotoVersion>`);
    expect(findMotionClip(jpeg(xmp, MP4))).toBeNull();
  });

  it("finds the clip of a JPEG whose XMP length counts up to a vendor trailer", () => {
    const xmp = packet(`<Container:Item Item:Semantic="MotionPhoto" Item:Length="${MP4.length}"/>`);
    const file = jpeg(xmp, Buffer.concat([MP4, latin1(`{"watermark":1}`), latin1("jxrs"), Buffer.from([24, 0, 0, 0])]));
    expect(findMotionClip(file)?.start).toBe(jpeg(xmp, Buffer.alloc(0)).length);
  });

  it("finds the clip of an older Samsung JPEG from its SEF trailer alone", () => {
    const bare = jpeg(null, Buffer.alloc(0));
    const start = bare.length + 8 + "MotionPhoto_Data".length;
    expect(findMotionClip(Buffer.concat([bare, samsungJpegTail(MP4)]))).toEqual({ start, end: start + MP4.length });
  });

  it("finds the clip of a newer Samsung JPEG whose XMP length leaves out its SEF trailer", () => {
    const xmp = packet(`<Container:Item Item:Semantic="MotionPhoto" Item:Length="${MP4.length}"/>`);
    const bare = jpeg(xmp, Buffer.alloc(0));
    const start = bare.length + 8 + "MotionPhoto_Data".length;
    expect(findMotionClip(Buffer.concat([bare, samsungJpegTail(MP4)]))).toEqual({ start, end: start + MP4.length });
  });

  it("finds a clip appended with no metadata when its moov box ends the file", () => {
    const bare = jpeg(null, Buffer.alloc(0));
    const file = Buffer.concat([bare, latin1("ctrace\0\0"), MOOV_LAST_MP4]);
    expect(findMotionClip(file)).toEqual({ start: bare.length + 8, end: file.length });
  });

  it("finds nothing in a JPEG whose appended bytes nothing points at", () => {
    expect(findMotionClip(jpeg(null, MP4))).toBeNull();
  });

  it("finds nothing in a Samsung JPEG whose trailer holds no clip", () => {
    expect(findMotionClip(jpeg(null, sef(sefRecord("Image_UTC_Data", latin1("1700000000000"), 0x0a01))))).toBeNull();
  });

  it("falls back when the declared length points at no MP4", () => {
    const file = jpeg(packet(`<rdf:Description GCamera:MicroVideoOffset="7"/>`), MP4);
    const clip = findMotionClip(file);
    expect(file.subarray(clip!.start, clip!.end).equals(MP4)).toBe(true);
  });

  it("finds nothing in a plain JPEG", () => {
    expect(findMotionClip(jpeg(packet(`<rdf:Description/>`), Buffer.alloc(0)))).toBeNull();
  });

  it("finds nothing when the JPEG flag says motion photo but the clip was trimmed off", () => {
    const xmp = packet(`<rdf:Description GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${MP4.length}"/>`);
    expect(findMotionClip(jpeg(xmp, Buffer.alloc(0)))).toBeNull();
  });

  it("finds nothing in a file that is not a JPEG or a HEIF", () => {
    expect(findMotionClip(Buffer.concat([latin1("not a jpeg at all"), MP4]))).toBeNull();
    expect(findMotionClip(Buffer.alloc(0))).toBeNull();
  });

  it("ignores a ftyp whose box size is not an MP4 header", () => {
    const fake = Buffer.concat([Buffer.from([0, 0, 0xff, 0xff]), latin1("ftypisom"), Buffer.alloc(32)]);
    expect(findMotionClip(jpeg(FLAG_XMP, fake))).toBeNull();
  });

  it("takes a declared length too long for a number as no clip", () => {
    const xmp = packet(`<Container:Item Item:Semantic="MotionPhoto" Item:Length="99999999999999999999999"/>`);
    expect(declaredClipLength(jpeg(xmp, Buffer.alloc(0)))).toBe(Number.MAX_SAFE_INTEGER);
    expect(findMotionClip(jpeg(xmp, Buffer.alloc(0)))).toBeNull();
  });
});

describe("declaredClipLength", () => {
  it("is null without an XMP packet", () => {
    expect(declaredClipLength(jpeg(null, MP4))).toBeNull();
  });

  it("prefers the container item over the legacy offset", () => {
    const xmp = packet(`<rdf:Description GCamera:MicroVideoOffset="99"/><Container:Item Item:Semantic="MotionPhoto" Item:Length="42"/>`);
    expect(declaredClipLength(jpeg(xmp, MP4))).toBe(42);
  });

  it("looks for a JPEG's XMP only in its first 512 KiB", () => {
    const xmp = packet(`<rdf:Description GCamera:MicroVideoOffset="${MP4.length}"/>`);
    const pad = Buffer.alloc(512 * 1024 - 15);
    expect(declaredClipLength(jpeg(null, Buffer.concat([pad, latin1(xmp), MP4])))).toBeNull();
  });

  it("finds an XMP opening split across two pieces", () => {
    const xmp = latin1(packet(`<rdf:Description GCamera:MicroVideoOffset="${MP4.length}"/>`));
    const bare = jpeg(null, Buffer.alloc(0));
    const pad = Buffer.alloc(CHUNK_BYTES - 5 - bare.length);
    expect(declaredClipLength(Buffer.concat([bare, pad, xmp, MP4]))).toBe(MP4.length);
  });
});

describe("findMotionClip in a HEIF", () => {
  it("finds the clip in the mpvd box the Motion Photo format puts last", () => {
    const head = heif("heic", [meta(motionXmp(MP4.length)), mdat()]);
    const file = Buffer.concat([head, box("mpvd", MP4)]);
    expect(findMotionClip(file)).toEqual({ start: head.length + 8, end: file.length });
  });

  it("ends the clip at the mpvd box when a Samsung sefd box follows it", () => {
    const head = heif("heic", [meta(), mdat()]);
    const start = head.length + 8;
    const file = Buffer.concat([head, box("mpvd", MP4), sefd(start, MP4.length)]);
    const clip = findMotionClip(file);
    expect(clip).toEqual({ start, end: start + MP4.length });
    expect(file.subarray(clip!.start, clip!.end).equals(MP4)).toBe(true);
  });

  it("finds the clip when the sefd box sits inside the mpvd box", () => {
    const head = heif("heic", [meta(), mdat()]);
    const file = Buffer.concat([head, box("mpvd", Buffer.concat([MP4, sefd(head.length + 8, MP4.length)]))]);
    expect(findMotionClip(file)?.start).toBe(head.length + 8);
  });

  it("walks past image data written with a 64-bit box size", () => {
    const head = heif("heic", [meta(), largeBox("mdat", Buffer.alloc(64))]);
    expect(findMotionClip(Buffer.concat([head, box("mpvd", MP4)]))?.start).toBe(head.length + 8);
  });

  it("reads an AVIF and a file naming HEIF only among its compatible brands", () => {
    expect(findMotionClip(heif("avif", [meta(), mdat(), box("mpvd", MP4)]))).not.toBeNull();
    expect(findMotionClip(heif("abcd", [meta(), mdat(), box("mpvd", MP4)], "msf1"))).not.toBeNull();
  });

  it("finds an MP4 appended as a box of its own after the image", () => {
    const head = heif("heic", [meta(), mdat()]);
    const file = Buffer.concat([head, MP4]);
    expect(findMotionClip(file)).toEqual({ start: head.length, end: file.length });
  });

  it("finds the clip the Samsung record places when no mpvd box holds it", () => {
    const head = heif("heic", [meta(), mdat()]);
    const start = head.length + JUNK.length;
    const file = Buffer.concat([head, JUNK, MP4, sefd(start, MP4.length)]);
    expect(findMotionClip(file)).toEqual({ start, end: start + MP4.length });
  });

  it("finds the clip the XMP item placed by the meta box gives, with the XMP in the image data", () => {
    const file = heifWithXmpItem(motionXmp(MP4.length), Buffer.concat([JUNK, MP4]));
    expect(findMotionClip(file)).toEqual({ start: file.length - MP4.length, end: file.length });
  });

  it("finds the clip the XMP length places when no box or record holds it", () => {
    const head = heif("heic", [meta(motionXmp(MP4.length)), mdat()]);
    const file = Buffer.concat([head, JUNK, MP4]);
    expect(findMotionClip(file)).toEqual({ start: file.length - MP4.length, end: file.length });
  });

  it("finds nothing in a plain HEIC whose image data holds MP4-like bytes", () => {
    expect(findMotionClip(heif("heic", [meta(), mdat()]))).toBeNull();
  });

  it("finds nothing when the HEIC XMP says motion photo but the clip was stripped", () => {
    expect(findMotionClip(heif("heic", [meta(motionXmp(MP4.length)), mdat()]))).toBeNull();
  });

  it("finds nothing in an mpvd box that holds no MP4", () => {
    expect(findMotionClip(heif("heic", [meta(), mdat(), box("mpvd", Buffer.alloc(40))]))).toBeNull();
  });

  it("finds nothing when the Samsung record points at no MP4", () => {
    const head = heif("heic", [meta(), mdat()]);
    expect(findMotionClip(Buffer.concat([head, sefd(head.length, MP4.length)]))).toBeNull();
  });

  it("finds nothing when the Samsung record points at the image's own ftyp", () => {
    const file = heif("heic", [meta(), mdat()]);
    expect(findMotionClip(Buffer.concat([file, sefd(0, file.length)]))).toBeNull();
  });

  it("finds nothing in a plain MP4 file", () => {
    expect(findMotionClip(Buffer.concat([MP4, box("mdat", Buffer.alloc(32))]))).toBeNull();
  });

  it("finds a HEIF clip whose XMP sits past the first 512 KiB", () => {
    const head = heif("heic", [box("mdat", Buffer.alloc(600 * 1024)), meta(motionXmp(MP4.length))]);
    const file = Buffer.concat([head, JUNK, MP4]);
    expect(findMotionClip(file)?.start).toBe(file.length - MP4.length);
  });
});

describe("mayHoldMotionClip", () => {
  it("is true only for a JPEG, HEIC, HEIF or AVIF", () => {
    for (const type of ["image/jpeg", "IMAGE/HEIC", "image/heif", "image/heic-sequence", "image/heif-sequence", "image/avif"]) {
      expect(mayHoldMotionClip(type)).toBe(true);
    }
    for (const type of ["image/png", "image/webp", "video/mp4", "image/x-adobe-dng", ""]) {
      expect(mayHoldMotionClip(type)).toBe(false);
    }
  });
});

describe("fileHasMotionClip", () => {
  const dir = mkdtempSync(join(tmpdir(), "pfp-motion-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  beforeEach(() => {
    reads.total = 0;
    reads.largest = 0;
  });

  async function written(name: string, bytes: Buffer): Promise<string> {
    const path = join(dir, name);
    await writeFile(path, bytes);
    return path;
  }

  it("is true for a JPEG with a clip and false for a plain one or another type", async () => {
    const motion = await written("motion.jpg", jpeg(FLAG_XMP, MP4));
    const samsung = await written("samsung.jpg", Buffer.concat([jpeg(null, Buffer.alloc(0)), samsungJpegTail(MP4)]));
    const plain = await written("plain.jpg", jpeg(null, Buffer.alloc(0)));
    expect(await fileHasMotionClip(motion, "image/jpeg")).toBe(true);
    expect(await fileHasMotionClip(samsung, "image/jpeg")).toBe(true);
    expect(await fileHasMotionClip(plain, "image/jpeg")).toBe(false);
    expect(await fileHasMotionClip(motion, "image/png")).toBe(false);
    expect(await fileHasMotionClip(join(dir, "missing.jpg"), "image/jpeg")).toBe(false);
  });

  it("is true for a HEIC or AVIF with a clip and false for a plain HEIC", async () => {
    const motion = await written("motion.heic", heif("heic", [meta(), mdat(), box("mpvd", MP4)]));
    const avif = await written("motion.avif", heif("avif", [meta(), mdat(), box("mpvd", MP4)]));
    const plain = await written("plain.heic", heif("heic", [meta(), mdat()]));
    expect(await fileHasMotionClip(motion, "image/heic")).toBe(true);
    expect(await fileHasMotionClip(motion, "image/heif")).toBe(true);
    expect(await fileHasMotionClip(avif, "image/avif")).toBe(true);
    expect(await fileHasMotionClip(plain, "image/heic")).toBe(false);
  });

  it("finds an mpvd box after many megabytes of image data without reading them", async () => {
    const path = await written("big-motion.heic", heif("heic", [meta(), box("mdat", Buffer.alloc(3 * MiB)), box("mpvd", MP4)]));
    expect(await fileHasMotionClip(path, "image/heic")).toBe(true);
    expect(reads.total).toBeLessThanOrEqual(4 * 1024);
  });

  it("decides a plain HEIC of several megabytes from its box headers and its tail", async () => {
    const path = await written("big-plain.heic", heif("heic", [meta(), box("mdat", Buffer.alloc(3 * MiB))]));
    expect(await fileHasMotionClip(path, "image/heic")).toBe(false);
    expect(reads.total).toBeLessThanOrEqual(4 * 1024);
  });

  it("decides a plain JPEG of several megabytes from its head and its tail", async () => {
    const path = await written("big-plain.jpg", jpeg(null, Buffer.alloc(3 * MiB)));
    expect(await fileHasMotionClip(path, "image/jpeg")).toBe(false);
    expect(reads.largest).toBeLessThanOrEqual(TAIL_BYTES);
    expect(reads.total).toBeLessThanOrEqual(512 * 1024 + TAIL_BYTES + 1024);
  });

  it("decides an older Samsung JPEG of several megabytes from its head and its tail", async () => {
    const path = await written("big-samsung.jpg", Buffer.concat([jpeg(null, Buffer.alloc(3 * MiB)), samsungJpegTail(MP4)]));
    expect(await fileHasMotionClip(path, "image/jpeg")).toBe(true);
    expect(reads.total).toBeLessThanOrEqual(512 * 1024 + 1024);
  });

  it("reads a JPEG through only when its XMP says a clip is there", async () => {
    const path = await written("big-flagged.jpg", jpeg(FLAG_XMP, Buffer.alloc(3 * MiB)));
    expect(await fileHasMotionClip(path, "image/jpeg")).toBe(false);
    expect(reads.total).toBeGreaterThanOrEqual(3 * MiB);
  });

  it("finds a JPEG clip whose ftyp is split across two pieces", async () => {
    const bare = jpeg(FLAG_XMP, Buffer.alloc(0));
    const boxStart = CHUNK_BYTES - 2;
    const path = await written("split.jpg", Buffer.concat([bare, Buffer.alloc(boxStart - bare.length), MP4]));
    expect(await fileHasMotionClip(path, "image/jpeg")).toBe(true);
    expect(findMotionClip(Buffer.concat([bare, Buffer.alloc(boxStart - bare.length), MP4]))?.start).toBe(boxStart);
  });
});
