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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ThumbnailType } from "@protontech/drive-sdk";
import sharp from "sharp";

import {
  MY_FILES_OFFLINE_FILE,
  initStore,
  metaPut,
  originalDelete,
  originalGet,
  originalHas,
  OriginalSealer,
  setPendingOriginals,
  readSealedOrSetAside,
  setDataKey,
  thumbGet,
  thumbPut,
  writeSealedAtomic,
} from "./store.ts";
import { releaseOriginal } from "./download.ts";
import { keepOfflineAlso, resetOfflineState } from "./offline.ts";
import { MyFilesOffline, OFFLINE_FOLDER, type OfflineDrive } from "./myFilesOffline.ts";
import { thumbKey } from "./myFilesThumbs.ts";
import { ProtonSession } from "./session.ts";
import { stagingRoot } from "./videoEdit.ts";

/** A stored zip holding `docs/a.txt`. */
const ZIP = Buffer.from(
  "UEsDBBQAAAAAAI9Sb1isKpPYAgAAAAIAAAAKAAAAZG9jcy9hLnR4dGhpUEsBAhQAFAAAAAAAj1JvWKwqk9gCAAAAAgAAAAoAAAAAAAAAAAAAAIABAAAAAGRvY3MvYS50eHRQSwUGAAAAAAEAAQA4AAAAKgAAAAAA",
  "base64",
);

const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2000)]);

type KeptFile = { name: string; isMedia: boolean; mediaType: string; bytes: Buffer };

const BEACH: KeptFile = { name: "beach.jpg", isMedia: true, mediaType: "image/jpeg", bytes: PHOTO };

const driveOf = (file: KeptFile): OfflineDrive => ({
  async entry(uid) {
    return { uid, name: file.name, kind: "file", isMedia: file.isMedia, mediaType: file.mediaType, revisionUid: "r1", size: file.bytes.length, parentUid: "root" };
  },
  async children() {
    return [];
  },
  async download(_uid, _revision, sink) {
    await sink.write(file.bytes);
  },
});

/** The network gone, as the SDK says it. */
const DOWN = Object.assign(new Error("fetch failed"), { name: "ConnectionError" });

/** A browser whose every Drive read fails, as with the network gone, and which last saw `seen` and `memo.txt` in Docs. */
function browserSeeing(seen: string) {
  const asked: string[] = [];
  const fail = (what: string) => {
    asked.push(what);
    throw new Error("no network");
  };
  return {
    asked,
    browser: {
      revisionOf: () => seen,
      placeOf: (uid: string) =>
        uid === "memo"
          ? { name: "memo.txt", mediaType: "text/plain", parentUid: "docs" }
          : uid === "pic"
            ? { name: "pic.jpg", mediaType: "image/jpeg", parentUid: "docs" }
            : null,
      saveText: async () => Promise.reject(DOWN),
      saveEditedPhoto: async () => Promise.reject(DOWN),
      heldExif: () => undefined,
      isOthers: () => false,
      invalidate: () => {},
      content: () => fail("content"),
      image: async () => fail("image"),
      video: async () => fail("video"),
      zip: async () => fail("zip"),
    },
  };
}

async function sessionKeeping(signedIn: boolean, seen = "r1", file: KeptFile = BEACH) {
  const session = new ProtonSession();
  const dir = join(mkdtempSync(join(tmpdir(), "pfp-myfiles-session-")), "store");
  initStore(dir);
  setDataKey(randomBytes(32));
  const path = join(dir, MY_FILES_OFFLINE_FILE);
  const offline = new MyFilesOffline({
    file: { read: () => readSealedOrSetAside(path), write: (plain) => writeSealedAtomic(path, plain) },
    blobs: {
      has: originalHas,
      open: (uid) => new OriginalSealer(uid),
      remove: (uid) => void originalDelete(uid),
      describe: (uid, e) => metaPut(uid, { name: e.name, mediaType: e.mediaType ?? null }),
    },
    drive: () => driveOf(file),
  });
  keepOfflineAlso({ holds: (uid) => offline.has(uid), count: () => offline.keptCount(), clear: () => offline.clear(), reset: () => offline.reset() });
  offline.pin(["beach"]);
  await offline.sync();
  const net = browserSeeing(seen);
  const s = session as any;
  s.myOffline = offline;
  s.sdkBase = signedIn ? {} : null;
  s.myBrowser = net.browser;
  s.myFilesBrowser = () => net.browser;
  return { session, asked: net.asked };
}

