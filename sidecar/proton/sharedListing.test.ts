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

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { clearDataKey, initStore, setDataKey } from "./store.ts";
import { isShareFailure, keepFailedShares, readSharedNodes } from "./sharedListing.ts";
import { ProtonSession } from "./session.ts";

class ProtonDriveError extends Error {
  name = "ProtonDriveError";
}

class ConnectionError extends Error {
  name = "ConnectionError";
}

type Drive = { withMe: string[]; byMe?: string[]; failVolume?: Record<string, Error>; failFeed?: Error };

/** A photos client whose shared lists and nodes come from `drive`, read again on every call. */
function sharedClient(drive: Drive) {
  const album = (uid: string) => ({ uid, name: { ok: true, value: `Album ${uid}` }, type: "album", album: { photoCount: 1 } });
  return {
    iterateSharedWithMeNodeUids: async function* () {
      if (drive.failFeed) throw drive.failFeed;
      yield* drive.withMe;
    },
    iterateSharedNodeUids: async function* () {
      yield* drive.byMe ?? [];
    },
    iterateNodes: async function* (uids: string[]) {
      const volume = uids[0].split("~")[0];
      for (const uid of uids) {
        if (uid.endsWith("~gone")) yield { missingUid: uid };
        else if (!drive.failVolume?.[volume]) yield album(uid);
      }
      if (drive.failVolume?.[volume]) throw drive.failVolume[volume];
    },
    iterateSharedNodesWithMe: async function* () {
      throw new Error("the cached listing is not read");
    },
  };
}

function sessionOn(drive: Drive): ProtonSession {
  const session = new ProtonSession();
  (session as any).photos = sharedClient(drive);
  return session;
}

const uidsOf = (rows: { uid: string }[]) => rows.map((r) => r.uid);

describe("telling a share's own failure from any other", () => {
  it("takes the SDK's failure to load a share's items as that share's", () => {
    expect(isShareFailure(new ProtonDriveError("Some items could not be loaded"))).toBe(true);
  });

  it("does not take a dropped connection as a share's failure", () => {
    expect(isShareFailure(new ConnectionError("offline"))).toBe(false);
  });

  it("does not take an SDK failure caused by a dropped connection as a share's failure", () => {
    const e = new ProtonDriveError("Some items could not be loaded", { cause: [new ConnectionError("offline")] });
    expect(isShareFailure(e)).toBe(false);
  });

  it("does not take an SDK failure caused by a server error as a share's failure", () => {
    const server = Object.assign(new Error("unavailable"), { name: "ServerError", statusCode: 503 });
    const e = new ProtonDriveError("Some items could not be loaded", { cause: [server] });
    expect(isShareFailure(e)).toBe(false);
  });

  it("does not take an unknown error as a share's failure", () => {
    expect(isShareFailure(new TypeError("x is undefined"))).toBe(false);
  });
});

describe("reading what is shared", () => {
  it("leaves out a node the server no longer has", async () => {
    const read = await readSharedNodes(sharedClient({ withMe: ["v1~a", "v1~gone"] }), true);
    expect(uidsOf(read.nodes)).toEqual(["v1~a"]);
    expect(read.failedUids).toEqual([]);
  });

  it("names the uids of a volume that failed and keeps the other volumes", async () => {
    const drive = { withMe: ["v1~a", "v2~b", "v2~c"], failVolume: { v2: new ProtonDriveError("locked") } };
    const read = await readSharedNodes(sharedClient(drive), true);
    expect(uidsOf(read.nodes)).toEqual(["v1~a"]);
    expect(read.failedUids).toEqual(["v2~b", "v2~c"]);
  });

  it("throws when a volume fails for an unknown reason", async () => {
    const drive = { withMe: ["v1~a", "v2~b"], failVolume: { v2: new TypeError("broken") } };
    await expect(readSharedNodes(sharedClient(drive), true)).rejects.toThrow("broken");
  });

  it("reads what the account shares out from its own list", async () => {
    const read = await readSharedNodes(sharedClient({ withMe: ["v1~a"], byMe: ["me~x"] }), false);
    expect(uidsOf(read.nodes)).toEqual(["me~x"]);
  });
});

describe("keeping the rows of shares that failed", () => {
  it("adds the earlier row of a failed share", () => {
    const previous = new Map([["v2~b", { uid: "v2~b" }]]);
    expect(uidsOf(keepFailedShares([{ uid: "v1~a" }], ["v2~b"], previous))).toEqual(["v1~a", "v2~b"]);
  });

  it("drops a failed share that had no earlier row", () => {
    expect(uidsOf(keepFailedShares([{ uid: "v1~a" }], ["v2~b"], null))).toEqual(["v1~a"]);
  });
});

describe("the shared-with-me list across refreshes", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pfp-shared-"));
    initStore(dir);
    setDataKey(randomBytes(32));
  });
  afterEach(() => {
    clearDataKey();
    rmSync(dir, { recursive: true, force: true });
  });

  it("drops an album whose share was revoked", async () => {
    const drive: Drive = { withMe: ["v1~a", "v2~b"] };
    const session = sessionOn(drive);
    await session.getShared(true);
    drive.withMe = ["v1~a"];
    expect(uidsOf(await session.getShared(true))).toEqual(["v1~a"]);
  });

  it("replaces the list with an empty one when nothing is shared any more", async () => {
    const drive: Drive = { withMe: ["v1~a"] };
    const session = sessionOn(drive);
    await session.getShared(true);
    drive.withMe = [];
    expect(await session.getShared(true)).toEqual([]);
  });

  it("keeps only the album of a share that failed on its own", async () => {
    const drive: Drive = { withMe: ["v1~a", "v2~b", "v3~c"] };
    const session = sessionOn(drive);
    await session.getShared(true);
    drive.withMe = ["v2~b", "v3~c"];
    drive.failVolume = { v2: new ProtonDriveError("Some items could not be loaded") };
    expect(uidsOf(await session.getShared(true))).toEqual(["v3~c", "v2~b"]);
  });

  it("throws when the list itself fails, and the next good read still keeps a failed share", async () => {
    const drive: Drive = { withMe: ["v1~a", "v2~b"] };
    const session = sessionOn(drive);
    await session.getShared(true);
    drive.failFeed = new ConnectionError("offline");
    await expect(session.getShared(true)).rejects.toThrow("offline");
    drive.failFeed = undefined;
    drive.failVolume = { v2: new ProtonDriveError("locked") };
    expect(uidsOf(await session.getShared(true))).toEqual(["v1~a", "v2~b"]);
  });

  it("forgets the earlier rows when another account signs in", async () => {
    const drive: Drive = { withMe: ["v1~a", "v2~b"] };
    const session = sessionOn(drive);
    await session.getShared(true);
    (session as any).forgetPreviousAccount();
    setDataKey(randomBytes(32));
    (session as any).photos = sharedClient(drive);
    drive.failVolume = { v2: new ProtonDriveError("locked") };
    expect(uidsOf(await session.getShared(true))).toEqual(["v1~a"]);
  });
});
