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
/* eslint-disable @typescript-eslint/no-explicit-any */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { PhotoTag } from "@protontech/drive-sdk";
import sharp from "sharp";

import { CopyNotHidden, replacing } from "./dateEdit.ts";
import type { EditSaveDeps } from "./editSave.ts";
import { fileRefusal, formatOfHead, photoOfDrop, replaceFromFile, replacementAttributes, uploadFileAs, type FileAs } from "./fileReplace.ts";

const OLD = "vol~old";
const NEW = "vol~new";
const TAKEN = Date.UTC(2021, 5, 4, 10, 30, 0);

type Opts = { albums?: string[]; tags?: number[]; live?: boolean; mediaType?: string; refuseAlbum?: string; trashed?: boolean; notHidden?: boolean };

function fake(opts: Opts = {}) {
  const calls: string[] = [];
  const nodes = new Map<string, any>();
  nodes.set(OLD, {
    uid: OLD,
    name: { ok: true, value: "IMG_1.HEIC" },
    mediaType: opts.mediaType ?? "image/heic",
    ...(opts.trashed ? { trashTime: new Date() } : {}),
    activeRevision: { ok: true, value: { claimedAdditionalMetadata: { Location: { Latitude: 47.5, Longitude: 19 } } } },
    photo: {
      captureTime: new Date(TAKEN),
      tags: opts.tags ?? [],
      albums: (opts.albums ?? []).map((nodeUid) => ({ nodeUid })),
      relatedPhotoNodeUids: opts.live ? ["vol~video"] : [],
    },
  });
  const photos = {
    getNode: async (uid: string) => nodes.get(uid),
    nodes: { access: { notifyNodeChanged: async () => {} } },
    updatePhotos: async function* (updates: any[]) {
      calls.push(`tags:${updates[0].tagsToAdd.join(",")}`);
      nodes.get(updates[0].nodeUid).photo.tags.push(...updates[0].tagsToAdd);
      yield { ok: true, uid: updates[0].nodeUid };
    },
  };
  const sent: FileAs[] = [];
  const upload = async (as: FileAs) => {
    sent.push(as);
    calls.push("upload");
    nodes.set(NEW, {
      uid: NEW,
      mediaType: "image/heic",
      activeRevision: { ok: true, value: { claimedAdditionalMetadata: {} } },
      photo: { captureTime: new Date(as.captureMs), tags: [...as.tags], albums: [], relatedPhotoNodeUids: [] },
    });
    return NEW;
  };
  const deps: EditSaveDeps = {
    photos,
    addToAlbum: async (album, uids) => {
      calls.push(`album:${album}`);
      if (album === opts.refuseAlbum) return uids.map((uid) => ({ uid, ok: false }));
      nodes.get(uids[0]!).photo.albums.push({ nodeUid: album });
      return uids.map((uid) => ({ uid, ok: true }));
    },
    trash: async (uids) => {
      calls.push(`trash:${uids.join(",")}`);
      for (const uid of uids) if (nodes.has(uid)) nodes.get(uid).trashTime = new Date();
      return uids.map((uid) => ({ uid, ok: true }));
    },
    carry: async (from, to) => {
      calls.push(`carry:${from}>${to}`);
    },
    keepHidden: async (from, to) => {
      calls.push(`hidden:${from}>${to}`);
      if (opts.notHidden) throw new CopyNotHidden();
    },
    copyLabels: (from, to) => {
      calls.push(`labels:${from}>${to}`);
    },
    ownVolume: async () => "vol",
    onComputers: async () => false,
    stallMs: 2_000,
  };
  return { deps, calls, nodes, sent, upload };
}

afterEach(() => replacing.clear());