const bytesOf = (status: any) => Buffer.from(status.value.base64, "base64");

describe("My files kept offline, as the session serves them", () => {
  beforeEach(() => resetOfflineState());
  afterEach(() => {
    keepOfflineAlso(null);
    releaseOriginal();
  });

  it("opens a kept file with no Drive to ask", async () => {
    const { session, asked } = await sessionKeeping(false);

    const status = session.myFilesContent("beach", "document");

    expect(bytesOf(status).equals(PHOTO)).toBe(true);
    expect(asked).toEqual([]);
  });

  it("opens a current kept file without asking Drive while signed in", async () => {
    const { session, asked } = await sessionKeeping(true, "r1");

    const status = session.myFilesContent("beach", "document");

    expect(bytesOf(status).equals(PHOTO)).toBe(true);
    expect(asked).toEqual([]);
  });

  it("asks Drive for a file whose kept copy is older, and shows the copy when Drive does not answer", async () => {
    const { session, asked } = await sessionKeeping(true, "r2");

    const status = session.myFilesContent("beach", "document");

    expect(asked).toEqual(["content"]);
    expect(bytesOf(status).equals(PHOTO)).toBe(true);
  });

  it("opens an older kept original when Drive does not answer", async () => {
    const { session, asked } = await sessionKeeping(true, "r2");

    const status = await session.myFilesOriginal("beach");

    expect(asked).toEqual(["image"]);
    expect(status.state).toBe("ready");
  });

  it("keeps answering with the same kept original while the viewer polls", async () => {
    const { session } = await sessionKeeping(true, "r2");

    const first = await session.myFilesOriginal("beach");
    const second = await session.myFilesOriginal("beach");

    if (first.state !== "ready" || second.state !== "ready" || first.via !== "memory" || second.via !== "memory") {
      throw new Error("expected the kept copy from memory twice");
    }
    expect(second.token).toBe(first.token);
  });

  it("plays an older kept video when Drive does not answer", async () => {
    const { session, asked } = await sessionKeeping(true, "r2");

    await expect(session.myFilesVideo("beach")).resolves.toEqual({ durationMs: null });
    expect(asked).toEqual(["video"]);
  });

  it("lists the Offline folder from what is kept", async () => {
    const { session } = await sessionKeeping(false);

    const listing = await session.myFilesBrowse(OFFLINE_FOLDER);

    expect(listing.items.map((i) => i.uid)).toEqual(["beach"]);
  });

  it("gives a kept file's small picture from this computer with no Drive to ask", async () => {
    const { session } = await sessionKeeping(false);
    thumbPut(thumbKey("beach", "r1"), ThumbnailType.Type1, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const pictures = await session.myFilesThumbs(["beach"]);

    expect(Object.keys(pictures)).toEqual(["beach"]);
  });

  it("plays a kept sound with the media type of its name, though it was stored as some bytes", async () => {
    const song: KeptFile = { name: "song.mp3", isMedia: false, mediaType: "application/octet-stream", bytes: randomBytes(3000) };
    const { session } = await sessionKeeping(false, "r1", song);

    const source = await (session as any).videoSource("beach", new AbortController().signal);

    expect(source.mime).toBe("audio/mpeg");
    expect(source.size).toBe(3000);
    source.close?.();
  });

  it("lists a kept zip with no Drive to ask", async () => {
    const zip: KeptFile = { name: "backup.zip", isMedia: false, mediaType: "application/zip", bytes: ZIP };
    const { session, asked } = await sessionKeeping(false, "r1", zip);

    const listing = await session.myFilesZip("beach");

    expect(listing.entries.map((e) => e.path)).toEqual(["docs/a.txt"]);
    expect(asked).toEqual([]);
  });

  it("lists an older kept zip when Drive does not answer", async () => {
    const zip: KeptFile = { name: "backup.zip", isMedia: false, mediaType: "application/zip", bytes: ZIP };
    const { session, asked } = await sessionKeeping(true, "r2", zip);

    const listing = await session.myFilesZip("beach");

    expect(asked).toEqual(["zip"]);
    expect(listing.total).toBe(1);
  });
});

const NOTE: KeptFile = { name: "list.txt", isMedia: false, mediaType: "text/plain", bytes: Buffer.from("milk") };

describe("an edit of a file kept offline, made with no network", () => {
  beforeEach(() => resetOfflineState());
  afterEach(() => {
    keepOfflineAlso(null);
    releaseOriginal();
  });

  it("is kept here with no Drive to save it to, and the file reads as the edit", async () => {
    const { session } = await sessionKeeping(false, "r1", NOTE);

    const saved = await session.myFilesSaveText("beach", Buffer.from("milk, eggs"), "r1");

    expect(saved).toMatchObject({ revisionUid: "r1", size: 10, pending: true });
    expect(bytesOf(session.myFilesContent("beach", "text")).toString()).toBe("milk, eggs");
    expect(session.myFilesPendingList().edits).toMatchObject([{ uid: "beach", state: "queued" }]);
  });

  it("is kept here when Drive cannot be reached while signed in", async () => {
    const { session } = await sessionKeeping(true, "r1", NOTE);
    (session as any).myBrowser.saveText = async () => {
      throw new Error("fetch failed");
    };
    (session as any).drainPending = async () => {};

    const saved = await session.myFilesSaveText("beach", Buffer.from("milk, eggs"), "r1");

    expect(saved).toMatchObject({ pending: true });
  });

  it("is refused when Drive says the file moved on, and nothing is kept", async () => {
    const { session } = await sessionKeeping(true, "r1", NOTE);
    (session as any).myBrowser.saveText = async () => {
      throw new Error("REVISION_CHANGED");
    };

    await expect(session.myFilesSaveText("beach", Buffer.from("milk, eggs"), "r1")).rejects.toThrow("REVISION_CHANGED");
    expect(session.myFilesPendingList().edits).toEqual([]);
  });

  it("is refused with no Drive for a file not kept offline", async () => {
    const { session } = await sessionKeeping(false, "r1", NOTE);

    await expect(session.myFilesSaveText("elsewhere", Buffer.from("x"), "r1")).rejects.toThrow("Not signed in");
  });

  it("goes back to the kept copy once discarded", async () => {
    const { session } = await sessionKeeping(false, "r1", NOTE);
    await session.myFilesSaveText("beach", Buffer.from("milk, eggs"), "r1");

    await session.myFilesPendingDiscard("beach");

    expect(bytesOf(session.myFilesContent("beach", "text")).toString()).toBe("milk");
  });

  it("uploads once Drive is back, as the file's next revision, and is let go of", async () => {
    const { session } = await sessionKeeping(false, "r1", NOTE);
    await session.myFilesSaveText("beach", Buffer.from("milk, eggs"), "r1");
    const sent: Buffer[] = [];
    const s = session as any;
    s.sdkBase = {};
    s.myBrowser.invalidate = () => {};
    s.syncOfflineSoon = () => {};
    s.backupClient = () => ({
      getMyFilesRootFolder: async () => ({ uid: "root" }),
      getNode: async (uid: string) =>
        uid === "beach" ? { uid, parentUid: "root", activeRevision: { uid: "r1" } } : { uid: "root" },
      getFileRevisionUploader: async () => ({
        uploadFromStream: async (stream: AsyncIterable<Uint8Array>) => {
          for await (const chunk of stream) sent.push(Buffer.from(chunk));
          return { completion: async () => ({ nodeRevisionUid: "r2" }) };
        },
      }),
    });

    await s.drainPending();

    expect(Buffer.concat(sent).toString()).toBe("milk, eggs");
    expect(session.myFilesPendingList()).toEqual({
      edits: [],
      outcomes: [{ uid: "beach", kind: "uploaded", revisionUid: "r2", size: 10, modifiedMs: expect.any(Number) }],
    });
    expect(session.myFilesPendingList().outcomes).toEqual([]);
    expect(s.pendingKinds()).toEqual([]);
    expect(originalGet("beach")?.toString()).toBe("milk, eggs");
    expect(s.myOffline.servable("beach", true, "r2")?.kept).toBe("r2");
  });

  it("hands over nothing of a run once the account is locked", async () => {
    const { session } = await sessionKeeping(false, "r1", NOTE);
    const s = session as any;
    s.pendingOutcomes = [{ uid: "beach", kind: "conflictCopy", newUid: "n", name: "list (edited offline).txt" }];
    s.myBrowser.stop = () => {};

    s.lock();
    setDataKey(randomBytes(32));

    expect(session.myFilesPendingList().outcomes).toEqual([]);
  });

  it("is what a download with no network writes, under the file's name", async () => {
    const { session } = await sessionKeeping(false, "r1", NOTE);
    await session.myFilesSaveText("beach", Buffer.from("milk, eggs"), "r1");
    const dest = mkdtempSync(join(tmpdir(), "pfp-offline-export-"));

    let status = session.myFilesOfflineExport(["beach"], dest);
    for (let i = 0; status.state === "loading" && i < 100; i++) {
      await new Promise((r) => setTimeout(r, 10));
      status = session.myFilesOfflineExport(["beach"], dest);
    }

    expect(status).toMatchObject({ state: "ready", value: [{ uid: "beach", name: "list.txt", size: 10, edited: true }] });
    expect(readFileSync(join(dest, "list.txt"), "utf8")).toBe("milk, eggs");
    rmSync(dest, { recursive: true, force: true });
  });
});

describe("a photo or video of My files kept offline, edited with no network", () => {
  beforeEach(() => resetOfflineState());
  afterEach(() => {
    keepOfflineAlso(null);
    releaseOriginal();
    setPendingOriginals(null);
  });

  const picture = (r: number, g: number, b: number) =>
    sharp({ create: { width: 16, height: 12, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();

  it("opens the photo editor from the kept copy, with the revision the copy is", async () => {
    const red = await picture(255, 0, 0);
    const { session } = await sessionKeeping(false, "r1", { ...BEACH, bytes: red });

    const source = await session.myFilesEditorSource("beach");

    expect(source).toMatchObject({ width: 16, height: 12, revisionUid: "r1", captureTime: null });
    expect(source.dataUrl.startsWith("data:image/")).toBe(true);
  });

  it("queues a photo edit, and every read of the file then shows it: bytes, original, picture", async () => {
    const red = await picture(255, 0, 0);
    const { session } = await sessionKeeping(false, "r1", { ...BEACH, bytes: red });
    const blue = await picture(0, 0, 255);

    const saved = await session.myFilesSaveEditedPhoto("beach", blue, "r1");

    expect(saved).toMatchObject({ revisionUid: "r1", pending: true });
    const stored = originalGet("beach")!;
    const { dominant } = await sharp(stored).stats();
    expect(dominant.b).toBeGreaterThan(200);
    expect(dominant.r).toBeLessThan(60);
    expect((await session.myFilesPreview("beach"))?.startsWith("data:image/")).toBe(true);
    expect(Object.keys(await session.myFilesThumbs(["beach"]))).toEqual(["beach"]);
    expect((await session.myFilesOriginal("beach")).state).not.toBe("error");
  });

  it("goes back to the kept photo once the edit is discarded", async () => {
    const red = await picture(255, 0, 0);
    const { session } = await sessionKeeping(false, "r1", { ...BEACH, bytes: red });
    await session.myFilesSaveEditedPhoto("beach", await picture(0, 0, 255), "r1");

    const key = (session as any).myFilesPending().pending("beach").key;
    expect(thumbGet(thumbKey("beach", key), ThumbnailType.Type1)).not.toBeNull();

    await session.myFilesPendingDiscard("beach");

    expect(originalGet("beach")!.equals(red)).toBe(true);
    expect(thumbGet(thumbKey("beach", key), ThumbnailType.Type1)).toBeNull();
  });

  it("opens the video editor from the kept copy, its edit only as the next revision", async () => {
    const video = Buffer.from("ftypmp42 video bytes");
    const { session } = await sessionKeeping(false, "r1", { name: "clip.mp4", isMedia: true, mediaType: "video/mp4", bytes: video });

    const source = await session.myFilesVideoEditSource("beach");
    let progress = session.videoEditProgress(source.path);
    for (let i = 0; !progress.done && !progress.error && i < 100; i++) {
      await new Promise((r) => setTimeout(r, 10));
      progress = session.videoEditProgress(source.path);
    }

    expect(source).toMatchObject({ name: "clip.mp4", ext: "mp4", revisionUid: "r1", fitsRevision: true, offline: true });
    expect(progress).toEqual({ done: true, error: null });
    expect(readFileSync(source.path).equals(video)).toBe(true);
    session.videoEditCancel(source.path);
  });

  it("refuses a video edit that would be a new file, with no Drive to make it", async () => {
    const { session } = await sessionKeeping(false, "r1", { name: "clip.mp4", isMedia: true, mediaType: "video/mp4", bytes: Buffer.from("v") });

    await expect(
      session.myFilesSaveEditedVideo("beach", {
        path: "nowhere",
        thumb: null,
        name: "clip.mp4",
        captureTime: null,
        camera: null,
        latitude: null,
        longitude: null,
        width: null,
        height: null,
        durationMs: null,
      }),
    ).rejects.toThrow("Not signed in");
    expect(session.myFilesPendingList().edits).toEqual([]);
  });

  it("queues a video edit as the next revision, read and played as the edit, and uploads it as the video it is", async () => {
    const { session } = await sessionKeeping(false, "r1", { name: "clip.mp4", isMedia: true, mediaType: "video/mp4", bytes: Buffer.from("old video") });
    const job = join(stagingRoot(), "job-offline-session-test");
    mkdirSync(job, { recursive: true });
    writeFileSync(join(job, "out.mp4"), "trimmed video");
    writeFileSync(join(job, "thumb.jpg"), await picture(0, 255, 0));
    const input = {
      path: join(job, "out.mp4"),
      thumb: join(job, "thumb.jpg"),
      name: "clip.mp4",
      captureTime: null,
      camera: null,
      latitude: null,
      longitude: null,
      width: 16,
      height: 12,
      durationMs: 1500,
    };

    const saved = await session.myFilesSaveEditedVideo("beach", input, "r1");
    rmSync(job, { recursive: true, force: true });

    expect(saved).toMatchObject({ uid: "beach", revisionUid: "r1", size: 13, pending: true });
    expect(originalGet("beach")?.toString()).toBe("trimmed video");
    expect(await session.myFilesVideo("beach")).toEqual({ durationMs: 1500 });
    expect((await session.myFilesPreview("beach"))?.startsWith("data:image/")).toBe(true);

    const sent: { metadata: any; thumbnails: unknown[]; bytes: string }[] = [];
    const s = session as any;
    s.sdkBase = {};
    s.myBrowser.invalidate = () => {};
    s.syncOfflineSoon = () => {};
    s.backupClient = () => ({
      getMyFilesRootFolder: async () => ({ uid: "root" }),
      getNode: async (uid: string) => (uid === "beach" ? { uid, parentUid: "root", activeRevision: { uid: "r1" } } : { uid: "root" }),
      getFileRevisionUploader: async (_uid: string, metadata: any) => ({
        uploadFromStream: async (stream: AsyncIterable<Uint8Array>, thumbnails: unknown[]) => {
          const parts: Buffer[] = [];
          for await (const chunk of stream) parts.push(Buffer.from(chunk));
          sent.push({ metadata, thumbnails, bytes: Buffer.concat(parts).toString() });
          return { completion: async () => ({ nodeRevisionUid: "r2" }) };
        },
      }),
    });
    await s.drainPending();

    expect(sent).toHaveLength(1);
    expect(sent[0].bytes).toBe("trimmed video");
    expect(sent[0].metadata.mediaType).toBe("video/mp4");
    expect(sent[0].metadata.additionalMetadata).toBeTruthy();
    expect(sent[0].thumbnails).toHaveLength(2);
  });
});

describe("a save of a file not kept offline when the network drops", () => {
  beforeEach(() => resetOfflineState());
  afterEach(() => {
    keepOfflineAlso(null);
    releaseOriginal();
  });

  /** Signed in, with the queue's own uploads held back until a test gives it a Drive. */
  async function signedIn(client: () => any = () => null) {
    const { session } = await sessionKeeping(true);
    const s = session as any;
    s.backupClient = client;
    s.syncOfflineSoon = () => {};
    return { session, s };
  }

  it("is queued with the content in hand and the revision the editor opened, and read back from the queue", async () => {
    const { session } = await signedIn();

    const saved = await session.myFilesSaveText("memo", Buffer.from("call mum"), "m1");

    expect(saved).toMatchObject({ revisionUid: "m1", size: 8, pending: true });
    expect(session.myFilesPendingList().edits).toMatchObject([{ uid: "memo", name: "memo.txt", size: 8 }]);
    expect((session as any).myFilesPending().pending("memo")).toMatchObject({ parentUid: "docs", baseRevisionUid: "m1", mediaType: "text/plain" });
    expect(bytesOf(session.myFilesContent("memo", "text")).toString()).toBe("call mum");
  });

  it("never queues an edit of a file someone else shares, and fails as Drive did", async () => {
    const { session } = await signedIn();
    (session as any).myBrowser.isOthers = () => true;

    await expect(session.myFilesSaveText("memo", Buffer.from("call mum"), "m1")).rejects.toThrow(DOWN.message);
    expect(session.myFilesPendingList().edits).toEqual([]);
  });

  it("queues a photo editor's save, with the pictures its tile shows meanwhile", async () => {
    const { session } = await signedIn();
    const blue = await sharp({ create: { width: 16, height: 12, channels: 3, background: { r: 0, g: 0, b: 255 } } }).jpeg().toBuffer();

    const saved = await session.myFilesSaveEditedPhoto("pic", blue, "p1");

    expect(saved).toMatchObject({ revisionUid: "p1", pending: true });
    expect((session as any).myFilesPending().pending("pic")).toMatchObject({ name: "pic.jpg", parentUid: "docs", baseRevisionUid: "p1", mediaType: "image/jpeg" });
    expect(Object.keys(await session.myFilesThumbs(["pic"]))).toEqual(["pic"]);
  });

  it("fails as before when Drive refused the save for another reason", async () => {
    const { session } = await signedIn();
    (session as any).myBrowser.saveText = async () => Promise.reject(new Error("CHANGED"));

    await expect(session.myFilesSaveText("memo", Buffer.from("call mum"), "m1")).rejects.toThrow("CHANGED");
    expect(session.myFilesPendingList().edits).toEqual([]);
  });

  it("fails as before for a file never seen in a folder here", async () => {
    const { session } = await signedIn();

    await expect(session.myFilesSaveText("unknown", Buffer.from("x"), "u1")).rejects.toBe(DOWN);
  });

  it("uploads as the file's next revision once Drive is back, and the folder is read again", async () => {
    const sent: Buffer[] = [];
    let reachable = false;
    const { session, s } = await signedIn(() =>
      reachable
        ? {
            getMyFilesRootFolder: async () => ({ uid: "root" }),
            getNode: async (uid: string) =>
              uid === "memo" ? { uid, parentUid: "docs", activeRevision: { uid: "m1" } } : uid === "docs" ? { uid, parentUid: "root" } : { uid: "root" },
            getFileRevisionUploader: async () => ({
              uploadFromStream: async (stream: AsyncIterable<Uint8Array>) => {
                for await (const chunk of stream) sent.push(Buffer.from(chunk));
                return { completion: async () => ({ nodeRevisionUid: "m2" }) };
              },
            }),
          }
        : null,
    );
    await session.myFilesSaveText("memo", Buffer.from("call mum"), "m1");
    let readAgain = 0;
    s.myBrowser.invalidate = () => void readAgain++;
    reachable = true;

    await s.drainPending();

    expect(Buffer.concat(sent).toString()).toBe("call mum");
    expect(session.myFilesPendingList()).toEqual({
      edits: [],
      outcomes: [{ uid: "memo", kind: "uploaded", revisionUid: "m2", size: 8, modifiedMs: expect.any(Number) }],
    });
    expect(readAgain).toBe(1);
    expect(s.myOffline.kept("memo")).toBeNull();
  });
});
