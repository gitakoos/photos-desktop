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

import { describe, expect, it } from "vitest";
import { planAlbumShareRecipient, shareAlbum } from "./sharing.ts";

const OWN = "vol-own";
const FOREIGN = "vol-theirs";
const ROOT = `${OWN}~root`;
const ALBUM = `${OWN}~album-1`;

type Call = { method: string; args: any[] };

const empty = () => ({
  members: [],
  protonInvitations: [],
  nonProtonInvitations: [],
  urlAccess: undefined,
  editorsCanShare: false,
});

function makeAlbum(
  opts: {
    sharing?: any;
    type?: string;
    fail?: (email: string, batch: boolean) => unknown;
    failAfterBatch?: () => unknown;
  } = {},
) {
  const calls: Call[] = [];
  let sharing = opts.sharing;
  const photos: any = {
    calls,
    getNode: async (uid: string) => {
      calls.push({ method: "getNode", args: [uid] });
      return { uid, type: opts.type ?? "album" };
    },
    getMyPhotosRootFolder: async () => ({ uid: ROOT }),
    getSharingInfo: async (uid: string) => {
      calls.push({ method: "getSharingInfo", args: [uid] });
      return sharing;
    },
    shareNode: async (uid: string, settings: any) => {
      calls.push({ method: "shareNode", args: [uid, settings] });
      const users: any[] = settings.users ?? [];
      if (!sharing) sharing = empty();
      for (const user of users) {
        const failure = opts.fail?.(user.email, users.length > 1);
        if (failure) throw failure;
        const role = user.role ?? "viewer";
        // Match the SDK's exact-case lookup on purpose: the bulk planner must send the stored
        // address, not the casing the person typed.
        const lists = ["members", "protonInvitations", "nonProtonInvitations"] as const;
        let found = false;
        for (const list of lists) {
          for (const entry of sharing[list]) {
            if (entry.inviteeEmail !== user.email) continue;
            entry.role = role;
            found = true;
          }
        }
        if (!found) {
          sharing.protonInvitations.push({
            uid: `new-${sharing.protonInvitations.length + 1}`,
            inviteeEmail: user.email,
            role,
          });
        }
      }
      if (users.length > 1 && opts.failAfterBatch) throw opts.failAfterBatch();
      return sharing;
    },
  };
  return photos;
}

const writes = (client: any) => client.calls.filter((c: Call) => c.method === "shareNode");

describe("planning one bulk recipient", () => {
  it("invites an address not on the album", () => {
    expect(planAlbumShareRecipient(undefined, "new@example.com", "editor")).toEqual({
      action: "invite",
      email: "new@example.com",
      role: null,
    });
  });

  it("does nothing when the person already has the requested role", () => {
    const current = { ...empty(), members: [{ inviteeEmail: "a@example.com", role: "viewer" }] };
    expect(planAlbumShareRecipient(current, "a@example.com", "viewer")).toEqual({
      action: "unchanged",
      email: "a@example.com",
      role: "viewer",
    });
  });

  it("promotes a viewer to editor", () => {
    const current = { ...empty(), protonInvitations: [{ inviteeEmail: "A@Example.com", role: "viewer" }] };
    expect(planAlbumShareRecipient(current, "a@example.com", "editor")).toEqual({
      action: "promote",
      email: "A@Example.com",
      role: "editor",
      previousRole: "viewer",
    });
  });

  it("keeps an editor when viewer access was requested", () => {
    const current = { ...empty(), members: [{ inviteeEmail: "a@example.com", role: "editor" }] };
    expect(planAlbumShareRecipient(current, "a@example.com", "viewer")).toEqual({
      action: "keptHigher",
      email: "a@example.com",
      role: "editor",
    });
  });

  it("keeps an admin at either requested role", () => {
    const current = { ...empty(), members: [{ inviteeEmail: "a@example.com", role: "admin" }] };
    expect(planAlbumShareRecipient(current, "a@example.com", "editor").action).toBe("keptHigher");
    expect(planAlbumShareRecipient(current, "a@example.com", "viewer").role).toBe("admin");
  });

  it("locks a registered external invitation rather than making a duplicate Proton one", () => {
    const current = {
      ...empty(),
      nonProtonInvitations: [{ inviteeEmail: "a@example.com", role: "viewer", state: "userRegistered" }],
    };
    expect(planAlbumShareRecipient(current, "a@example.com", "editor")).toEqual({
      action: "locked",
      email: "a@example.com",
      role: "viewer",
    });
  });

  it("leaves a registered external invitation alone when its existing role is already enough", () => {
    const viewer = {
      ...empty(),
      nonProtonInvitations: [{ inviteeEmail: "a@example.com", role: "viewer", state: "userRegistered" }],
    };
    expect(planAlbumShareRecipient(viewer, "a@example.com", "viewer")).toEqual({
      action: "unchanged",
      email: "a@example.com",
      role: "viewer",
    });

    const editor = {
      ...empty(),
      nonProtonInvitations: [{ inviteeEmail: "a@example.com", role: "editor", state: "userRegistered" }],
    };
    expect(planAlbumShareRecipient(editor, "a@example.com", "viewer")).toEqual({
      action: "keptHigher",
      email: "a@example.com",
      role: "editor",
    });
  });

  it("locks an ambiguous address instead of choosing a row to rewrite", () => {
    const current = {
      ...empty(),
      members: [{ inviteeEmail: "a@example.com", role: "editor" }],
      protonInvitations: [{ inviteeEmail: "A@example.com", role: "viewer" }],
    };
    expect(planAlbumShareRecipient(current, "a@example.com", "editor")).toEqual({
      action: "locked",
      email: "a@example.com",
      role: "editor",
    });
  });

  it("locks an entry whose role cannot be read rather than assuming viewer", () => {
    const current = { ...empty(), members: [{ inviteeEmail: "a@example.com" }] };
    expect(planAlbumShareRecipient(current, "a@example.com", "viewer")).toEqual({
      action: "locked",
      email: "a@example.com",
      role: "unknown",
    });
  });
});