describe("a file saved over a photo", () => {
  it("goes up under the photo's name, date and favourite, marked as its replacement, and takes its place in every album", async () => {
    const { deps, calls, nodes, sent, upload } = fake({ albums: ["a1"], tags: [PhotoTag.Favorites, PhotoTag.Bursts] });

    const done = await replaceFromFile(deps, OLD, "image/heic", upload);

    expect(done).toEqual({ status: "replaced", uid: NEW });
    expect(sent).toEqual([
      {
        name: "IMG_1.HEIC",
        captureMs: TAKEN,
        tags: [PhotoTag.Favorites],
        place: [47.5, 19],
        claimed: { Location: { Latitude: 47.5, Longitude: 19 } },
        replaces: OLD,
      },
    ]);
    expect(nodes.get(NEW).photo.albums.map((a: any) => a.nodeUid)).toEqual(["a1"]);
    expect(calls.slice(-2)).toEqual([`carry:${OLD}>${NEW}`, `trash:${OLD}`]);
    expect(replacing.has(OLD)).toBe(false);
  });

  it("keeps the original untouched when the upload fails", async () => {
    const { deps, calls, nodes } = fake();
    const failing = async () => {
      throw new Error("network down");
    };

    await expect(replaceFromFile(deps, OLD, "image/heic", failing)).rejects.toThrow("network down");

    expect(nodes.get(OLD).trashTime).toBeUndefined();
    expect(calls.some((c) => c.startsWith("trash") || c.startsWith("carry"))).toBe(false);
    expect(replacing.has(OLD)).toBe(false);
  });

  it("keeps the original and the file as a copy in its albums when an album would not take it", async () => {
    const { deps, calls, nodes, upload } = fake({ albums: ["a1"], refuseAlbum: "a1" });

    const done = await replaceFromFile(deps, OLD, "image/heic", upload);

    expect(done).toEqual({ status: "kept", uid: NEW, reason: "album" });
    expect(nodes.get(OLD).trashTime).toBeUndefined();
    expect(calls).toContain(`labels:${OLD}>${NEW}`);
  });

  it("uploads nothing for a Live photo, whose video a still would lose", async () => {
    const { deps, calls, upload } = fake({ live: true });

    expect(await replaceFromFile(deps, OLD, "image/heic", upload)).toEqual({ status: "refused", reason: "live" });
    expect(calls).toEqual([]);
  });

  it("uploads nothing for a motion photo", async () => {
    const { deps, calls, upload } = fake({ tags: [PhotoTag.MotionPhotos] });

    expect(await replaceFromFile(deps, OLD, "image/jpeg", upload)).toEqual({ status: "refused", reason: "live" });
    expect(calls).toEqual([]);
  });

  it("uploads nothing for a video saved over a photo", async () => {
    const { deps, calls, upload } = fake();

    expect(await replaceFromFile(deps, OLD, "video/mp4", upload)).toEqual({ status: "refused", reason: "type" });
    expect(calls).toEqual([]);
  });

  it("keeps a hidden photo and trashes the new copy when the copy could not be kept hidden, to be tried again", async () => {
    const { deps, calls, nodes, upload } = fake({ notHidden: true });

    expect(await replaceFromFile(deps, OLD, "image/heic", upload)).toEqual({ status: "refused", reason: "hidden" });
    expect(nodes.get(OLD).trashTime).toBeUndefined();
    expect(nodes.get(NEW).trashTime).toBeInstanceOf(Date);
    expect(calls).toContain(`trash:${NEW}`);
  });

  it("uploads nothing for a file the check refuses for the photo", async () => {
    const { deps, calls, upload } = fake();

    expect(await replaceFromFile(deps, OLD, "image/heic", upload, async () => "unreadable")).toEqual({ status: "refused", reason: "unreadable" });
    expect(calls).toEqual([]);
  });

  it("uploads nothing for a photo in the trash", async () => {
    const { deps, calls, upload } = fake({ trashed: true });

    expect(await replaceFromFile(deps, OLD, "image/heic", upload)).toEqual({ status: "refused", reason: "trashed" });
    expect(calls).toEqual([]);
  });

  it("uploads nothing for a photo being replaced right now", async () => {
    const { deps, calls, upload } = fake();
    replacing.add(OLD);

    expect(await replaceFromFile(deps, OLD, "image/heic", upload)).toEqual({ status: "refused", reason: "busy" });
    expect(calls).toEqual([]);
  });
});

describe("the metadata of a file saved over a photo", () => {
  it("keeps the photo's place and camera where the file has none, with the file's own frame and the mark", () => {
    const claimed = { Media: { Width: 4000, Height: 3000 }, Location: { Latitude: 1, Longitude: 2 }, Camera: { CaptureTime: "x" }, PhotosForProton: { Replaces: "older" } };

    const out = replacementAttributes(claimed, { Media: { Width: 400, Height: 300 }, Camera: { Device: "Phone" } }, "vol~old");

    expect(out).toEqual({
      Media: { Width: 400, Height: 300 },
      Location: { Latitude: 1, Longitude: 2 },
      Camera: { CaptureTime: "x", Device: "Phone" },
      PhotosForProton: { Replaces: "old" },
    });
  });

  it("drops the photo's frame when the file's own is not known", () => {
    expect(replacementAttributes({ Media: { Width: 4000, Height: 3000 } }, undefined, "vol~old")).toEqual({ PhotosForProton: { Replaces: "old" } });
  });
});

