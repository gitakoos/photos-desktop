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
import { UNVERIFIED } from "./downloadSlots.ts";

import {
  CHANGED,
  DOCUMENT_MAX,
  EDIT_MAX,
  NOT_EDITABLE,
  TEXT_MAX,
  TOO_LARGE,
  currentRevision,
  editTarget,
  readContent,
  readZipListing,
  editCopyName,
  saveEditedPhoto,
  saveEditedPhotoCopy,
  saveText,
  webUrl,
} from "./myFilesContent.ts";

type Revision = { uid: string; bytes: Uint8Array; claimedSize?: number };

/** A Drive client over one file, whose revisions can be changed under it as another device would. */
function fakeClient(opts: { mediaType?: string; name?: string; revision?: Revision; unverified?: boolean } = {}) {
  const file = {
    mediaType: opts.mediaType ?? "text/plain",
    revision: opts.revision ?? { uid: "rev1", bytes: new TextEncoder().encode("hello") },
    trashed: false,
  };
  const calls = { downloads: [] as string[], uploads: [] as { metadata: any; bytes: string }[], urls: [] as string[], thumbnails: [] as unknown[] };
  const client = {
    file,
    calls,
    getNode: async (uid: string) => {
      if (uid !== "f1") throw new Error("no such node");
      return {
        uid,
        type: "file",
        name: { ok: true, value: opts.name ?? "notes.txt" },
        mediaType: file.mediaType,
        trashTime: file.trashed ? new Date() : undefined,
        activeRevision: { ok: true, value: { uid: file.revision.uid, claimedSize: file.revision.claimedSize ?? file.revision.bytes.length } },
      };
    },
    getFileRevisionDownloader: async (revisionUid: string) => {
      calls.downloads.push(revisionUid);
      return {
        getClaimedSizeInBytes: () => file.revision.claimedSize,
        downloadToStream: (sink: WritableStream<Uint8Array>) => ({
          completion: async () => {
            const writer = sink.getWriter();
            await writer.write(file.revision.bytes);
            await writer.close();
            if (opts.unverified) throw new Error("Signature verification failed");
          },
        }),
      };
    },
    getFileRevisionUploader: async (_uid: string, metadata: any) => ({
      uploadFromStream: async (stream: ReadableStream<Uint8Array>, thumbnails: unknown) => {
        calls.thumbnails.push(thumbnails);
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream as any) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        calls.uploads.push({ metadata, bytes: bytes.toString("utf8") });
        return {
          completion: async () => {
            file.revision = { uid: `rev${calls.uploads.length + 1}`, bytes };
            return { nodeUid: "f1", nodeRevisionUid: file.revision.uid };
          },
        };
      },
    }),
    experimental: {
      getNodeUrl: async (uid: string) => {
        calls.urls.push(uid);
        return `https://docs.proton.me/doc?type=doc&mode=open&volumeId=v&linkId=${uid}`;
      },
    },
  };
  return client;
}

/** What was opened, kept in memory as the store keeps it on disk. */
function memoryKeep() {
  const kept = new Map<string, Buffer>();
  return {
    get: (uid: string, revision: string) => kept.get(`${uid}:${revision}`) ?? null,
    put: (uid: string, revision: string, bytes: Buffer) => void kept.set(`${uid}:${revision}`, bytes),
  };
}

