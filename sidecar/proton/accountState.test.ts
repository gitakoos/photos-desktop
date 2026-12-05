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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@protontech/drive-sdk/dist/protonDrivePhotosClient.js", () => ({ ProtonDrivePhotosClient: class {} }));
vi.mock("./api.ts", async (original) => {
  const real = await original<typeof import("./api.ts")>();
  return {
    ...real,
    ProtonApi: {
      ...real.ProtonApi,
      getUser: async () => ({ User: { ID: "user-a", Keys: [] } }),
      getAddresses: async () => ({ Addresses: [] }),
    },
  };
});

import {
  ACCOUNT_STATE_DIR,
  STATE_OWNER_FILE,
  accountTag,
  adoptAccountState,
  setAsideAccountState,
  stateOwner,
  takeBackAccountState,
} from "./accountState.ts";
import { setHostWriter } from "./hostCall.ts";
import { ProtonSession } from "./session.ts";
import { initStore } from "./store.ts";
import { createDeviceVault, lockVault, setVaultMetaKey } from "./vault.ts";

const GROUPS = [["synced_albums.txt"], ["mount_mode.txt", "mount_kept.txt"]] as const;
const A = accountTag("user-a")!;
const B = accountTag("user-b")!;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pfp-account-state-"));
});

afterEach(() => {
  setHostWriter(null);
  lockVault();
  rmSync(dir, { recursive: true, force: true });
});

const live = (name: string) => join(dir, name);
const aside = (tag: string, name: string) => join(dir, ACCOUNT_STATE_DIR, tag, name);
const read = (path: string) => readFileSync(path, "utf8");

function chooseKeepAll(): void {
  writeFileSync(live("synced_albums.txt"), "album-1");
  writeFileSync(live("mount_mode.txt"), "all");
  writeFileSync(live("mount_kept.txt"), "photo-1\nphoto-2");
}

describe("the account tag", () => {
  it("is the same for the same account and differs between accounts", () => {
    expect(accountTag("user-a")).toBe(A);
    expect(A).not.toBe(B);
  });

  it("does not carry the user id", () => {
    expect(A).toMatch(/^[0-9a-f]{64}$/);
    expect(A).not.toContain("user-a");
  });

  it("is not made for a missing user id", () => {
    expect(accountTag(undefined)).toBeNull();
    expect(accountTag("")).toBeNull();
  });

  it("is not read from an owner file that holds something else", () => {
    writeFileSync(live(STATE_OWNER_FILE), "user-a");
    expect(stateOwner(dir)).toBeNull();
  });
});