describe("uploading a file saved over a photo", () => {
  const as: FileAs = { name: "IMG_1.jpg", captureMs: TAKEN, tags: [PhotoTag.Favorites], place: [47.5, 19], claimed: null, replaces: OLD };

  async function staged(): Promise<{ dir: string; path: string }> {
    const dir = mkdtempSync(join(tmpdir(), "pfp-filereplace-"));
    const path = join(dir, "IMG_1 (2).jpg");
    writeFileSync(path, await sharp({ create: { width: 6, height: 4, channels: 3, background: "#808080" } }).jpeg().toBuffer());
    return { dir, path };
  }

  function drive(duplicates: string[] = [], live = new Set<string>(), marks: Record<string, string> = {}) {
    const seen: { name?: string; meta?: any } = {};
    const revision = (uid: string) => ({
      ok: true,
      value: { claimedAdditionalMetadata: marks[uid] ? { PhotosForProton: { Replaces: marks[uid] } } : {} },
    });
    const photos = {
      findPhotoDuplicates: async () => duplicates,
      getNode: async (uid: string) =>
        live.has(uid) ? { uid, activeRevision: revision(uid) } : { uid, trashTime: new Date(), activeRevision: revision(uid) },
      getFileUploader: async (name: string, meta: any) => {
        seen.name = name;
        seen.meta = meta;
        return { uploadFromStream: async () => ({ completion: async () => ({ nodeUid: NEW }) }) };
      },
    };
    return { photos, seen };
  }

  it("sends the file under the photo's name and date, with its place and the mark", async () => {
    const { dir, path } = await staged();
    const { photos, seen } = drive();
    try {
      expect(await uploadFileAs(photos, path, as, 2_000)).toBe(NEW);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(seen.name).toBe("IMG_1.jpg");
    expect(seen.meta.captureTime.getTime()).toBe(TAKEN);
    expect(seen.meta.tags).toEqual([PhotoTag.Favorites]);
    expect(seen.meta.additionalMetadata).toEqual({
      Media: { Width: 6, Height: 4 },
      Location: { Latitude: 47.5, Longitude: 19 },
      PhotosForProton: { Replaces: "old" },
    });
  });

  it("takes the copy an earlier try left in the library instead of sending a second", async () => {
    const { dir, path } = await staged();
    const { photos, seen } = drive(["vol~earlier"], new Set(["vol~earlier"]), { "vol~earlier": "old" });
    try {
      expect(await uploadFileAs(photos, path, as, 2_000)).toBe("vol~earlier");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(seen.meta).toBeUndefined();
  });

  it("sends the file when the photo of the same name and bytes is not marked as replacing the same photo", async () => {
    const { dir, path } = await staged();
    const { photos, seen } = drive(["vol~unrelated", "vol~other-edit"], new Set(["vol~unrelated", "vol~other-edit"]), { "vol~other-edit": "another" });
    try {
      expect(await uploadFileAs(photos, path, as, 2_000)).toBe(NEW);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(seen.name).toBe("IMG_1.jpg");
  });

  it("finds the one photo out of the trash an earlier drop of these bytes went up as", async () => {
    const { dir, path } = await staged();
    const { photos } = drive(["vol~trashed", "vol~drop"], new Set(["vol~drop"]));
    try {
      expect(await photoOfDrop(photos, path, "IMG_1.jpg", 2_000)).toBe("vol~drop");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds no photo for an earlier drop that is not in the library, or not as one photo", async () => {
    const { dir, path } = await staged();
    try {
      expect(await photoOfDrop(drive([], new Set()).photos, path, "IMG_1.jpg", 2_000)).toBeNull();
      expect(await photoOfDrop(drive(["vol~a", "vol~b"], new Set(["vol~a", "vol~b"])).photos, path, "IMG_1.jpg", 2_000)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends the file when the only match is the photo it replaces or one in the trash", async () => {
    const { dir, path } = await staged();
    const { photos, seen } = drive([OLD, "vol~trashed"], new Set([OLD]));
    try {
      expect(await uploadFileAs(photos, path, as, 2_000)).toBe(NEW);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(seen.name).toBe("IMG_1.jpg");
  });
});

describe("telling whether a file can stand in for its photo", () => {
  const jpegPhoto = { mediaType: "image/jpeg" };
  let dir = "";

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function file(name: string, bytes: Uint8Array): string {
    dir = mkdtempSync(join(tmpdir(), "pfp-filecheck-"));
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  }

  it("takes a readable file of the photo's format", async () => {
    const path = file("IMG_1.jpg", await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).jpeg().toBuffer());

    expect(await fileRefusal(path, jpegPhoto, "image/jpeg")).toBeNull();
  });

  it("refuses a file of another format under the photo's name", async () => {
    const path = file("IMG_1.jpg", await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).png().toBuffer());

    expect(await fileRefusal(path, jpegPhoto, "image/jpeg")).toBe("type");
  });

  it("refuses a file of the photo's format that cannot be read", async () => {
    const path = file("IMG_1.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));

    expect(await fileRefusal(path, jpegPhoto, "image/jpeg")).toBe("unreadable");
  });

  it("refuses a file too short to be any photo", async () => {
    expect(await fileRefusal(file("IMG_1.jpg", new Uint8Array([0xff, 0xd8])), jpegPhoto, "image/jpeg")).toBe("unreadable");
  });

  it("leaves a format it does not tell to the upload", async () => {
    const path = file("IMG_1.CR2", new Uint8Array(32).fill(7));

    expect(await fileRefusal(path, { mediaType: "image/x-canon-cr2" }, "image/x-canon-cr2")).toBeNull();
  });

  it("tells the common containers by their first bytes", () => {
    const ascii = (text: string) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));
    expect(formatOfHead(ascii("\x00\x00\x00\x18ftypheic"))).toBe("isobmff");
    expect(formatOfHead(ascii("RIFF\x00\x00\x00\x00WEBPVP8 "))).toBe("webp");
    expect(formatOfHead(ascii("II*\x00\x08\x00\x00\x00"))).toBe("tiff");
    expect(formatOfHead(ascii("hello world!"))).toBeNull();
  });
});