describe("reading a file for the viewer", () => {
  it("gives the active revision's bytes with that revision's uid", async () => {
    const client = fakeClient();
    const got = await readContent(client, "f1", "text");
    expect(Buffer.from(got.base64, "base64").toString("utf8")).toBe("hello");
    expect(got).toMatchObject({ revisionUid: "rev1", size: 5 });
    expect(client.calls.downloads).toEqual(["rev1"]);
  });

  it("downloads a file once: opened again, its revision comes from what was kept", async () => {
    const client = fakeClient();
    const keep = memoryKeep();
    await readContent(client, "f1", "text", { keep });
    const again = await readContent(client, "f1", "text", { keep });
    expect(Buffer.from(again.base64, "base64").toString("utf8")).toBe("hello");
    expect(again.times.kept).toBe(true);
    expect(client.calls.downloads).toEqual(["rev1"]);
  });

  it("hands over the bytes kept of the revision the window names without asking Drive", async () => {
    const client = fakeClient();
    const keep = memoryKeep();
    await readContent(client, "f1", "text", { keep });
    let looked = 0;
    const getNode = client.getNode;
    client.getNode = async (uid: string) => {
      looked++;
      return getNode(uid);
    };
    const got = await readContent(client, "f1", "text", { keep, known: "rev1" });
    expect(got).toMatchObject({ revisionUid: "rev1", checked: false, times: { node: 0, download: 0, kept: true } });
    expect(looked).toBe(0);
    expect(client.calls.downloads).toEqual(["rev1"]);
  });

  it("looks the file up when nothing is kept of the revision the window names", async () => {
    const client = fakeClient();
    const got = await readContent(client, "f1", "text", { keep: memoryKeep(), known: "rev-old" });
    expect(got.revisionUid).toBe("rev1");
    expect(got.checked).toBeUndefined();
  });

  it("names the current revision for kept bytes to be checked against", async () => {
    const client = fakeClient();
    client.file.revision = { uid: "rev9", bytes: new Uint8Array(1) };
    expect(await currentRevision(client, "f1")).toBe("rev9");
  });

  it("downloads a new revision even when an older one was kept", async () => {
    const client = fakeClient();
    const keep = memoryKeep();
    await readContent(client, "f1", "text", { keep });
    client.file.revision = { uid: "rev2", bytes: new TextEncoder().encode("changed") };
    const got = await readContent(client, "f1", "text", { keep });
    expect(Buffer.from(got.base64, "base64").toString("utf8")).toBe("changed");
    expect(client.calls.downloads).toEqual(["rev1", "rev2"]);
  });

  it("reports the bytes in against the claimed size as they arrive", async () => {
    const client = fakeClient({ revision: { uid: "rev1", bytes: new TextEncoder().encode("hello"), claimedSize: 5 } });
    const seen: [number, number][] = [];
    await readContent(client, "f1", "text", { progress: (done, total) => seen.push([done, total]) });
    expect(seen).toEqual([
      [0, 5],
      [5, 5],
    ]);
  });

  it("times the node lookup and the download apart", async () => {
    const ticks = [0, 40, 140];
    const got = await readContent(fakeClient(), "f1", "text", { now: () => ticks.shift() ?? 140 });
    expect(got.times).toEqual({ node: 40, download: 100, kept: false });
  });

  it("refuses a text over 2 MiB before downloading it", async () => {
    const client = fakeClient({ revision: { uid: "rev1", bytes: new Uint8Array(1), claimedSize: TEXT_MAX + 1 } });
    await expect(readContent(client, "f1", "text")).rejects.toThrow(TOO_LARGE);
    expect(client.calls.downloads).toEqual([]);
  });

  it("takes a document up to its own larger cap", async () => {
    const client = fakeClient({ revision: { uid: "rev1", bytes: new Uint8Array(3), claimedSize: TEXT_MAX + 1 } });
    await expect(readContent(client, "f1", "document")).resolves.toMatchObject({ size: 3 });
  });

  it("refuses a document over 16 MiB", async () => {
    const client = fakeClient({ revision: { uid: "rev1", bytes: new Uint8Array(1), claimedSize: DOCUMENT_MAX + 1 } });
    await expect(readContent(client, "f1", "document")).rejects.toThrow(TOO_LARGE);
  });

  it("stops a download that brings more than its claimed size allows", async () => {
    const client = fakeClient({ revision: { uid: "rev1", bytes: new Uint8Array(TEXT_MAX + 1), claimedSize: 10 } });
    await expect(readContent(client, "f1", "text")).rejects.toThrow(TOO_LARGE);
  });

  it("gives nothing of a download that did not verify", async () => {
    await expect(readContent(fakeClient({ unverified: true }), "f1", "text")).rejects.toThrow("Signature verification failed");
  });

  it("does not read a Proton Docs file", async () => {
    await expect(readContent(fakeClient({ mediaType: "application/vnd.proton.doc" }), "f1", "document")).rejects.toThrow("NOT_FOUND");
  });

  it("does not read a file in the trash", async () => {
    const client = fakeClient();
    client.file.trashed = true;
    await expect(readContent(client, "f1", "text")).rejects.toThrow("NOT_FOUND");
  });
});

describe("saving a text back", () => {
  const NOW = new Date(2026, 10, 30, 12, 0, 0);

  it("saves a file Drive holds as some bytes with the media type its name stands for", async () => {
    const client = fakeClient({ mediaType: "application/octet-stream", name: "notes.md" });

    await saveText(client, "f1", Buffer.from("# Hi"), "rev1");

    expect(client.calls.uploads[0].metadata.mediaType).toBe("text/markdown");
  });

  it("uploads it as the next revision with its media type, size and digest", async () => {
    const client = fakeClient({ mediaType: "text/markdown" });
    const saved = await saveText(client, "f1", Buffer.from("new text"), "rev1", () => NOW);
    expect(saved).toEqual({ revisionUid: "rev2", size: 8, modifiedMs: NOW.getTime() });
    expect(client.calls.uploads).toEqual([
      {
        bytes: "new text",
        metadata: {
          mediaType: "text/markdown",
          expectedSize: 8,
          expectedSha1: "1eb8a29393c0e376645481c0185ec8ef05c0b65c",
          modificationTime: NOW,
        },
      },
    ]);
  });

  it("refuses when the file changed on the server since it was opened", async () => {
    const client = fakeClient();
    client.file.revision = { uid: "rev-other-device", bytes: new Uint8Array(1) };
    await expect(saveText(client, "f1", Buffer.from("mine"), "rev1")).rejects.toThrow(CHANGED);
    expect(client.calls.uploads).toEqual([]);
  });

  it("saves twice in a row against the revision the first save made", async () => {
    const client = fakeClient();
    const first = await saveText(client, "f1", Buffer.from("one"), "rev1");
    await expect(saveText(client, "f1", Buffer.from("two"), first.revisionUid)).resolves.toMatchObject({ size: 3 });
  });

  it("refuses a text over 2 MiB", async () => {
    await expect(saveText(fakeClient(), "f1", Buffer.alloc(TEXT_MAX + 1), "rev1")).rejects.toThrow(TOO_LARGE);
  });
});

