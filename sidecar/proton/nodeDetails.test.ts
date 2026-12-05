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

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { authorCheck, detailsJson, nodeDetails, saveDetails } from "./nodeDetails.ts";

const CREATED = new Date("2026-03-04T10:20:30.000Z");
const CHANGED = new Date("2026-05-06T07:08:09.000Z");
const FILE_TIME = new Date("2025-12-24T18:00:00.000Z");

function fileNode() {
  return {
    uid: "vol~file1",
    parentUid: "vol~folder1",
    name: { ok: true, value: "Holiday.jpg" },
    keyAuthor: { ok: true, value: "owner@example.test" },
    nameAuthor: { ok: true, value: "renamer@example.test" },
    directRole: "admin",
    ownedBy: { email: "owner@example.test" },
    type: "file",
    mediaType: "image/jpeg",
    isShared: true,
    isSharedByUrl: false,
    creationTime: CREATED,
    modificationTime: CHANGED,
    totalStorageSize: 2_100_000,
    treeEventScopeId: "scope",
    activeRevision: {
      uid: "rev1",
      state: "active",
      creationTime: CHANGED,
      contentAuthor: { ok: false, error: { claimedAuthor: "uploader@example.test", error: "Signature by uploader@example.test is invalid" } },
      storageSize: 2_048_576,
      isImported: true,
      claimedSize: 2_000_000,
      claimedModificationTime: FILE_TIME,
      claimedDigests: { sha1: "a9993e364706816aba3e25717850c26c9cd0d89d", sha1Verified: true },
      claimedAdditionalMetadata: { Location: { Latitude: 47.5, Longitude: 19.04 } },
    },
  };
}

function folderNode() {
  return {
    uid: "vol~folder1",
    parentUid: "vol~root",
    name: { ok: true, value: "02 - Papers" },
    keyAuthor: { ok: true, value: "owner@example.test" },
    nameAuthor: { ok: true, value: "owner@example.test" },
    directRole: "admin",
    type: "folder",
    isShared: false,
    creationTime: CREATED,
    modificationTime: CHANGED,
    folder: { isImported: false },
  };
}

describe("authorCheck", () => {
  it("keeps the verified address", () => {
    expect(authorCheck({ ok: true, value: "a@example.test" })).toEqual({ ok: true, value: "a@example.test" });
  });

  it("reads an anonymous signer as verified with no address", () => {
    expect(authorCheck({ ok: true, value: null })).toEqual({ ok: true, value: null });
  });

  it("keeps only the claimed address of a failed check", () => {
    expect(authorCheck({ ok: false, error: { claimedAuthor: "b@example.test", error: "bad" } })).toEqual({ ok: false, claimed: "b@example.test" });
  });

  it("reads a missing author as a failed check with no claim", () => {
    expect(authorCheck(undefined)).toEqual({ ok: false, claimed: null });
  });
});

describe("nodeDetails", () => {
  it("gives a file's signers, sizes, times, digest and Easy Switch flag", () => {
    expect(nodeDetails(fileNode())).toEqual({
      uid: "vol~file1",
      name: "Holiday.jpg",
      type: "file",
      mediaType: "image/jpeg",
      keyAuthor: { ok: true, value: "owner@example.test" },
      nameAuthor: { ok: true, value: "renamer@example.test" },
      contentAuthor: { ok: false, claimed: "uploader@example.test" },
      isShared: true,
      creationTime: CREATED.getTime(),
      claimedModificationTime: FILE_TIME.getTime(),
      storageSize: 2_048_576,
      claimedSize: 2_000_000,
      sha1: "a9993e364706816aba3e25717850c26c9cd0d89d",
      sha1Verified: true,
      imported: true,
    });
  });

  it("gives a folder no content signer and no sizes", () => {
    expect(nodeDetails(folderNode())).toEqual({
      uid: "vol~folder1",
      name: "02 - Papers",
      type: "folder",
      keyAuthor: { ok: true, value: "owner@example.test" },
      nameAuthor: { ok: true, value: "owner@example.test" },
      isShared: false,
      creationTime: CREATED.getTime(),
      imported: false,
    });
  });

  it("leaves out the content signer of a file whose revision could not be read", () => {
    const node = { ...fileNode(), activeRevision: { ok: false, error: new Error("decrypt") } };
    expect(nodeDetails(node).contentAuthor).toBeUndefined();
  });

  it("falls back to the total stored size when the revision has none", () => {
    const node = fileNode();
    const { storageSize: _, ...revision } = node.activeRevision;
    expect(nodeDetails({ ...node, activeRevision: revision }).storageSize).toBe(2_100_000);
  });
});

