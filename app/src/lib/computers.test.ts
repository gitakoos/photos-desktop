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
import { addFolderErrorKey, anyMoving, computerName, folderStatusText, folderSyncLine, isPortalPath, kindLabel, needsAttention, sameNamedComputer, shownFolderPath, thisPcFirst, type SyncedFolder } from "./computers";

const t = (key: string) => `[${key}]`;

describe("a computer's words", () => {
  it("names each system by its own word", () => {
    expect(kindLabel("windows")).toBe("computers.windows");
    expect(kindLabel("macos")).toBe("computers.macos");
    expect(kindLabel("linux")).toBe("computers.linux");
  });

  it("names a system it does not know as a computer", () => {
    expect(kindLabel("other")).toBe("computers.other");
  });

  it("shows the name Drive gives", () => {
    expect(computerName({ name: "Office PC" }, t)).toBe("Office PC");
  });

  it("shows the unnamed words when Drive gave no name", () => {
    expect(computerName({ name: "" }, t)).toBe("[computers.unnamed]");
  });
});

const tv = (key: string, vars?: Record<string, string | number>) => (vars ? `[${key} ${JSON.stringify(vars)}]` : `[${key}]`);

const folder = (extra: Partial<SyncedFolder>): SyncedFolder => ({
  id: "f1",
  name: "Docs",
  localPath: "C:/Users/me/Docs",
  driveFolderUid: "v~f1",
  state: "synced",
  progress: { filesTotal: 10, filesDone: 4, bytesTotal: 100, bytesDone: 40, same: 0, differs: 0, failed: 0 },
  differs: [],
  conflicts: [],
  ...extra,
});

describe("this PC among the computers", () => {
  const a = { uid: "a", name: "Laptop", kind: "windows" as const, rootFolderUid: "ra" };
  const b = { uid: "b", name: "Desk", kind: "windows" as const, rootFolderUid: "rb" };

  it("puts this PC first", () => {
    expect(thisPcFirst([a, b], b).map((d) => d.uid)).toEqual(["b", "a"]);
  });

  it("keeps the order when this PC is not added", () => {
    expect(thisPcFirst([a, b], null).map((d) => d.uid)).toEqual(["a", "b"]);
  });

  it("shows this PC even when the list was read before it was added", () => {
    expect(thisPcFirst([a], b).map((d) => d.uid)).toEqual(["b", "a"]);
  });
});

describe("a synced folder's status line", () => {
  it("counts the file it is on while it syncs", () => {
    expect(folderStatusText(folder({ state: "syncing" }), tv, true)).toBe('[computers.stateSyncing {"done":5,"total":10}]');
  });

  it("says it is looking while a run has nothing to move yet", () => {
    const looking = folder({ state: "syncing" });
    looking.progress = { ...looking.progress, filesTotal: 0, filesDone: 0 };
    expect(folderStatusText(looking, tv, true)).toBe("[computers.stateChecking]");
  });

  it("says it waits for the network, or for an answer about deletes", () => {
    expect(folderStatusText(folder({ state: "offline" }), tv, true)).toBe("[computers.stateOffline]");
    expect(folderStatusText(folder({ state: "held", held: { side: "drive", count: 25 } }), tv, true)).toBe("[computers.stateHeld]");
  });

  it("says synced, paused or waiting", () => {
    expect(folderStatusText(folder({ state: "synced" }), tv, true)).toBe("[computers.stateSynced]");
    expect(folderStatusText(folder({ state: "paused" }), tv, true)).toBe("[computers.statePaused]");
    expect(folderStatusText(folder({ state: "waiting" }), tv, true)).toBe("[computers.stateWaiting]");
  });

  it("names the problem of a folder in error", () => {
    expect(folderStatusText(folder({ state: "error", problem: "upload_failed" }), tv, true)).toBe('[computers.stateError {"message":"[computers.problemUploadFailed]"}]');
    expect(folderStatusText(folder({ state: "error", problem: "drive_missing" }), tv, false)).toBe('[computers.stateError {"message":"[computers.problemDriveMissing]"}]');
  });

  it("adds the conflicts and the paths left as they are", () => {
    const both = folder({ state: "synced", differs: ["a", "b"], conflicts: [{ rel: "x", copy: "y", atMs: 1 }] });

    expect(folderSyncLine(both, tv, true)).toBe('[computers.stateSynced] · [computers.conflictCount {"count":1}] · [computers.differs {"count":2}]');
  });

  it("gives the status alone when nothing differs", () => {
    expect(folderSyncLine(folder({ state: "paused" }), tv, true)).toBe("[computers.statePaused]");
  });

  it("uses the Linux words where they differ", () => {
    expect(folderStatusText(folder({ state: "error", problem: "local_missing" }), tv, true)).toBe('[computers.stateError {"message":"[computers.problemLocalMissing]"}]');
    expect(folderStatusText(folder({ state: "error", problem: "local_missing" }), tv, false)).toBe('[computers.stateError {"message":"[computers.problemLocalMissingLinux]"}]');
  });

  it("falls back to the general error for no problem named", () => {
    expect(folderStatusText(folder({ state: "error" }), tv, true)).toBe('[computers.stateError {"message":"[computers.problemFailed]"}]');
  });
});