describe("the account's keep-on-this-PC files", () => {
  it("go aside at sign-out and come back as they were for the same account", () => {
    chooseKeepAll();
    setAsideAccountState(dir, A, GROUPS);
    expect(existsSync(live("mount_mode.txt"))).toBe(false);

    expect(takeBackAccountState(dir, A, GROUPS)).toBe(2);

    expect(read(live("synced_albums.txt"))).toBe("album-1");
    expect(read(live("mount_mode.txt"))).toBe("all");
    expect(read(live("mount_kept.txt"))).toBe("photo-1\nphoto-2");
    expect(existsSync(join(dir, ACCOUNT_STATE_DIR, A))).toBe(false);
  });

  it("give another account signing in nothing, and stay for their own account", () => {
    chooseKeepAll();
    setAsideAccountState(dir, A, GROUPS);

    adoptAccountState(dir, B, GROUPS);

    expect(existsSync(live("synced_albums.txt"))).toBe(false);
    expect(existsSync(live("mount_mode.txt"))).toBe(false);
    expect(read(aside(A, "mount_mode.txt"))).toBe("all");
  });

  it("go aside under the previous account when another account signs in over them", () => {
    adoptAccountState(dir, A, GROUPS);
    chooseKeepAll();

    expect(adoptAccountState(dir, B, GROUPS)).toBe(true);

    expect(existsSync(live("mount_kept.txt"))).toBe(false);
    expect(read(aside(A, "mount_kept.txt"))).toBe("photo-1\nphoto-2");
    expect(stateOwner(dir)).toBe(B);
  });

  it("come back to the account that signs in after its own sign-out", () => {
    adoptAccountState(dir, A, GROUPS);
    chooseKeepAll();
    setAsideAccountState(dir, A, GROUPS);
    rmSync(live(STATE_OWNER_FILE));

    expect(adoptAccountState(dir, A, GROUPS)).toBe(true);

    expect(read(live("mount_mode.txt"))).toBe("all");
    expect(stateOwner(dir)).toBe(A);
  });

  it("are left alone when the account they belong to resumes", () => {
    adoptAccountState(dir, A, GROUPS);
    chooseKeepAll();

    expect(adoptAccountState(dir, A, GROUPS)).toBe(false);

    expect(read(live("mount_mode.txt"))).toBe("all");
  });

  it("keep a choice made again since the sign-in, and drop the set-aside copy", () => {
    writeFileSync(live("mount_mode.txt"), "all");
    setAsideAccountState(dir, A, GROUPS);
    writeFileSync(live("mount_mode.txt"), "new");

    expect(takeBackAccountState(dir, A, GROUPS)).toBe(0);

    expect(read(live("mount_mode.txt"))).toBe("new");
    expect(existsSync(join(dir, ACCOUNT_STATE_DIR, A))).toBe(false);
  });

  it("come back as a whole group or not at all", () => {
    writeFileSync(live("mount_mode.txt"), "all");
    writeFileSync(live("mount_kept.txt"), "photo-1");
    setAsideAccountState(dir, A, GROUPS);
    writeFileSync(live("mount_kept.txt"), "photo-9");

    takeBackAccountState(dir, A, GROUPS);

    expect(existsSync(live("mount_mode.txt"))).toBe(false);
    expect(read(live("mount_kept.txt"))).toBe("photo-9");
  });

  it("stay set aside when a second sign-out finds none of them", () => {
    chooseKeepAll();
    setAsideAccountState(dir, A, GROUPS);

    expect(setAsideAccountState(dir, A, GROUPS)).toBe(false);

    expect(read(aside(A, "mount_mode.txt"))).toBe("all");
    expect(read(aside(A, "synced_albums.txt"))).toBe("album-1");
  });

  it("set aside by a later sign-out replace the earlier ones of their group", () => {
    writeFileSync(live("mount_mode.txt"), "all");
    writeFileSync(live("mount_kept.txt"), "photo-1");
    setAsideAccountState(dir, A, GROUPS);
    writeFileSync(live("mount_mode.txt"), "new");

    setAsideAccountState(dir, A, GROUPS);

    expect(read(aside(A, "mount_mode.txt"))).toBe("new");
    expect(existsSync(aside(A, "mount_kept.txt"))).toBe(false);
  });
});