describe("the format an edited photo is saved in", () => {
  it("is the file's own, so its name and type stay true", () => {
    expect(editTarget("Beach.JPG")).toEqual({ format: "jpeg", mediaType: "image/jpeg" });
    expect(editTarget("logo.png")).toEqual({ format: "png", mediaType: "image/png" });
    expect(editTarget("art.webp")).toEqual({ format: "webp", mediaType: "image/webp" });
    expect(editTarget("scan.tif")).toEqual({ format: "tiff", mediaType: "image/tiff" });
  });

  it("is none for a format that cannot be written back", () => {
    expect(editTarget("IMG_0001.HEIC")).toBeNull();
    expect(editTarget("DSC_0001.NEF")).toBeNull();
    expect(editTarget("no-extension")).toBeNull();
  });
});

describe("saving an edited photo back", () => {
  const NOW = new Date(2026, 10, 30, 12, 0, 0);
  const tools = (log: string[]) => ({
    encode: async (_picture: Buffer, format: string) => {
      log.push(`encode ${format}`);
      return Buffer.from(`as ${format}`);
    },
    thumbnails: async (picture: Buffer) => {
      log.push(`thumbnails of ${picture.toString("utf8")}`);
      return [{ type: 1, thumbnail: new Uint8Array([1]) }];
    },
  });

  it("uploads a JPEG file's edit as the next revision with its thumbnails", async () => {
    const client = fakeClient({ mediaType: "image/jpeg" });
    const log: string[] = [];
    const saved = await saveEditedPhoto(client, "f1", "beach.jpg", Buffer.from("edited"), "rev1", tools(log), () => NOW);
    expect(saved).toEqual({ revisionUid: "rev2", size: 7, modifiedMs: NOW.getTime() });
    expect(log).toEqual(["encode jpeg", "thumbnails of as jpeg"]);
    expect(client.calls.uploads[0].metadata.mediaType).toBe("image/jpeg");
    expect(client.calls.thumbnails).toEqual([[{ type: 1, thumbnail: new Uint8Array([1]) }]]);
  });

  it("writes another format's edit in that format first", async () => {
    const client = fakeClient({ mediaType: "image/png" });
    const log: string[] = [];
    await saveEditedPhoto(client, "f1", "logo.png", Buffer.from("edited"), "rev1", tools(log), () => NOW);
    expect(log).toEqual(["encode png", "thumbnails of as png"]);
    expect(client.calls.uploads[0]).toMatchObject({ bytes: "as png", metadata: { mediaType: "image/png" } });
  });

  it("refuses when the file changed on the server since it was opened", async () => {
    const client = fakeClient({ mediaType: "image/jpeg" });
    client.file.revision = { uid: "rev-other-device", bytes: new Uint8Array(1) };
    await expect(saveEditedPhoto(client, "f1", "beach.jpg", Buffer.from("edited"), "rev1", tools([]))).rejects.toThrow(CHANGED);
    expect(client.calls.uploads).toEqual([]);
  });

  it("saves a copy beside the file in its own format, under a new name, leaving the file alone", async () => {
    const at = new Date(2024, 2, 4, 5, 6, 7);
    const sent: { parent: string; name: string; metadata: any; bytes: string }[] = [];
    const client = {
      getFileUploader: async (parent: string, name: string, metadata: any) => ({
        uploadFromStream: async (stream: ReadableStream<Uint8Array>) => {
          const chunks: Uint8Array[] = [];
          for await (const chunk of stream as any) chunks.push(chunk);
          sent.push({ parent, name, metadata, bytes: Buffer.concat(chunks).toString("utf8") });
          return { completion: async () => ({ nodeUid: "f2" }) };
        },
      }),
    };
    const log: string[] = [];
    const saved = await saveEditedPhotoCopy(client, "folder", "Logo.PNG", Buffer.from("edited"), tools(log), () => at);
    expect(saved).toEqual({ uid: "f2", size: 6, modifiedMs: at.getTime() });
    expect(sent).toEqual([{ parent: "folder", name: "Logo_edit_20240304_050607.PNG", metadata: expect.objectContaining({ mediaType: "image/png" }), bytes: "as png" }]);
    expect(log).toEqual(["encode png", "thumbnails of as png"]);
  });

  it("names a copy of a file with no extension by its name alone", () => {
    expect(editCopyName("scan", new Date(2024, 0, 2, 3, 4, 5))).toBe("scan_edit_20240102_030405");
  });

  it("refuses a format it cannot write back, and an edit over the cap", async () => {
    await expect(saveEditedPhoto(fakeClient(), "f1", "IMG.HEIC", Buffer.from("x"), "rev1", tools([]))).rejects.toThrow(NOT_EDITABLE);
    await expect(saveEditedPhoto(fakeClient(), "f1", "a.jpg", Buffer.alloc(EDIT_MAX + 1), "rev1", tools([]))).rejects.toThrow(TOO_LARGE);
  });
});

