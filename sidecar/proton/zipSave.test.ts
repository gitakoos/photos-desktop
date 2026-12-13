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

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import yauzl from "yauzl";

import { cancelSaveZip, getZipSaveStatus, resetZipSaveState, startSaveZip, uniqueEntryName, zipPasswordUsable } from "./zipSave.ts";

function names(path: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: false }, (err, zip) => {
      if (err || !zip) return reject(err);
      const out: string[] = [];
      zip.on("entry", (entry: yauzl.Entry) => out.push(entry.fileName));
      zip.on("end", () => resolve(out));
      zip.on("error", reject);
    });
  });
}

// A photos stand-in: four bytes a photo, failing for `fail`, waiting for the abort for `hang`.
function photos(nameOf: Record<string, string>, fail = new Set<string>(), hang = new Set<string>()) {
  return {
    getNode: async (uid: string) => ({
      name: { ok: true, value: nameOf[uid] ?? `${uid}.jpg` },
      photo: { captureTime: "2024-01-02T03:04:05Z" },
    }),
    getFileDownloader: async (uid: string, signal: AbortSignal) => ({
      getClaimedSizeInBytes: () => 4,
      downloadToStream: (stream: WritableStream<Uint8Array>) => ({
        completion: async () => {
          if (fail.has(uid)) throw new Error("download failed");
          const writer = stream.getWriter();
          await writer.write(new Uint8Array([1, 2]));
          if (hang.has(uid)) {
            await new Promise<void>((_, reject) => {
              const tick = setInterval(() => {
                if (!signal.aborted) return;
                clearInterval(tick);
                reject(new Error("aborted"));
              }, 1);
            });
          }
          await writer.write(new Uint8Array([3, 4]));
          await writer.close();
        },
      }),
    }),
  };
}

function encryptedFlags(path: string): Promise<boolean[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: false }, (err, zip) => {
      if (err || !zip) return reject(err);
      const out: boolean[] = [];
      zip.on("entry", (entry: yauzl.Entry) => out.push(entry.isEncrypted()));
      zip.on("end", () => resolve(out));
      zip.on("error", reject);
    });
  });
}

async function waitForZip(): Promise<void> {
  for (let i = 0; i < 2000 && getZipSaveStatus().running; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const none = () => false;

let dir = "";
beforeEach(() => {
  resetZipSaveState();
  dir = mkdtempSync(join(tmpdir(), "pfp-zip-save-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("startSaveZip", () => {
  it("saves every photo into one ZIP and counts them", async () => {
    const file = join(dir, "photos.zip");

    expect(startSaveZip(photos({}), ["a", "b", "c"], file, none)).toBe(true);
    await waitForZip();

    expect(getZipSaveStatus()).toEqual({ running: false, total: 3, done: 3, failed: 0, hidden: 0, outcome: "saved" });
    expect(await names(file)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
  });

  it("names photos that share a name, in any letter case, name (2) and on", async () => {
    const file = join(dir, "photos.zip");

    startSaveZip(photos({ a: "IMG.jpg", b: "img.jpg", c: "IMG.jpg" }), ["a", "b", "c"], file, none);
    await waitForZip();

    expect(await names(file)).toEqual(["IMG.jpg", "img (2).jpg", "IMG (3).jpg"]);
  });

  it("counts a failed photo and leaves it out of a ZIP that still opens", async () => {
    const file = join(dir, "photos.zip");

    startSaveZip(photos({}, new Set(["b"])), ["a", "b", "c"], file, none);
    await waitForZip();

    expect(getZipSaveStatus()).toMatchObject({ done: 2, failed: 1, outcome: "saved" });
    expect(await names(file)).toEqual(["a.jpg", "c.jpg"]);
  });

  it("leaves no file when no photo could be saved", async () => {
    const file = join(dir, "photos.zip");

    startSaveZip(photos({}, new Set(["a"])), ["a"], file, none);
    await waitForZip();

    expect(getZipSaveStatus()).toMatchObject({ done: 0, failed: 1, outcome: "saved" });
    expect(existsSync(file)).toBe(false);
  });

  it("leaves hidden photos out of the ZIP and counts them", async () => {
    const file = join(dir, "photos.zip");

    startSaveZip(photos({}), ["a", "vol~h", "b"], file, (uid) => uid === "vol~h");
    await waitForZip();

    expect(getZipSaveStatus()).toEqual({ running: false, total: 2, done: 2, failed: 0, hidden: 1, outcome: "saved" });
    expect(await names(file)).toEqual(["a.jpg", "b.jpg"]);
  });

  it("writes no file when every photo asked for is hidden", async () => {
    const file = join(dir, "photos.zip");

    expect(startSaveZip(photos({}), ["a", "b"], file, () => true)).toBe(true);

    expect(getZipSaveStatus()).toEqual({ running: false, total: 0, done: 0, failed: 0, hidden: 2, outcome: "saved" });
    expect(existsSync(file)).toBe(false);
  });

  it("stops on cancel and deletes the partial file", async () => {
    const file = join(dir, "photos.zip");
    startSaveZip(photos({}, new Set(), new Set(["b"])), ["a", "b", "c"], file, none);
    for (let i = 0; i < 2000 && getZipSaveStatus().done < 1; i++) await new Promise((resolve) => setTimeout(resolve, 1));

    cancelSaveZip();
    await waitForZip();

    expect(getZipSaveStatus()).toMatchObject({ running: false, done: 1, failed: 0, outcome: "cancelled" });
    expect(existsSync(file)).toBe(false);
  });

  it("refuses a second save while one runs", async () => {
    const file = join(dir, "photos.zip");
    startSaveZip(photos({}, new Set(), new Set(["a"])), ["a"], file, none);

    expect(startSaveZip(photos({}), ["b"], join(dir, "other.zip"), none)).toBe(false);

    cancelSaveZip();
    await waitForZip();
  });

  it("writes a ZIP whose entries are encrypted when a password is given", async () => {
    const file = join(dir, "photos.zip");

    startSaveZip(photos({}), ["a"], file, none, "secret pw");
    await waitForZip();

    expect(getZipSaveStatus()).toMatchObject({ done: 1, outcome: "saved" });
    expect(await encryptedFlags(file)).toEqual([true]);
  });

  it("refuses a password 7-Zip could not take", () => {
    expect(() => startSaveZip(photos({}), ["a"], join(dir, "photos.zip"), none, "jelszó")).toThrow();
    expect(getZipSaveStatus().running).toBe(false);
  });

  it("refuses a relative path", () => {
    expect(() => startSaveZip(photos({}), ["a"], "photos.zip", none)).toThrow();
  });
});

describe("zipPasswordUsable", () => {
  it("takes printable ASCII with spaces and symbols", () => {
    expect(zipPasswordUsable("My pass 1!~")).toBe(true);
  });

  it("refuses accented letters, control characters and an empty password", () => {
    expect(zipPasswordUsable("jelszó")).toBe(false);
    expect(zipPasswordUsable("tab\there")).toBe(false);
    expect(zipPasswordUsable("")).toBe(false);
  });
});

describe("uniqueEntryName", () => {
  it("keeps a free name", () => {
    expect(uniqueEntryName(new Set(), "a.jpg")).toBe("a.jpg");
  });

  it("numbers a taken name before its extension", () => {
    expect(uniqueEntryName(new Set(["a.jpg", "a (2).jpg"]), "A.jpg")).toBe("A (3).jpg");
  });

  it("numbers a name with no extension at its end", () => {
    expect(uniqueEntryName(new Set(["clip"]), "clip")).toBe("clip (2)");
  });
});