describe("signing out", () => {
  beforeEach(() => {
    initStore(dir);
    setVaultMetaKey("33".repeat(32));
    createDeviceVault();
  });

  function signedOut(): void {
    const session = new ProtonSession() as any;
    session.backup = { unsaved: () => [], stop: () => {}, getStatus: () => ({ on: false }) };
    expect(session.signOut(true)).toEqual({ ok: true });
  }

  it("sets the keep-on-this-PC choices aside under the account that signed out", () => {
    writeFileSync(live(STATE_OWNER_FILE), A);
    writeFileSync(live("synced_albums.txt"), "album-1");
    writeFileSync(live("mount_mode.txt"), "all");
    writeFileSync(live("mount_freed.txt"), "photo-3");

    signedOut();

    expect(existsSync(live("synced_albums.txt"))).toBe(false);
    expect(existsSync(live("mount_mode.txt"))).toBe(false);
    expect(existsSync(live("mount_freed.txt"))).toBe(false);
    expect(existsSync(live(STATE_OWNER_FILE))).toBe(false);
    expect(read(aside(A, "synced_albums.txt"))).toBe("album-1");
    expect(read(aside(A, "mount_mode.txt"))).toBe("all");
    expect(read(aside(A, "mount_freed.txt"))).toBe("photo-3");
  });

  it("sets the photos removed from this PC only aside with the account's other keep choices", () => {
    writeFileSync(live(STATE_OWNER_FILE), A);
    writeFileSync(live("mount_mode.txt"), "all");
    writeFileSync(live("mount_removed.txt"), "photo-4");

    signedOut();

    expect(existsSync(live("mount_removed.txt"))).toBe(false);
    expect(read(aside(A, "mount_removed.txt"))).toBe("photo-4");
  });

  it("deletes the library snapshot and the trash requests left instead of setting them aside", () => {
    writeFileSync(live(STATE_OWNER_FILE), A);
    writeFileSync(live("mount_seen.txt"), "photo-1");
    writeFileSync(live("mount_untrashed.txt"), "photo-2");

    signedOut();

    expect(existsSync(live("mount_seen.txt"))).toBe(false);
    expect(existsSync(live("mount_untrashed.txt"))).toBe(false);
    expect(existsSync(aside(A, "mount_seen.txt"))).toBe(false);
    expect(existsSync(aside(A, "mount_untrashed.txt"))).toBe(false);
  });

  it("deletes them when nothing names the account they belong to", () => {
    writeFileSync(live("synced_albums.txt"), "album-1");
    writeFileSync(live("mount_mode.txt"), "all");

    signedOut();

    expect(existsSync(live("synced_albums.txt"))).toBe(false);
    expect(existsSync(live("mount_mode.txt"))).toBe(false);
    expect(existsSync(join(dir, ACCOUNT_STATE_DIR))).toBe(false);
  });

  it("sets them aside also from the lock screen", () => {
    writeFileSync(live(STATE_OWNER_FILE), A);
    writeFileSync(live("mount_kept.txt"), "photo-1");
    lockVault();

    signedOut();

    expect(existsSync(live("mount_kept.txt"))).toBe(false);
    expect(read(aside(A, "mount_kept.txt"))).toBe("photo-1");
  });
});

describe("signing in", () => {
  beforeEach(() => {
    initStore(dir);
  });

  function signingIn(): any {
    const session = new ProtonSession() as any;
    session.session = { uid: "s1", accessToken: "access", refreshToken: "refresh" };
    session.method = "browser";
    return session;
  }

  /** The account Proton names by `tag`, built without the keys a real sign-in opens. */
  function signingInAs(tag: string): any {
    const session = signingIn();
    session.buildAccount = async () => {
      session.signingTag = tag;
      return { getOwnPrimaryAddress: async () => ({ email: "a@example.com" }) };
    };
    return session;
  }

  it("names the account by the user id Proton answers with", async () => {
    const session = signingIn();

    await expect(session.buildAccount()).rejects.toThrow();

    expect(session.signingTag).toBe(A);
  });

  it("gives the same account its keep-on-this-PC choices back and tells the host", async () => {
    setAsideOne(A, "mount_mode.txt", "all");
    const notices: string[] = [];
    setHostWriter((line) => notices.push(JSON.parse(line).notice));
    const session = signingInAs(A);

    expect(await session.finishLogin()).toEqual({ status: "ok", email: "a@example.com" });
    clearInterval(session.sessionWatch);

    expect(read(live("mount_mode.txt"))).toBe("all");
    expect(notices).toEqual(["accountStateChanged"]);
  });

  it("gives another account none of them", async () => {
    setAsideOne(A, "mount_mode.txt", "all");
    const session = signingInAs(B);

    expect(await session.finishLogin()).toEqual({ status: "ok", email: "a@example.com" });
    clearInterval(session.sessionWatch);

    expect(existsSync(live("mount_mode.txt"))).toBe(false);
    expect(read(aside(A, "mount_mode.txt"))).toBe("all");
  });

  it("tells the host nothing when nothing moved", () => {
    const notices: string[] = [];
    setHostWriter((line) => notices.push(JSON.parse(line).notice));
    const session = new ProtonSession() as any;
    session.signingTag = A;

    session.adoptHostState();

    expect(notices).toEqual([]);
    expect(stateOwner(dir)).toBe(A);
  });
});

function setAsideOne(tag: string, name: string, text: string): void {
  writeFileSync(live(name), text);
  setAsideAccountState(dir, tag, [[name]]);
}