describe("what needs a look", () => {
  it("counts the conflicts of every folder and lists the folders holding deletes", () => {
    const held = folder({ id: "h", state: "held", held: { side: "here", count: 30 } });
    const found = needsAttention([folder({ conflicts: [{ rel: "a", copy: "b", atMs: 1 }] }), held, folder({ conflicts: [{ rel: "c", copy: "d", atMs: 1 }] })]);

    expect(found.conflicts).toBe(2);
    expect(found.held.map((f) => f.id)).toEqual(["h"]);
  });
});

describe("following the synced folders", () => {
  it("asks again while a folder waits or syncs", () => {
    expect(anyMoving([folder({ state: "synced" }), folder({ state: "waiting" })])).toBe(true);
    expect(anyMoving([folder({ state: "syncing" })])).toBe(true);
  });

  it("stops asking once every folder has settled", () => {
    expect(anyMoving([folder({ state: "synced" }), folder({ state: "paused" }), folder({ state: "error" })])).toBe(false);
    expect(anyMoving([])).toBe(false);
  });
});

describe("a folder that could not be added", () => {
  it("names why", () => {
    expect(addFolderErrorKey(new Error("Error: ALREADY_SYNCED"))).toBe("computers.errAlreadySynced");
    expect(addFolderErrorKey("OVERLAPS")).toBe("computers.errOverlaps");
    expect(addFolderErrorKey("Error: NOT_EMPTY")).toBe("computers.errNotEmpty");
    expect(addFolderErrorKey(new Error("NOT_FOUND"))).toBe("computers.errNotFound");
  });

  it("falls back to the general words", () => {
    expect(addFolderErrorKey(new Error("network down"))).toBe("computers.addFolderFailed");
  });
});

describe("a synced folder's path as shown", () => {
  it("is the real path of a folder picked through the document portal", () => {
    expect(shownFolderPath("/run/user/0/doc/1289e594/PFP_sync", "/root/PFP_sync")).toBe("/root/PFP_sync");
  });

  it("is the folder's own name while its real path is not known, never the portal's path", () => {
    expect(shownFolderPath("/run/user/0/doc/1289e594/PFP_sync", null)).toBe("PFP_sync");
  });

  it("is the path itself for a folder of its own", () => {
    expect(shownFolderPath("C:\\Users\\me\\Pictures")).toBe("C:\\Users\\me\\Pictures");
    expect(shownFolderPath("/home/me/Pictures")).toBe("/home/me/Pictures");
  });
});

describe("isPortalPath", () => {
  it("knows the document portal's view of a folder", () => {
    expect(isPortalPath("/run/user/1000/doc/ab12/Photos")).toBe(true);
    expect(isPortalPath("/run/flatpak/doc/ab12/Photos")).toBe(true);
  });

  it("takes any other path for a folder of its own", () => {
    expect(isPortalPath("/home/me/Photos")).toBe(false);
    expect(isPortalPath("/run/user/1000/documents/Photos")).toBe(false);
  });
});

describe("a computer that may be this one added before", () => {
  const pcs = [
    { uid: "a", name: "Desktop-Home", kind: "windows" as const, rootFolderUid: "ra" },
    { uid: "b", name: "Desktop-Home", kind: "linux" as const, rootFolderUid: "rb" },
    { uid: "c", name: "Laptop", kind: "windows" as const, rootFolderUid: "rc" },
  ];

  it("finds the computer of this kind under this computer's name, case aside", () => {
    expect(sameNamedComputer(pcs, " desktop-home ", "windows")?.uid).toBe("a");
  });

  it("finds none of another kind or another name", () => {
    expect(sameNamedComputer(pcs, "Desktop-Home", "macos")).toBeNull();
    expect(sameNamedComputer(pcs, "Office", "windows")).toBeNull();
  });
});