describe("the web address of a Proton Docs or Sheets file", () => {
  it("is the one Proton Docs opens it at", async () => {
    const client = fakeClient({ mediaType: "application/vnd.proton.sheet" });
    await expect(webUrl(client, "f1")).resolves.toBe("https://docs.proton.me/doc?type=doc&mode=open&volumeId=v&linkId=f1");
  });

  it("is refused for any other file", async () => {
    const client = fakeClient({ mediaType: "application/pdf" });
    await expect(webUrl(client, "f1")).rejects.toThrow("NOT_FOUND");
    expect(client.calls.urls).toEqual([]);
  });
});

/** A stored zip holding `docs/a.txt` ("hi"), dated 2024-03-15 10:20:30. */
const ZIP = Buffer.from(
  "UEsDBBQAAAAAAI9Sb1isKpPYAgAAAAIAAAAKAAAAZG9jcy9hLnR4dGhpUEsBAhQAFAAAAAAAj1JvWKwqk9gCAAAAAgAAAAoAAAAAAAAAAAAAAIABAAAAAGRvY3MvYS50eHRQSwUGAAAAAAEAAQA4AAAAKgAAAAAA",
  "base64",
);

/** A ranged read over `bytes`, as the verified seekable stream gives it, a few bytes per read. */
function rangedOver(bytes: Buffer, refusedAfterRead = false) {
  let at = 0;
  let reads = 0;
  let closed = 0;
  const opened = {
    size: bytes.length,
    stream: {
      seek: (position: number) => void (at = position),
      read: async (count: number) => {
        reads++;
        const value = bytes.subarray(at, Math.min(bytes.length, at + Math.min(count, 7)));
        at += value.length;
        return { value: new Uint8Array(value), done: value.length === 0 };
      },
    },
    close: () => void closed++,
    refused: () => refusedAfterRead && reads > 0,
  };
  return { opened, closed: () => closed };
}

describe("listing a zip on Drive", () => {
  it("reads its directory in ranges and gives the stream back", async () => {
    const { opened, closed } = rangedOver(ZIP);
    const client = fakeClient({ name: "a.zip" });
    const listing = await readZipListing(client, "f1", undefined, async () => opened as any);
    expect(listing.entries.map((e) => [e.path, e.size])).toEqual([["docs/a.txt", 2]]);
    expect(listing.entries[0].modifiedMs).toBe(new Date(2024, 2, 15, 10, 20, 30).getTime());
    expect(client.calls.downloads).toEqual([]);
    expect(closed()).toBe(1);
  });

  it("refuses a zip whose blocks do not match its signed list", async () => {
    const client = fakeClient({ name: "a.zip" });
    await expect(readZipListing(client, "f1", undefined, async () => UNVERIFIED)).rejects.toThrow(UNVERIFIED);
    const { opened, closed } = rangedOver(ZIP, true);
    await expect(readZipListing(client, "f1", undefined, async () => opened as any)).rejects.toThrow(UNVERIFIED);
    expect(closed()).toBe(1);
  });

  it("reads a zip that cannot be read in ranges whole, and refuses one over the document cap", async () => {
    const client = fakeClient({ name: "a.zip", revision: { uid: "rev1", bytes: new Uint8Array(ZIP) } });
    const listing = await readZipListing(client, "f1", undefined, async () => null);
    expect(listing.entries.map((e) => e.path)).toEqual(["docs/a.txt"]);
    expect(client.calls.downloads).toEqual(["rev1"]);
    const big = fakeClient({ name: "a.zip", revision: { uid: "rev2", bytes: new Uint8Array(ZIP), claimedSize: DOCUMENT_MAX + 1 } });
    await expect(readZipListing(big, "f1", undefined, async () => null)).rejects.toThrow(TOO_LARGE);
  });
});
