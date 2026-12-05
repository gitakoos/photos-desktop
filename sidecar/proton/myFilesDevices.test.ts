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

import { deviceEntryOf, listDevices } from "./myFilesDevices.ts";

const named = (value: string) => ({ ok: true, value });

function devicesClient(devices: unknown[], failAfter?: number) {
  return {
    iterateDevices: async function* () {
      let i = 0;
      for (const d of devices) {
        if (failAfter !== undefined && i++ === failAfter) throw new Error("network down");
        yield d;
      }
    },
  };
}

describe("deviceEntryOf", () => {
  it("maps a Windows computer with its sync time", () => {
    const entry = deviceEntryOf({
      uid: "v~d1",
      type: "Windows",
      name: named("Office PC"),
      rootFolderUid: "v~r1",
      creationTime: new Date("2026-01-02T00:00:00Z"),
      lastSyncTime: new Date("2026-11-30T10:00:00Z"),
      shareId: "s1",
    });

    expect(entry).toEqual({
      uid: "v~d1",
      name: "Office PC",
      kind: "windows",
      rootFolderUid: "v~r1",
      createdMs: 1767312000000,
      lastSyncMs: 1796032800000,
    });
  });

  it("leaves out a sync time Drive does not know", () => {
    const entry = deviceEntryOf({ uid: "v~d2", type: "MacOS", name: named("Mac"), rootFolderUid: "v~r2", creationTime: new Date(0) });

    expect(entry).toEqual({ uid: "v~d2", name: "Mac", kind: "macos", rootFolderUid: "v~r2" });
  });

  it("gives an empty name when the name could not be decrypted", () => {
    const entry = deviceEntryOf({ uid: "v~d3", type: "Linux", name: { ok: false, error: new Error("bad key") }, rootFolderUid: "v~r3" });

    expect(entry?.name).toBe("");
    expect(entry?.kind).toBe("linux");
  });

  it("shows Drive's placeholder for a name that is not valid", () => {
    const entry = deviceEntryOf({ uid: "v~d4", type: "Linux", name: { ok: false, error: { name: "Laptop?", error: "slash" } }, rootFolderUid: "v~r4" });

    expect(entry?.name).toBe("Laptop?");
  });

  it("gives an empty name when there is none at all", () => {
    expect(deviceEntryOf({ uid: "v~d5", type: "Windows", rootFolderUid: "v~r5" })?.name).toBe("");
  });

  it("marks a type it does not know as other", () => {
    expect(deviceEntryOf({ uid: "v~d6", type: "ChromeOS", name: named("Book"), rootFolderUid: "v~r6" })?.kind).toBe("other");
  });

  it("skips a device without a uid", () => {
    expect(deviceEntryOf({ type: "Windows", name: named("X") })).toBeNull();
  });
});

describe("listDevices", () => {
  it("lists computers by name with unnamed ones last", async () => {
    const client = devicesClient([
      { uid: "v~c", type: "Windows", name: { ok: false, error: new Error("x") }, rootFolderUid: "v~rc" },
      { uid: "v~b", type: "Linux", name: named("desk 10"), rootFolderUid: "v~rb" },
      { uid: "v~a", type: "MacOS", name: named("Desk 9"), rootFolderUid: "v~ra" },
    ]);

    const list = await listDevices(client);

    expect(list.map((d) => d.uid)).toEqual(["v~a", "v~b", "v~c"]);
  });

  it("gives an empty list for an account with no computers", async () => {
    expect(await listDevices(devicesClient([]))).toEqual([]);
  });

  it("fails as a whole when the walk breaks midway", async () => {
    const client = devicesClient([{ uid: "v~a", type: "Windows", name: named("A"), rootFolderUid: "v~ra" }, { uid: "v~b" }], 1);

    await expect(listDevices(client)).rejects.toThrow("network down");
  });
});