describe("adding people to an album", () => {
  it("invites only new people and promotes viewers without downgrading editors", async () => {
    const client = makeAlbum({
      sharing: {
        ...empty(),
        members: [
          { inviteeEmail: "editor@example.com", role: "editor" },
          { inviteeEmail: "viewer@example.com", role: "viewer" },
        ],
      },
    });
    const run = await shareAlbum(
      client,
      ALBUM,
      ["new@example.com", "editor@example.com", "viewer@example.com"],
      "viewer",
      "Welcome",
    );
    expect(run).toEqual({
      uid: ALBUM,
      recipients: [
        { email: "new@example.com", role: "viewer", action: "invited" },
        { email: "editor@example.com", role: "editor", action: "keptHigher" },
        { email: "viewer@example.com", role: "viewer", action: "unchanged" },
      ],
    });
    expect(writes(client)).toHaveLength(1);
    expect(writes(client)[0].args[1]).toEqual({
      users: [{ email: "new@example.com", role: "viewer" }],
      emailOptions: { clearTextMessage: "Welcome" },
    });
  });

  it("promotes with the stored casing and does not email the existing person again", async () => {
    const client = makeAlbum({
      sharing: { ...empty(), protonInvitations: [{ inviteeEmail: "Mixed@Example.com", role: "viewer" }] },
    });
    const run = await shareAlbum(client, ALBUM, ["mixed@example.com"], "editor", "Again");
    expect(run.recipients).toEqual([{ email: "mixed@example.com", role: "editor", action: "promoted" }]);
    expect(writes(client)).toHaveLength(1);
    expect(writes(client)[0].args[1]).toEqual({
      users: [{ email: "Mixed@Example.com", role: "editor" }],
    });
  });

  it("sends every actionable recipient in one SDK call and leaves the others out", async () => {
    const client = makeAlbum({
      sharing: {
        ...empty(),
        members: [{ inviteeEmail: "same@example.com", role: "editor" }],
        protonInvitations: [{ inviteeEmail: "Mixed@Example.com", role: "viewer" }],
        nonProtonInvitations: [{ inviteeEmail: "locked@example.com", role: "viewer", state: "userRegistered" }],
      },
    });
    const run = await shareAlbum(
      client,
      ALBUM,
      ["new@example.com", "same@example.com", "mixed@example.com", "locked@example.com"],
      "editor",
      "One call",
    );
    expect(run.recipients).toEqual([
      { email: "new@example.com", role: "editor", action: "invited" },
      { email: "same@example.com", role: "editor", action: "unchanged" },
      { email: "mixed@example.com", role: "editor", action: "promoted" },
      { email: "locked@example.com", role: "viewer", action: "locked" },
    ]);
    expect(writes(client)).toHaveLength(1);
    expect(writes(client)[0].args[1]).toEqual({
      users: [
        { email: "new@example.com", role: "editor" },
        { email: "Mixed@Example.com", role: "editor" },
      ],
      emailOptions: { clearTextMessage: "One call" },
    });
  });

  it("falls back one by one when a batched call stops at a refused recipient", async () => {
    const client = makeAlbum({
      fail: (email) => (email === "bob@example.com" ? new Error("refused") : undefined),
    });
    const run = await shareAlbum(
      client,
      ALBUM,
      ["alice@example.com", "bob@example.com", "carol@example.com"],
      "viewer",
      "Welcome",
    );
    expect(run.recipients).toEqual([
      { email: "alice@example.com", role: "viewer", action: "invited" },
      { email: "bob@example.com", role: null, action: "failed", error: "SHARE_FAILED" },
      { email: "carol@example.com", role: "viewer", action: "invited" },
    ]);
    expect(writes(client)).toHaveLength(3);
    expect(writes(client)[0].args[1].users).toHaveLength(3);
    expect(writes(client)[2].args[1]).toEqual({
      users: [{ email: "carol@example.com", role: "viewer" }],
      emailOptions: { clearTextMessage: "Welcome" },
    });
  });

  it("keeps the original actions when the batch applied everyone before its response failed", async () => {
    const client = makeAlbum({ failAfterBatch: () => new Error("response lost") });
    const run = await shareAlbum(client, ALBUM, ["alice@example.com", "bob@example.com"], "viewer");
    expect(run.recipients).toEqual([
      { email: "alice@example.com", role: "viewer", action: "invited" },
      { email: "bob@example.com", role: "viewer", action: "invited" },
    ]);
    expect(writes(client)).toHaveLength(1);
  });

  it("stops its per-recipient fallback when the connection drops", async () => {
    const offline = Object.assign(new Error("offline"), { name: "ConnectionError" });
    const client = makeAlbum({
      fail: (email, batch) => {
        if (batch) return new Error("batch refused");
        if (email === "bob@example.com") return offline;
      },
    });
    const run = await shareAlbum(
      client,
      ALBUM,
      ["alice@example.com", "bob@example.com", "carol@example.com"],
      "viewer",
    );
    expect(run.recipients).toEqual([
      { email: "alice@example.com", role: "viewer", action: "invited" },
      { email: "bob@example.com", role: null, action: "failed", error: "SHARE_OFFLINE" },
      { email: "carol@example.com", role: null, action: "failed", error: "SHARE_OFFLINE" },
    ]);
    expect(writes(client).map((call: Call) => call.args[1].users[0].email)).toEqual([
      "alice@example.com",
      "alice@example.com",
      "bob@example.com",
    ]);
  });

  it("marks actionable recipients offline when the one SDK call drops", async () => {
    const offline = Object.assign(new Error("offline"), { name: "ConnectionError" });
    const client = makeAlbum({ fail: () => offline });
    const run = await shareAlbum(
      client,
      ALBUM,
      ["one@example.com", "two@example.com", "three@example.com"],
      "viewer",
    );
    expect(run.recipients.every((r) => r.action === "failed" && r.error === "SHARE_OFFLINE")).toBe(true);
    expect(writes(client)).toHaveLength(1);
  });

  it("refuses an album the user does not own before asking for its sharing state", async () => {
    const client = makeAlbum();
    await expect(shareAlbum(client, `${FOREIGN}~album-2`, ["a@example.com"], "viewer")).rejects.toThrow(
      "SHARE_NOT_OWNED",
    );
    expect(client.calls.some((c: Call) => c.method === "getSharingInfo" || c.method === "shareNode")).toBe(false);
  });

  it("applies only to albums", async () => {
    const client = makeAlbum({ type: "photo" });
    await expect(shareAlbum(client, ALBUM, ["a@example.com"], "viewer")).rejects.toThrow("SHARE_NOT_ALBUM");
    expect(writes(client)).toHaveLength(0);
  });

  it("does no work when the call was already cancelled", async () => {
    const stop = new AbortController();
    stop.abort();
    const client = makeAlbum();
    await expect(shareAlbum(client, ALBUM, ["a@example.com"], "viewer", undefined, stop.signal)).rejects.toThrow();
    expect(client.calls).toHaveLength(0);
  });
});
