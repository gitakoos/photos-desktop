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

// Sign-out deletes the labels, the hidden list and the synced settings on this PC. While one of
// them holds a change that is not on Drive, nothing is deleted unless the user chose to lose it.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@protontech/drive-sdk/dist/protonDrivePhotosClient.js", () => ({ ProtonDrivePhotosClient: class {} }));

import { ProtonSession } from "./session.ts";
import { HIDDEN_FILE, initStore, isReady, MY_FILES_PENDING_FILE, writeSealedAtomic } from "./store.ts";
import { createDeviceVault, lockVault, setVaultMetaKey } from "./vault.ts";
import { readSignOutHold, SIGN_OUT_HOLD_FILE, writeSignOutHold } from "./signOutHold.ts";

let dir: string;

beforeEach(() => {
  lockVault();
  dir = mkdtempSync(join(tmpdir(), "pfp-signout-hold-"));
  initStore(dir);
  setVaultMetaKey("33".repeat(32));
  createDeviceVault();
  writeSealedAtomic(join(dir, HIDDEN_FILE), Buffer.from('{"v":1,"photos":{"p1":5}}'));
});

/** A signed-in session whose shared backup reports `unsaved` as not on Drive. */
function sessionWith(unsaved: string[], on = true): any {
  const session = new ProtonSession() as any;
  session.backup = {
    unsaved: () => unsaved,
    stop: () => {},
    getStatus: () => ({ on }),
    saveForSignOut: async () => ({ done: true, unsaved }),
  };
  return session;
}

/** An edit of a file kept offline, made with no network, waiting in the session's queue. */
async function queueEdit(session: any): Promise<void> {
  await session.myFilesPending().enqueue({
    uid: "vol~file",
    name: "list.txt",
    parentUid: "vol~folder",
    baseRevisionUid: "r1",
    content: (async function* () {
      yield new Uint8Array(Buffer.from("milk, eggs"));
    })(),
    mediaType: "text/plain",
    modificationTime: 5000,
  });
}

const pendBlobs = () => {
  try {
    return readdirSync(join(dir, "originals")).filter((n) => n.endsWith(".pend"));
  } catch {
    return [];
  }
};

describe("signing out with edits made offline", () => {
  it("deletes nothing while an edit made offline waits to upload, and names it", async () => {
    const session = sessionWith([], false);
    await queueEdit(session);

    expect(session.signOut()).toEqual({ ok: false, unsaved: ["offlineEdits"] });
    expect(existsSync(join(dir, MY_FILES_PENDING_FILE))).toBe(true);
    expect(pendBlobs()).toHaveLength(1);
  });

  it("deletes the edit and its bytes when the user chose to sign out anyway", async () => {
    const session = sessionWith([], false);
    await queueEdit(session);

    expect(session.signOut(true)).toEqual({ ok: true });
    expect(existsSync(join(dir, MY_FILES_PENDING_FILE))).toBe(false);
    expect(pendBlobs()).toEqual([]);
  });

  it("records the waiting edit at a lock, with the shared backup off, and the lock screen asks first", async () => {
    const session = sessionWith([], false);
    await queueEdit(session);

    session.lock();

    expect(readSignOutHold()).toEqual(["offlineEdits"]);
    expect(session.signOut()).toEqual({ ok: false, unsaved: ["offlineEdits"] });
  });

  it("reports the waiting edit before a sign-out with no network to upload it", async () => {
    const session = sessionWith(["labels"]);
    await queueEdit(session);

    expect(await session.signOutSave(1000, true)).toEqual({ done: true, unsaved: ["labels", "offlineEdits"] });
  });

  it("signs out at once after the waiting edit was discarded, and records nothing at a lock", async () => {
    const session = sessionWith([], false);
    await queueEdit(session);

    session.myFilesPendingDiscard("vol~file");

    expect(pendBlobs()).toEqual([]);
    session.lock();
    expect(readSignOutHold()).toEqual([]);
    expect(session.signOut()).toEqual({ ok: true });
  });
});

describe("signing out", () => {
  it("deletes nothing while a change is not on Drive, and names what would be lost", () => {
    const session = sessionWith(["hidden", "labels"]);
    expect(session.signOut()).toEqual({ ok: false, unsaved: ["hidden", "labels"] });
    expect(isReady()).toBe(true);
    expect(existsSync(join(dir, HIDDEN_FILE))).toBe(true);
  });

  it("deletes it when the user chose to sign out anyway", () => {
    const session = sessionWith(["hidden"]);
    expect(session.signOut(true)).toEqual({ ok: true });
    expect(isReady()).toBe(false);
    expect(existsSync(join(dir, HIDDEN_FILE))).toBe(false);
  });

  it("deletes it once everything is on Drive", () => {
    const session = sessionWith([]);
    expect(session.signOut()).toEqual({ ok: true });
    expect(existsSync(join(dir, HIDDEN_FILE))).toBe(false);
  });

  it("has nothing to save before a sign-out while locked", async () => {
    lockVault();
    const session = sessionWith(["labels"]);
    expect(await session.signOutSave(1000, true)).toEqual({ done: true, unsaved: [] });
  });

  it("records at a lock what is not on Drive, and a sign-out from the lock screen asks first", () => {
    const session = sessionWith(["labels", "hidden"]);
    session.lock();
    expect(isReady()).toBe(false);
    expect(readSignOutHold()).toEqual(["labels", "hidden"]);
    expect(session.signOut()).toEqual({ ok: false, unsaved: ["labels", "hidden"] });
    // The sealed files stay for an unlock, which saves them.
    expect(existsSync(join(dir, HIDDEN_FILE))).toBe(true);
  });

  it("deletes everything, the record too, when the user signs out anyway from the lock screen", () => {
    lockVault();
    writeSignOutHold(["settings"]);
    const session = sessionWith([]);
    expect(session.signOut(true)).toEqual({ ok: true });
    expect(existsSync(join(dir, HIDDEN_FILE))).toBe(false);
    expect(existsSync(join(dir, SIGN_OUT_HOLD_FILE))).toBe(false);
  });

  it("signs out from the lock screen at once when everything had reached Drive", () => {
    const session = sessionWith([]);
    session.lock();
    expect(existsSync(join(dir, SIGN_OUT_HOLD_FILE))).toBe(false);
    expect(session.signOut()).toEqual({ ok: true });
    expect(existsSync(join(dir, HIDDEN_FILE))).toBe(false);
  });
});
