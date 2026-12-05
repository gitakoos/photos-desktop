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

import { IS_CURRENT, NOT_FOUND, copyVersion, listVersions, readVersion, restoreVersion, versionCopyName } from "./myFilesVersions.ts";

const OLD = new Date(2026, 9, 5, 9, 7);
const NEW = new Date(2026, 10, 30, 18, 45);

/** A Drive client over one file with two versions, recording what it was asked to do. */
function fakeClient(opts: { taken?: string[]; name?: string; mediaType?: string } = {}) {
  const calls = { restored: [] as string[], uploads: [] as { parent: string; name: string; bytes: string }[], downloads: [] as string[], types: [] as string[] };
  const bytesOf: Record<string, string> = { "rev-new": "new content", "rev-old": "old content" };
  return {
    calls,
    iterateRevisions: async function* (uid: string) {
      if (uid !== "f1") throw new Error("no such node");
      yield { uid: "rev-new", state: "active", creationTime: NEW, storageSize: 200, claimedSize: 11, contentAuthor: { ok: true, value: "me@example.org" } };
      yield { uid: "rev-old", state: "superseded", creationTime: OLD, storageSize: 190, contentAuthor: { ok: false, error: {} } };
    },
    restoreRevision: async (uid: string) => void calls.restored.push(uid),
    getNode: async (uid: string) => ({ uid, parentUid: "folder", name: { ok: true, value: opts.name ?? "report.pdf" }, mediaType: opts.mediaType ?? "application/pdf" }),
    getFileRevisionDownloader: async (revisionUid: string) => {
      calls.downloads.push(revisionUid);
      return {
        getClaimedSizeInBytes: () => bytesOf[revisionUid].length,
        downloadToStream: (sink: WritableStream<Uint8Array>) => ({
          completion: async () => {
            const writer = sink.getWriter();
            await writer.write(new TextEncoder().encode(bytesOf[revisionUid]));
            await writer.close();
          },
        }),
      };
    },
    getFileUploader: async (parent: string, name: string, metadata: { mediaType: string }) => {
      calls.types.push(metadata.mediaType);
      if (opts.taken?.includes(name)) throw Object.assign(new Error("A file with that name already exists"), { name: "NodeWithSameNameExistsValidationError" });
      return {
        uploadFromStream: async (stream: ReadableStream<Uint8Array>) => {
          const chunks: Uint8Array[] = [];
          for await (const chunk of stream as any) chunks.push(chunk);
          calls.uploads.push({ parent, name, bytes: Buffer.concat(chunks).toString("utf8") });
          return { completion: async () => ({ nodeUid: "copy1" }) };
        },
      };
    },
  };
}

const sameName = (e: unknown) => (e as Error)?.name === "NodeWithSameNameExistsValidationError";

describe("the versions of a file", () => {
  it("are listed newest first with their date, size and uploader, the current one marked", async () => {
    expect(await listVersions(fakeClient(), "f1")).toEqual([
      { uid: "rev-new", current: true, createdMs: NEW.getTime(), size: 11, author: "me@example.org" },
      { uid: "rev-old", current: false, createdMs: OLD.getTime(), size: 190, author: null },
    ]);
  });

  it("are read one at a time, only when the version is the file's own", async () => {
    const client = fakeClient();
    expect((await readVersion(client, "f1", "rev-old", 1000)).toString("utf8")).toBe("old content");
    await expect(readVersion(client, "f1", "rev-of-another-file", 1000)).rejects.toThrow(NOT_FOUND);
    expect(client.calls.downloads).toEqual(["rev-old"]);
  });
});

describe("restoring a version", () => {
  it("asks Drive to restore exactly that version", async () => {
    const client = fakeClient();
    await restoreVersion(client, "f1", "rev-old");
    expect(client.calls.restored).toEqual(["rev-old"]);
  });

  it("is refused for the current version and for a version of another file", async () => {
    const client = fakeClient();
    await expect(restoreVersion(client, "f1", "rev-new")).rejects.toThrow(IS_CURRENT);
    await expect(restoreVersion(client, "f1", "rev-elsewhere")).rejects.toThrow(NOT_FOUND);
    expect(client.calls.restored).toEqual([]);
  });
});

describe("a version saved as a copy", () => {
  it("is named after the file and the version's date, extension kept", () => {
    expect(versionCopyName("report.pdf", OLD.getTime())).toBe("report (version 2026-10-05 09.07).pdf");
    expect(versionCopyName("notes", OLD.getTime())).toBe("notes (version 2026-10-05 09.07)");
    expect(versionCopyName("report.pdf", OLD.getTime(), 3)).toBe("report (version 2026-10-05 09.07 3).pdf");
  });

  it("is uploaded beside the original with that version's bytes", async () => {
    const client = fakeClient();
    const copy = await copyVersion(client, "f1", "rev-old", sameName);
    expect(copy).toEqual({ uid: "copy1", name: "report (version 2026-10-05 09.07).pdf" });
    expect(client.calls.uploads).toEqual([{ parent: "folder", name: "report (version 2026-10-05 09.07).pdf", bytes: "old content" }]);
  });

  it("gives the copy the media type its name stands for when Drive holds only some bytes", async () => {
    const client = fakeClient({ name: "notes.md", mediaType: "application/octet-stream" });

    await copyVersion(client, "f1", "rev-old", sameName);

    expect(client.calls.types).toEqual(["text/markdown"]);
  });

  it("takes the next free name when the first is in use, never writing over it", async () => {
    const client = fakeClient({ taken: ["report (version 2026-10-05 09.07).pdf"] });
    const copy = await copyVersion(client, "f1", "rev-old", sameName);
    expect(copy.name).toBe("report (version 2026-10-05 09.07 2).pdf");
  });
});
