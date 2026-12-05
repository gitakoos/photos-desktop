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
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MY_FILES_OFFLINE_FILE,
  initStore,
  metaPut,
  originalDelete,
  originalGet,
  originalHas,
  OriginalSealer,
  readSealedOrSetAside,
  setDataKey,
  wipeCache,
  writeSealedAtomic,
} from "./store.ts";
import { getOriginal, readOriginalBytes, releaseOriginal, sealedVideo } from "./download.ts";
import { isOfflineReady, keepOfflineAlso, offlineStatus, resetOfflineState, unpinAllOffline } from "./offline.ts";
import { MyFilesOffline, type OfflineDrive } from "./myFilesOffline.ts";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(4000)]);

/** Drive with one folder holding one photo; `cut` makes every call fail as with no network. */
function drive() {
  let cut = false;
  const fail = () => {
    if (cut) throw new Error("no network");
  };
  const d: OfflineDrive = {
    async entry(uid) {
      fail();
      return uid === "trip"
        ? { uid: "trip", name: "Trip", kind: "folder", isMedia: false, parentUid: "root" }
        : { uid, name: "beach.jpg", kind: "file", isMedia: true, mediaType: "image/jpeg", revisionUid: "r1", size: JPEG.length, parentUid: "trip" };
    },
    async children(uid) {
      fail();
      return uid === "trip"
        ? [{ uid: "photo", name: "beach.jpg", kind: "file", isMedia: true, mediaType: "image/jpeg", revisionUid: "r1", size: JPEG.length }]
        : [];
    },
    async download(_uid, _revision, sink) {
      fail();
      await sink.write(JPEG);
    },
  };
  return { d, cutOff: () => void (cut = true) };
}

function keeper(dir: string, d: OfflineDrive | null) {
  const path = join(dir, MY_FILES_OFFLINE_FILE);
  const offline = new MyFilesOffline({
    file: { read: () => readSealedOrSetAside(path), write: (plain) => writeSealedAtomic(path, plain) },
    blobs: {
      has: originalHas,
      open: (uid) => new OriginalSealer(uid),
      remove: (uid) => void originalDelete(uid),
      describe: (uid, e) => metaPut(uid, { name: e.name, mediaType: e.mediaType ?? null }),
    },
    drive: () => d,
  });
  keepOfflineAlso({ holds: (uid) => offline.has(uid), count: () => offline.keptCount(), clear: () => offline.clear(), reset: () => offline.reset() });
  return offline;
}

describe("My files kept offline in the sealed store", () => {
  let dir: string;

  beforeEach(() => {
    resetOfflineState();
    setDataKey(randomBytes(32));
    dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-offline-"));
    initStore(dir);
  });

  afterEach(() => {
    keepOfflineAlso(null);
    releaseOriginal();
  });

  it("opens a kept photo from the store with the network off", async () => {
    const net = drive();
    const offline = keeper(dir, net.d);
    offline.pin(["trip"]);
    await offline.sync();
    net.cutOff();
    const noNetwork = {
      getNode: async () => {
        throw new Error("no network");
      },
      getFileDownloader: async () => {
        throw new Error("no network");
      },
    };

    const status = await getOriginal(noNetwork, "photo");

    expect(isOfflineReady("photo")).toBe(true);
    expect(status.state).toBe("ready");
    if (status.state !== "ready" || status.via !== "memory") throw new Error("expected the in-memory route");
    expect(Buffer.from(readOriginalBytes(status.token)!.base64, "base64").equals(JPEG)).toBe(true);
  });

  it("asks Drive past a kept copy when told to", async () => {
    const offline = keeper(dir, drive().d);
    offline.pin(["trip"]);
    await offline.sync();
    const drive2 = {
      getNode: async () => {
        throw new Error("asked Drive");
      },
      getFileDownloader: async () => {
        throw new Error("asked Drive");
      },
    };

    const status = await getOriginal(drive2, "photo", [], "image/jpeg", true);

    expect(status.state).toBe("error");
  });

  it("plays a kept video in ranges from the store, and stops once closed", async () => {
    const offline = keeper(dir, drive().d);
    offline.pin(["trip"]);
    await offline.sync();
    const video = await sealedVideo("photo", "video/mp4");
    const read = async (start: number, end: number) => {
      const parts: Uint8Array[] = [];
      for await (const part of video.read(start, end, new AbortController().signal)) parts.push(part);
      return Buffer.concat(parts);
    };

    const middle = await read(100, 1099);
    video.close?.();

    expect(video.size).toBe(JPEG.length);
    expect(middle.equals(JPEG.subarray(100, 1100))).toBe(true);
    await expect(read(0, 10)).resolves.toHaveLength(0);
  });

  it("counts its files apart from the photos kept offline", async () => {
    const offline = keeper(dir, drive().d);
    offline.pin(["trip"]);
    await offline.sync();

    expect(offlineStatus()).toMatchObject({ ready: 0, files: 1 });
  });

  it("goes with everything else when the photos kept offline are freed up", async () => {
    const offline = keeper(dir, drive().d);
    offline.pin(["trip"]);
    await offline.sync();

    unpinAllOffline();

    expect(originalGet("photo")).toBeNull();
    expect(offline.status().pinned).toEqual([]);
  });

  it("is wiped with the account on sign-out", async () => {
    const offline = keeper(dir, drive().d);
    offline.pin(["trip"]);
    await offline.sync();

    wipeCache();

    expect(existsSync(join(dir, MY_FILES_OFFLINE_FILE))).toBe(false);
    expect(originalHas("photo")).toBe(false);
  });
});