describe("detailsJson", () => {
  it("writes a folder with the keys Drive's own details give", () => {
    expect(detailsJson(folderNode(), true)).toEqual({
      uid: "vol~folder1",
      parentUid: "vol~root",
      name: "02 - Papers",
      keyAuthor: { ok: true, value: "owner@example.test" },
      nameAuthor: { ok: true, value: "owner@example.test" },
      directRole: "admin",
      type: "folder",
      isShared: false,
      creationTime: "2026-03-04T10:20:30.000Z",
      modificationTime: "2026-05-06T07:08:09.000Z",
      folder: { isImported: false },
    });
  });

  it("keeps a failed signer's claim and reason in the full data", () => {
    const revision = detailsJson(fileNode(), true).activeRevision as Record<string, unknown>;
    expect(revision.contentAuthor).toEqual({
      ok: false,
      error: { claimedAuthor: "uploader@example.test", error: "Signature by uploader@example.test is invalid" },
    });
  });

  it("writes the file without names, addresses or digest when sensitive data is left out", () => {
    expect(detailsJson(fileNode(), false)).toEqual({
      uid: "vol~file1",
      parentUid: "vol~folder1",
      keyAuthor: { ok: true },
      nameAuthor: { ok: true },
      directRole: "admin",
      type: "file",
      mediaType: "image/jpeg",
      isShared: true,
      isSharedByUrl: false,
      creationTime: "2026-03-04T10:20:30.000Z",
      modificationTime: "2026-05-06T07:08:09.000Z",
      totalStorageSize: 2_100_000,
      activeRevision: {
        uid: "rev1",
        creationTime: "2026-05-06T07:08:09.000Z",
        contentAuthor: { ok: false },
        storageSize: 2_048_576,
        claimedSize: 2_000_000,
        claimedModificationTime: "2025-12-24T18:00:00.000Z",
        isImported: true,
      },
    });
  });

  it("never carries an address anywhere in the copy without sensitive data", () => {
    expect(JSON.stringify(detailsJson(fileNode(), false))).not.toContain("@");
  });

  it("never carries the owner, the extra metadata or the event scope", () => {
    const json = JSON.stringify(detailsJson(fileNode(), true));
    expect(json).not.toContain("ownedBy");
    expect(json).not.toContain("Latitude");
    expect(json).not.toContain("scope");
  });
});

describe("saveDetails", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("writes the JSON to the file picked", async () => {
    dir = mkdtempSync(join(tmpdir(), "pfp-details-"));
    const saved = await saveDetails(folderNode(), join(dir, "Papers-details.json"), false);
    expect(JSON.parse(readFileSync(saved.path, "utf8")).uid).toBe("vol~folder1");
  });

  it("replaces a file the user chose to overwrite", async () => {
    dir = mkdtempSync(join(tmpdir(), "pfp-details-"));
    const path = join(dir, "details.json");
    writeFileSync(path, "old");
    await saveDetails(folderNode(), path, false);
    expect(readFileSync(path, "utf8").startsWith("{")).toBe(true);
  });

  it("refuses a file in a folder that does not exist", async () => {
    await expect(saveDetails(folderNode(), join(tmpdir(), "pfp-details-missing-dir", "a.json"), true)).rejects.toThrow("NOT_FOUND");
  });

  it("refuses a relative path", async () => {
    await expect(saveDetails(folderNode(), "details.json", true)).rejects.toThrow("NOT_FOUND");
  });

  it("refuses a file that is not JSON", async () => {
    dir = mkdtempSync(join(tmpdir(), "pfp-details-"));
    await expect(saveDetails(folderNode(), join(dir, "startup.cmd"), true)).rejects.toThrow("NOT_FOUND");
  });
});
