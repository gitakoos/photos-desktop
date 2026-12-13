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
import { afterEach, describe, expect, it } from "vitest";
import { PhotoTag } from "@protontech/drive-sdk";

import { CopyNotHidden, replacing } from "./dateEdit.ts";
import {
  editMetaWith,
  keptTags,
  photoFormatOf,
  replaceBlock,
  replaceFallback,
  saveEdit,
  saveModeOf,
  videoFitsOf,
  type EditCarryOver,
  type EditKind,
  type EditSaveDeps,
} from "./editSave.ts";

const OLD = "vol~old";
const NEW = "vol~new";
const TAKEN = Date.UTC(2021, 5, 4, 10, 30, 0);
const PHOTO: EditKind = { kind: "photo" };

type Opts = {
  albums?: string[];
  tags?: number[];
  live?: boolean;
  name?: string;
  mediaType?: string;
  refuseAlbum?: string;
  trashFails?: boolean;
  hideFails?: boolean;
};

/** A Drive that keeps nodes in a map, and a session around it that writes down what it was asked. */
function fake(opts: Opts = {}) {
  const calls: string[] = [];
  const nodes = new Map<string, any>();
  nodes.set(OLD, {
    uid: OLD,
    name: { ok: true, value: opts.name ?? "IMG_1.jpg" },
    mediaType: opts.mediaType ?? "image/jpeg",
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
  const sent: EditCarryOver[] = [];
  const upload = async (carry: EditCarryOver) => {
    sent.push(carry);
    calls.push("upload");
    nodes.set(NEW, {
      uid: NEW,
      mediaType: "image/jpeg",
      activeRevision: { ok: true, value: { claimedAdditionalMetadata: {} } },
      photo: { captureTime: new Date(carry.captureMs), tags: [], albums: [], relatedPhotoNodeUids: [] },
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
      if (opts.trashFails && uids.includes(OLD)) return uids.map((uid) => ({ uid, ok: false }));
      for (const uid of uids) if (nodes.has(uid)) nodes.get(uid).trashTime = new Date();
      return uids.map((uid) => ({ uid, ok: true }));
    },
    carry: async (from, to) => {
      calls.push(`carry:${from}>${to}`);
    },
    keepHidden: async (from, to) => {
      if (opts.hideFails) throw new CopyNotHidden();
      calls.push(`hidden:${from}>${to}`);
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

describe("saving an edit as a copy", () => {
  it("gives the copy every album, the favourite, the labels and the date, and leaves the original alone", async () => {
    const { deps, calls, nodes, sent, upload } = fake({ albums: ["a1", "a2"], tags: [PhotoTag.Favorites] });

    const saved = await saveEdit(deps, OLD, "copy", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "copy" });
    expect(sent).toEqual([{ asOriginal: false, format: "jpeg", tags: [PhotoTag.Favorites], captureMs: TAKEN, place: [47.5, 19] }]);
    expect(nodes.get(NEW).photo.albums.map((a: any) => a.nodeUid)).toEqual(["a1", "a2"]);
    expect(nodes.get(NEW).photo.tags).toEqual([PhotoTag.Favorites]);
    expect(calls).toContain(`labels:${OLD}>${NEW}`);
    expect(calls.some((c) => c.startsWith("trash") || c.startsWith("carry"))).toBe(false);
    expect(nodes.get(OLD).trashTime).toBeUndefined();
  });

  it("joins the album the editor was opened in as well", async () => {
    const { deps, nodes, upload } = fake({ albums: ["a1"] });

    await saveEdit(deps, OLD, "copy", upload, "opened", PHOTO);

    expect(nodes.get(NEW).photo.albums.map((a: any) => a.nodeUid)).toEqual(["a1", "opened"]);
  });

  it("says so when an album would not take the copy, keeping the copy", async () => {
    const { deps, nodes, upload } = fake({ albums: ["a1", "a2"], refuseAlbum: "a1" });

    const saved = await saveEdit(deps, OLD, "copy", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "copy", albumFailed: true });
    expect(nodes.get(NEW).photo.albums.map((a: any) => a.nodeUid)).toEqual(["a2"]);
    expect(nodes.get(NEW).trashTime).toBeUndefined();
  });

  it("sends the copy of a hidden photo to the trash when it cannot be kept hidden", async () => {
    const { deps, calls, upload } = fake({ hideFails: true });

    await expect(saveEdit(deps, OLD, "copy", upload, null, PHOTO)).rejects.toBeInstanceOf(CopyNotHidden);

    expect(calls).toContain(`trash:${NEW}`);
  });
});

describe("saving an edit in the original's place", () => {
  it("joins every album, moves what this computer keeps, and trashes the original last", async () => {
    const { deps, calls, nodes, sent, upload } = fake({ albums: ["a1", "a2"], tags: [PhotoTag.Favorites, PhotoTag.Bursts] });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "replace" });
    expect(sent[0]!.asOriginal).toBe(true);
    expect(sent[0]!.replaces).toBe(OLD);
    expect(sent[0]!.format).toBe("jpeg");
    expect(sent[0]!.tags).toEqual([PhotoTag.Favorites]);
    expect(nodes.get(NEW).photo.albums.map((a: any) => a.nodeUid)).toEqual(["a1", "a2"]);
    expect(nodes.get(OLD).trashTime).toBeInstanceOf(Date);
    expect(calls.slice(-2)).toEqual([`carry:${OLD}>${NEW}`, `trash:${OLD}`]);
    expect(replacing.has(OLD)).toBe(false);
  });

  it("keeps the original and the edit as a copy when an album would not take it", async () => {
    const { deps, calls, nodes, upload } = fake({ albums: ["a1"], refuseAlbum: "a1" });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "copy", albumFailed: true, kept: "album" });
    expect(nodes.get(OLD).trashTime).toBeUndefined();
    expect(nodes.get(NEW).trashTime).toBeUndefined();
    expect(calls).not.toContain(`trash:${OLD}`);
  });

  it("moves what this computer keeps back when the original will not go to the trash", async () => {
    const { deps, calls, nodes, upload } = fake({ albums: ["a1"], trashFails: true });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "copy", kept: "other" });
    expect(calls).toContain(`carry:${NEW}>${OLD}`);
    expect(calls).toContain(`labels:${OLD}>${NEW}`);
    expect(nodes.get(NEW).trashTime).toBeUndefined();
  });

  it("writes a PNG original's replacement as a PNG", async () => {
    const { deps, sent, upload } = fake({ name: "shot.png", mediaType: "image/png" });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved.mode).toBe("replace");
    expect(sent[0]!.format).toBe("png");
  });

  it("keeps a Live Photo and saves its edit as a JPEG copy", async () => {
    const { deps, calls, sent, upload } = fake({ live: true });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "copy", kept: "motion" });
    expect(sent[0]).toMatchObject({ asOriginal: false, format: "jpeg" });
    expect(calls).not.toContain(`trash:${OLD}`);
  });

  it("keeps a motion photo whose clip is in the file and saves its edit as a copy", async () => {
    const { deps, calls, upload } = fake();

    const saved = await saveEdit(deps, OLD, "replace", upload, null, { kind: "photo", clip: true });

    expect(saved).toEqual({ uid: NEW, mode: "copy", kept: "motion" });
    expect(calls).not.toContain(`trash:${OLD}`);
  });

  it("keeps a HEIC original and saves its edit as a JPEG copy", async () => {
    const { deps, calls, sent, upload } = fake({ name: "IMG_1.HEIC", mediaType: "image/heic", albums: ["a1"] });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "copy", kept: "format" });
    expect(sent[0]).toMatchObject({ asOriginal: false, format: "jpeg" });
    expect(calls).toContain("album:a1");
    expect(calls).not.toContain(`trash:${OLD}`);
  });

  it("keeps a video that is not an MP4 and saves its edit as a copy", async () => {
    const { deps, calls, upload } = fake({ name: "clip.mov", mediaType: "video/quicktime" });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, { kind: "video" });

    expect(saved).toEqual({ uid: NEW, mode: "copy", kept: "format" });
    expect(calls).not.toContain(`trash:${OLD}`);
  });

  it("replaces an MP4 video", async () => {
    const { deps, nodes, upload } = fake({ name: "clip.mp4", mediaType: "video/mp4" });

    const saved = await saveEdit(deps, OLD, "replace", upload, null, { kind: "video" });

    expect(saved).toEqual({ uid: NEW, mode: "replace" });
    expect(nodes.get(OLD).trashTime).toBeInstanceOf(Date);
  });

  it("saves only a copy when it cannot be told whether the original may be replaced", async () => {
    const { deps, calls, upload } = fake();
    deps.ownVolume = async () => {
      throw new Error("offline");
    };

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved).toEqual({ uid: NEW, mode: "copy", kept: "other" });
    expect(calls).not.toContain(`trash:${OLD}`);
  });

  it("saves only a copy of a photo already being replaced", async () => {
    const { deps, calls, upload } = fake();
    replacing.add(OLD);

    const saved = await saveEdit(deps, OLD, "replace", upload, null, PHOTO);

    expect(saved.mode).toBe("copy");
    expect(calls).not.toContain(`trash:${OLD}`);
    expect(replacing.has(OLD)).toBe(true);
  });

  it("trashes the copy and keeps the original when the copy of a hidden photo cannot be kept hidden", async () => {
    const { deps, calls, nodes, upload } = fake({ hideFails: true });

    await expect(saveEdit(deps, OLD, "replace", upload, null, PHOTO)).rejects.toBeInstanceOf(CopyNotHidden);

    expect(calls).toContain(`trash:${NEW}`);
    expect(nodes.get(OLD).trashTime).toBeUndefined();
  });
});

describe("what an edit takes over", () => {
  it("keeps the favourite and what tells the picture apart, not the file's own kind", () => {
    expect(
      keptTags([PhotoTag.Favorites, PhotoTag.LivePhotos, PhotoTag.MotionPhotos, PhotoTag.Videos, PhotoTag.Bursts, PhotoTag.Raw, PhotoTag.Selfies]),
    ).toEqual([PhotoTag.Favorites, PhotoTag.Selfies]);
    expect(keptTags(undefined)).toEqual([]);
  });

  it("offers a replacement only for an own photo that is still there, and not for a Live Photo's video", () => {
    const node = { photo: { relatedPhotoNodeUids: [] } };
    const live = { photo: { relatedPhotoNodeUids: ["vol~v"] } };
    expect(replaceBlock(node, OLD, "vol", false)).toBeNull();
    expect(replaceBlock(node, "other~x", "vol", false)).toBe("foreign");
    expect(replaceBlock(node, OLD, "vol", true)).toBe("foreign");
    expect(replaceBlock({ ...node, trashTime: new Date() }, OLD, "vol", false)).toBe("trashed");
    expect(replaceBlock(live, OLD, "vol", false, "photo")).toBeNull();
    expect(replaceBlock(live, OLD, "vol", false, "video")).toBe("live");
  });

  it("writes a photo's replacement only as a JPEG, PNG or WebP", () => {
    expect(photoFormatOf({ mediaType: "image/jpeg" })).toBe("jpeg");
    expect(photoFormatOf({ mediaType: "image/png" })).toBe("png");
    expect(photoFormatOf({ mediaType: "image/webp" })).toBe("webp");
    expect(photoFormatOf({ mediaType: "image/heic" })).toBeNull();
    expect(photoFormatOf({ mediaType: "image/x-adobe-dng" })).toBeNull();
    expect(photoFormatOf({ mediaType: "image/gif" })).toBeNull();
    expect(photoFormatOf({ mediaType: "", name: { ok: true, value: "a.JPG" } })).toBe("jpeg");
    expect(photoFormatOf({ mediaType: "application/octet-stream", name: { ok: true, value: "a.webp" } })).toBe("webp");
    expect(photoFormatOf({ mediaType: "", name: { ok: true, value: "a.heic" } })).toBeNull();
  });

  it("lets only an MP4 take an edited video's place", () => {
    expect(videoFitsOf({ mediaType: "video/mp4" })).toBe(true);
    expect(videoFitsOf({ mediaType: "video/quicktime" })).toBe(false);
    expect(videoFitsOf({ mediaType: "", name: { ok: true, value: "a.mp4" } })).toBe(true);
    expect(videoFitsOf({ mediaType: "", name: { ok: true, value: "a.mov" } })).toBe(false);
  });

  it("keeps the original of a Live or motion photo", () => {
    const still = { mediaType: "image/jpeg", photo: { tags: [], relatedPhotoNodeUids: [] } };
    expect(replaceFallback(still, PHOTO)).toBeNull();
    expect(replaceFallback({ ...still, photo: { tags: [PhotoTag.MotionPhotos] } }, PHOTO)).toBe("motion");
    expect(replaceFallback({ ...still, photo: { tags: [PhotoTag.LivePhotos] } }, PHOTO)).toBe("motion");
    expect(replaceFallback(still, { kind: "photo", clip: true })).toBe("motion");
  });

  it("goes up with the original's date, and its place when the editor read none", () => {
    const carry: EditCarryOver = { asOriginal: false, format: "jpeg", tags: [], captureMs: TAKEN, place: [47.5, 19] };
    expect(editMetaWith({ captureTime: null, latitude: null, longitude: null }, carry)).toEqual({ captureTime: TAKEN, latitude: 47.5, longitude: 19 });
    expect(editMetaWith({ captureTime: 5, latitude: 1, longitude: 2 }, carry)).toEqual({ captureTime: TAKEN, latitude: 1, longitude: 2 });
    expect(editMetaWith({ captureTime: 5, latitude: null, longitude: null }, { ...carry, captureMs: 0, place: null })).toEqual({
      captureTime: 5,
      latitude: null,
      longitude: null,
    });
  });

  it("reads anything but a replacement as a copy", () => {
    expect(saveModeOf("replace")).toBe("replace");
    expect(saveModeOf("copy")).toBe("copy");
    expect(saveModeOf(undefined)).toBe("copy");
  });
});
