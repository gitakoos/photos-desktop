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

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ThumbnailType, ValidationError } from "@protontech/drive-sdk";
import sharp from "sharp";

import { BAD_NAME, MyFilesBrowser, NAME_TAKEN, NOT_FOUND, PROTECTED, uploadLocalFile } from "./myFilesBrowse.ts";
import { CHANGED } from "./myFilesContent.ts";
import { KeptListings } from "./myFilesKept.ts";
import { INDEX_FRESH_MS, KeptIndex } from "./myFilesIndex.ts";
import { planMyFiles } from "./myFilesImport.ts";
import { mediaTypeOf as appMediaTypeOf } from "./upload.ts";
import { READ_ONLY } from "./myFilesShared.ts";
import { fileMediaType } from "./fileTypes.ts";

type FakeNode = { uid: string; name: string; type: "file" | "folder"; children?: FakeNode[]; size?: number; bytes?: string; mediaType?: string; changed?: Date };

const mediaTypeOf = (name: string) => {
  const ext = name.toLowerCase().split(".").pop();
  return ext === "jpg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "mp4" ? "video/mp4" : null;
};

class SameName extends Error {
  override name = "NodeWithSameNameExistsValidationError";
}

/** A stand-in for the My files client over a small tree, with parents, changes and transfers. */
function fakeDrive(tree: FakeNode[], opts: { gate?: Promise<void> } = {}) {
  const root: FakeNode = { uid: "root", name: "", type: "folder", children: tree };
  const all = new Map<string, FakeNode>();
  const parent = new Map<string, string>();
  const index = (n: FakeNode) => {
    all.set(n.uid, n);
    for (const c of n.children ?? []) {
      parent.set(c.uid, n.uid);
      index(c);
    }
  };
  index(root);
  const entity = (n: FakeNode) => ({
    uid: n.uid,
    parentUid: parent.get(n.uid),
    name: { ok: true, value: n.name },
    type: n.type,
    activeRevision: { ok: true, value: { claimedSize: n.size ?? 0, claimedModificationTime: new Date(2022, 1, 3) } },
    ...(n.mediaType ? { mediaType: n.mediaType } : {}),
    ...(n.changed ? { modificationTime: n.changed } : {}),
  });
  const calls = { renamed: [] as string[], created: [] as string[], trashed: [] as string[], uploaded: [] as { parent: string; name: string; type: string }[], thumbs: [] as { name: string; thumbs: { type: number; thumbnail: Uint8Array }[] }[], listings: 0, sent: [] as { name: string; mediaType: string; chunks: number; size: number }[] };
  let made = 0;
  const add = (parentUid: string, node: FakeNode) => {
    all.get(parentUid)!.children!.push(node);
    all.set(node.uid, node);
    parent.set(node.uid, parentUid);
  };
  const client = {
    calls,
    getMyFilesRootFolder: async () => entity(root),
    getNode: async (uid: string) => {
      const n = all.get(uid);
      if (!n) throw new Error("no such node");
      return entity(n);
    },
    iterateFolderChildren: async function* (uid: string) {
      calls.listings++;
      if (opts.gate) await opts.gate;
      for (const child of [...(all.get(uid)!.children ?? [])]) yield entity(child);
    },
    renameNode: async (uid: string, name: string) => {
      const siblings = all.get(parent.get(uid)!)!.children!;
      if (siblings.some((s) => s.uid !== uid && s.name === name)) throw new SameName("taken");
      all.get(uid)!.name = name;
      calls.renamed.push(uid);
      return entity(all.get(uid)!);
    },
    createFolder: async (parentUid: string, name: string) => {
      if (all.get(parentUid)!.children!.some((s) => s.name === name)) throw new SameName("taken");
      const node: FakeNode = { uid: `new${++made}`, name, type: "folder", children: [] };
      add(parentUid, node);
      calls.created.push(node.uid);
      return entity(node);
    },
    trashNodes: async function* (uids: string[]) {
      for (const uid of uids) {
        const siblings = all.get(parent.get(uid)!)!.children!;
        siblings.splice(siblings.findIndex((s) => s.uid === uid), 1);
        calls.trashed.push(uid);
        yield { uid, ok: true };
      }
    },
    deleteNodes: async function* () {
      throw new Error("never deletes");
    },
    getAvailableName: async (parentUid: string, name: string, type: string) => {
      const names = new Set(all.get(parentUid)!.children!.map((c) => c.name));
      const dot = type === "file" ? name.lastIndexOf(".") : -1;
      const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
      let candidate = name;
      for (let n = 2; names.has(candidate); n++) candidate = `${stem} (${n})${ext}`;
      calls.uploaded.push({ parent: parentUid, name: candidate, type });
      return candidate;
    },
    getFileUploader: async (parentUid: string, name: string, metadata?: { mediaType: string }) => ({
      uploadFromStream: async (stream: ReadableStream<Uint8Array>, thumbs: { type: number; thumbnail: Uint8Array }[], progress: (n: number) => void) => {
        calls.thumbs.push({ name, thumbs });
        let size = 0;
        let chunks = 0;
        for await (const chunk of stream as any) {
          size += chunk.byteLength;
          chunks++;
        }
        calls.sent.push({ name, mediaType: metadata?.mediaType ?? "", chunks, size });
        progress(size);
        return {
          completion: async () => {
            const node: FakeNode = { uid: `up${++made}`, name, type: "file", size };
            add(parentUid, node);
            return { nodeUid: node.uid };
          },
        };
      },
    }),
    getFileDownloader: async (uid: string) => ({
      downloadToStream: (sink: WritableStream<Uint8Array>) => ({
        completion: async () => {
          const writer = sink.getWriter();
          await writer.write(new TextEncoder().encode(all.get(uid)!.bytes ?? uid));
          await writer.close();
        },
      }),
    }),
  };
  return client;
}

const tree = (): FakeNode[] => [
  { uid: "app", name: "Photos for Proton", type: "folder", children: [{ uid: "ml", name: "ML data", type: "folder", children: [{ uid: "faces", name: "faces-x.pfpml", type: "file" }] }] },
  { uid: "f10", name: "folder 10", type: "folder", children: [] },
  { uid: "f2", name: "Folder 2", type: "folder", children: [] },
  {
    uid: "trip",
    name: "Utazás 2024",
    type: "folder",
    children: [
      { uid: "v1", name: "clip.mp4", type: "file", size: 30 },
      { uid: "italy", name: "Olaszország", type: "folder", children: [
        { uid: "i1", name: "Élet.JPG", type: "file", size: 10 },
        { uid: "i2", name: "pizza.jpg", type: "file", size: 11 },
        { uid: "doc", name: "jegyek.pdf", type: "file", size: 5 },
      ] },
      { uid: "hidden", name: ".thumbs", type: "folder", children: [{ uid: "h1", name: "x.jpg", type: "file" }] },
      { uid: "takeout", name: "Photos from 2020", type: "folder", children: [{ uid: "t1", name: "old.jpg", type: "file" }] },
    ],
  },
  { uid: "b.txt", name: "b.txt", type: "file", size: 3 },
  { uid: "a.png", name: "a.png", type: "file", size: 4 },
];

const browser = (client = fakeDrive(tree())) => new MyFilesBrowser(client, { mediaTypeOf });

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const waitFor = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe("browsing My files", () => {
  it("lists when a folder last changed, as Drive gives it", async () => {
    const changed = new Date(2025, 5, 7, 9, 30);
    const b = browser(fakeDrive([{ uid: "dated", name: "Dated", type: "folder", children: [], changed }, { uid: "plain", name: "Plain", type: "folder", children: [] }]));

    const { items } = await b.browse();

    expect(items.map((i) => [i.name, i.modifiedMs])).toEqual([
      ["Dated", changed.getTime()],
      ["Plain", undefined],
    ]);
  });

  it("lists folders first, then files, by name, and never the app's own folder", async () => {
    const listing = await browser().browse();
    expect(listing.path).toEqual([{ uid: "root", name: "" }]);
    expect(listing.items.map((i) => i.name)).toEqual(["Folder 2", "folder 10", "Utazás 2024", "a.png", "b.txt"]);
    expect(listing.items.find((i) => i.name === "a.png")).toMatchObject({ kind: "file", isMedia: true, mediaType: "image/png", size: 4 });
    expect(listing.items.find((i) => i.name === "b.txt")?.isMedia).toBe(false);
  });

  it("gives the path from the root down to an opened folder", async () => {
    const listing = await browser().browse("italy");
    expect(listing.path).toEqual([
      { uid: "root", name: "" },
      { uid: "trip", name: "Utazás 2024" },
      { uid: "italy", name: "Olaszország" },
    ]);
  });

  it("refuses to open the app's own folder or anything in it", async () => {
    await expect(browser().browse("app")).rejects.toThrow(PROTECTED);
    await expect(browser().browse("ml")).rejects.toThrow(PROTECTED);
  });

  it("shows a placeholder for a name that cannot be read", async () => {
    const client = fakeDrive([]);
    client.iterateFolderChildren = async function* () {
      yield { uid: "bad", parentUid: "root", type: "file", name: { ok: false, error: { name: "" } } } as any;
    };
    const listing = await browser(client).browse();
    expect(listing.items).toEqual([{ uid: "bad", name: "Unnamed", kind: "file", isMedia: false }]);
  });

  it("reads a folder from Drive again when asked fresh, past a change made elsewhere", async () => {
    const client = fakeDrive(tree());
    const shown = browser(client);
    await shown.browse();
    await browser(client).createFolder(undefined, "Made elsewhere");
    expect((await shown.browse()).items.map((i) => i.name)).not.toContain("Made elsewhere");
    expect((await shown.browse(undefined, undefined, true)).items.map((i) => i.name)).toContain("Made elsewhere");
  });
});

/** The first bytes of a transport stream: the sync byte at the start of each 188-byte packet. */
function streamHead(packets = 3): Uint8Array {
  const out = new Uint8Array(packets * 188);
  for (let i = 0; i < packets; i++) out[i * 188] = 0x47;
  return out;
}

describe("a .ts file, a video or TypeScript source by its name", () => {
  const listed = (files: FakeNode[], heads: Record<string, Uint8Array | null | Error>) => {
    const read: string[] = [];
    const b = new MyFilesBrowser(fakeDrive(files), {
      mediaTypeOf: fileMediaType,
      readHead: async (_client, uid) => {
        read.push(uid);
        const head = heads[uid];
        if (head instanceof Error) throw head;
        return head ?? null;
      },
    });
    return { b, read, item: async (uid: string, fresh = false) => (await b.browse(undefined, undefined, fresh)).items.find((i) => i.uid === uid) };
  };

  it("lists source stored as some bytes as a document once its first bytes are text", async () => {
    const { item, read } = listed(
      [{ uid: "src", name: "app.ts", type: "file", mediaType: "application/octet-stream" }],
      { src: new TextEncoder().encode("export const a = 1;\n".repeat(30)) },
    );

    expect(await item("src")).toMatchObject({ isMedia: false, mediaType: "text/x-typescript" });
    expect(read).toEqual(["src"]);
  });

  it("lists a transport stream stored as some bytes as a video once its first bytes are a stream", async () => {
    const { item } = listed([{ uid: "clip", name: "00001.ts", type: "file", mediaType: "application/octet-stream" }], { clip: streamHead() });

    expect(await item("clip")).toMatchObject({ isMedia: true, mediaType: "video/mp2t" });
  });

  it("takes a .ts Drive stores as video/mp2t for a video without reading it", async () => {
    const { item, read } = listed([{ uid: "clip", name: "00001.ts", type: "file", mediaType: "video/mp2t" }], {});

    expect(await item("clip")).toMatchObject({ isMedia: true, mediaType: "video/mp2t" });
    expect(read).toEqual([]);
  });

  it("takes a .ts Drive stores as text for a document without reading it", async () => {
    const { item, read } = listed([{ uid: "src", name: "app.ts", type: "file", mediaType: "text/plain" }], {});

    expect(await item("src")).toMatchObject({ isMedia: false, mediaType: "text/plain" });
    expect(read).toEqual([]);
  });

  it("lists a .ts whose first bytes cannot be read as no video, with no type, and reads it again on the next listing", async () => {
    const { item, read } = listed(
      [{ uid: "clip", name: "00001.ts", type: "file", mediaType: "application/octet-stream" }],
      { clip: new Error("offline") },
    );

    const first = await item("clip");
    expect(first?.isMedia).toBe(false);
    expect(first?.mediaType).toBeUndefined();
    await item("clip", true);
    expect(read).toEqual(["clip", "clip"]);
  });

  it("reads each file's first bytes once while its revision stays", async () => {
    const { item, read } = listed([{ uid: "clip", name: "00001.ts", type: "file", mediaType: "application/octet-stream" }], { clip: streamHead() });

    await item("clip");
    expect(await item("clip", true)).toMatchObject({ isMedia: true });
    expect(read).toEqual(["clip"]);
  });
});

describe("changing My files", () => {
  it("refuses to rename, trash or make a folder in the app's own folder", async () => {
    const client = fakeDrive(tree());
    const b = browser(client);
    await expect(b.rename("app", "Other")).rejects.toThrow(PROTECTED);
    await expect(b.rename("faces", "x")).rejects.toThrow(PROTECTED);
    await expect(b.trash(["f2", "ml"])).rejects.toThrow(PROTECTED);
    await expect(b.createFolder("ml", "New")).rejects.toThrow(PROTECTED);
    expect(client.calls).toMatchObject({ renamed: [], created: [], trashed: [] });
  });

  it("refuses to rename or trash the root, or to name a root folder as the app's", async () => {
    const b = browser();
    await expect(b.rename("root", "x")).rejects.toThrow(PROTECTED);
    await expect(b.trash(["root"])).rejects.toThrow(PROTECTED);
    await expect(b.createFolder(undefined, "Photos for Proton")).rejects.toThrow(PROTECTED);
    await expect(b.rename("f2", "Photos for Proton")).rejects.toThrow(PROTECTED);
  });

  it("refuses empty names, slashes and the dot names", async () => {
    const b = browser();
    for (const bad of ["", "   ", "a/b", "a\\b", ".", ".."]) {
      await expect(b.rename("f2", bad)).rejects.toThrow(BAD_NAME);
      await expect(b.createFolder(undefined, bad)).rejects.toThrow(BAD_NAME);
    }
  });

  it("answers NAME_TAKEN instead of writing over a name in use", async () => {
    const b = browser();
    await expect(b.rename("f2", "folder 10")).rejects.toThrow(NAME_TAKEN);
    await expect(b.createFolder(undefined, "Folder 2")).rejects.toThrow(NAME_TAKEN);
  });

  it("answers NAME_TAKEN for the plain validation error Drive gives a rename onto a name in use", async () => {
    const client = fakeDrive(tree());
    client.renameNode = async () => {
      throw new ValidationError("A file or folder with that name already exists", 2500);
    };
    await expect(browser(client).rename("f2", "folder 10")).rejects.toThrow(NAME_TAKEN);
  });

  it("passes any other validation error on as it is", async () => {
    const client = fakeDrive(tree());
    client.renameNode = async () => {
      throw new ValidationError("Invalid name", 2000);
    };
    await expect(browser(client).rename("f2", "x")).rejects.toThrow("Invalid name");
  });

  it("makes a folder and lists it at once", async () => {
    const b = browser();
    await b.browse("trip");
    const made = await b.createFolder("trip", "  Balaton ");
    expect(made).toEqual({ uid: "new1", name: "Balaton" });
    expect((await b.browse("trip")).items.map((i) => i.name)).toContain("Balaton");
  });

  it("moves to the Drive trash and lists the folder afresh", async () => {
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.browse();
    expect(await b.trash(["f2", "b.txt"])).toEqual([{ uid: "f2", ok: true }, { uid: "b.txt", ok: true }]);
    expect((await b.browse()).items.map((i) => i.name)).toEqual(["folder 10", "Utazás 2024", "a.png"]);
  });
});

describe("searching My files", () => {
  it("finds names case and accents aside, with the folder each is in", async () => {
    const result = await browser().search("ELET");
    expect(result.complete).toBe(true);
    expect(result.hits).toEqual([
      { uid: "i1", name: "Élet.JPG", kind: "file", isMedia: true, mediaType: "image/jpeg", parentUid: "italy", parentPath: "Utazás 2024/Olaszország" },
    ]);
    expect((await browser().search("utazas")).hits.map((h) => h.uid)).toEqual(["trip"]);
  });

  it("never finds anything in the app's own folder", async () => {
    const b = browser();
    expect((await b.search("ml data")).hits).toEqual([]);
    expect((await b.search("faces")).hits).toEqual([]);
    expect((await b.search("photos for proton")).hits).toEqual([]);
  });

  it("stops at the limit", async () => {
    const result = await browser().search("a", 2);
    expect(result.hits).toHaveLength(2);
    expect(result.complete).toBe(true);
  });

  it("stops the older walk when a newer query comes", async () => {
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const b = browser(fakeDrive(tree(), { gate }));
    const older = b.search("pizza", 200, undefined, 10_000);
    const newer = b.search("clip", 200, undefined, 10_000);
    expect(await older).toEqual({ query: "pizza", hits: [], complete: false, cancelled: true });
    open();
    expect((await newer).hits.map((h) => h.uid)).toEqual(["v1"]);
  });

  it("reads each folder once while typing", async () => {
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.search("p");
    const first = client.calls.listings;
    await b.search("pi");
    await b.search("piz");
    expect(client.calls.listings).toBe(first);
  });
});

describe("searching from the index kept on this computer", () => {
  const memoryFile = () => {
    let held: Buffer | null = null;
    return { read: () => held, write: (plain: Buffer) => void (held = plain) };
  };

  it("answers from the index on the next start without reading Drive", async () => {
    const file = memoryFile();
    const first = new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, index: new KeptIndex(file), now: () => 1000 });
    await first.search("pizza", 200, undefined, 10_000);
    const client = fakeDrive(tree(), { gate: new Promise(() => {}) });
    const next = new MyFilesBrowser(client, { mediaTypeOf, index: new KeptIndex(file), now: () => 2000 });

    const result = await next.search("PIZZA", 200, undefined, 10);

    expect(result).toEqual({
      query: "PIZZA",
      hits: [{ uid: "i2", name: "pizza.jpg", kind: "file", isMedia: true, mediaType: "image/jpeg", parentUid: "italy", parentPath: "Utazás 2024/Olaszország" }],
      complete: true,
    });
    expect(client.calls.listings).toBe(0);
  });

  it("reads My files again in the background once the index is old, and then answers with the new names", async () => {
    const file = memoryFile();
    await new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, index: new KeptIndex(file), now: () => 0 }).search("x", 200, undefined, 10_000);
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const changed = tree();
    changed.push({ uid: "new", name: "pizza menu.pdf", type: "file", size: 1 });
    const b = new MyFilesBrowser(fakeDrive(changed, { gate }), { mediaTypeOf, index: new KeptIndex(file), now: () => INDEX_FRESH_MS + 1 });

    const stale = await b.search("pizza", 200, undefined, 10);
    open();
    const fresh = await b.search("pizza", 200, undefined, 10_000);

    expect(stale.hits.map((h) => h.uid)).toEqual(["i2"]);
    expect(stale.complete).toBe(false);
    expect(fresh.hits.map((h) => h.uid)).toEqual(["new", "i2"]);
    expect(fresh.complete).toBe(true);
  });

  it("keeps the index due when My files changed here while it was being read", async () => {
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const index = new KeptIndex(memoryFile());
    const b = new MyFilesBrowser(fakeDrive(tree(), { gate }), { mediaTypeOf, index, now: () => 0 });

    const first = b.search("pizza", 200, undefined, 10);
    await first;
    b.invalidate();
    open();
    await b.search("pizza", 200, undefined, 10_000);

    expect(index.has()).toBe(true);
    expect(index.due(0)).toBe(true);
  });

  it("reads My files again after a change made here", async () => {
    const index = new KeptIndex(memoryFile());
    const client = fakeDrive(tree());
    const b = new MyFilesBrowser(client, { mediaTypeOf, index, now: () => 0 });
    await b.search("pizza", 200, undefined, 10_000);

    await b.rename("i2", "pasta.jpg");
    const result = await b.search("pasta", 200, undefined, 10_000);

    expect(result.hits.map((h) => h.uid)).toEqual(["i2"]);
  });
});

describe("an edit of a video of My files", () => {
  const edit = { path: "/nowhere/out.mp4", thumb: null, name: "x", captureTime: null, camera: null, latitude: null, longitude: null, width: null, height: null, durationMs: null };

  it("is refused as a new version once the file changed since it was opened", async () => {
    await expect(browser().saveEditedVideo("v1", edit, "rev-opened")).rejects.toThrow(CHANGED);
  });

  it("is refused for a file outside My files", async () => {
    await expect(browser().saveEditedVideo("nope", edit)).rejects.toThrow();
  });
});

describe("planning Copy or Move to Photos", () => {
  it("splits photos and videos from other files and names one album per folder, all on one level", async () => {
    const plan = await browser().plan(["trip", "a.png"]);
    expect(plan.media.map((m) => [m.uid, m.folderName])).toEqual([
      ["v1", "Utazás 2024"],
      ["i1", "Olaszország"],
      ["i2", "Olaszország"],
      ["t1", "Photos from 2020"],
      ["a.png", "My files"],
    ]);
    expect(plan.skipped).toEqual([{ name: "jegyek.pdf" }]);
    expect(plan.albums).toEqual([
      { folderUid: "root", name: "My files", photos: 1, videos: 0 },
      { folderUid: "italy", name: "Olaszország", photos: 2, videos: 0 },
      { folderUid: "trip", name: "Utazás 2024", photos: 0, videos: 1 },
    ]);
  });

  it("takes a file once when its folder is chosen too", async () => {
    const plan = await browser().plan(["i1", "italy"]);
    expect(plan.media.map((m) => m.uid)).toEqual(["i1", "i2"]);
  });

  it("refuses a selection holding the app's own folder", async () => {
    await expect(browser().plan(["ml"])).rejects.toThrow(PROTECTED);
  });
});

describe("the import with the dialog's choices", () => {
  it("leaves out the album switched off and uses the renamed one", async () => {
    const client = fakeDrive(tree());
    const items = await planMyFiles(client, [], (n) => !!mediaTypeOf(n), undefined, [
      { uid: "v1", folder: "Utazás 2024", album: null },
      { uid: "i1", folder: "Olaszország", album: " Itália " },
      { uid: "i2", folder: "Olaszország" },
    ]);
    expect(items.map((i) => [i.nodeUid, i.album])).toEqual([
      ["v1", null],
      ["i1", "Itália"],
      ["i2", "Olaszország"],
    ]);
  });

  it("carries the uid of an album chosen by itself, and none for an album by name or none", async () => {
    const client = fakeDrive(tree());
    const items = await planMyFiles(client, [], (n) => !!mediaTypeOf(n), undefined, [
      { uid: "v1", folder: "Utazás 2024", album: "Trip", albumUid: "album-2" },
      { uid: "i1", folder: "Olaszország", album: "Trip" },
      { uid: "i2", folder: "Olaszország", album: null, albumUid: "album-2" },
    ]);
    expect(items.map((i) => [i.nodeUid, i.album, i.albumUid])).toEqual([
      ["v1", "Trip", "album-2"],
      ["i1", "Trip", undefined],
      ["i2", null, undefined],
    ]);
  });
});

describe("playing a video of My files", () => {
  it("lets in a video by its name", async () => {
    expect(await browser().video("v1")).toEqual({ mediaType: "video/mp4", durationMs: null });
  });

  it("lets in the sounds the player plays, each with its own media type", async () => {
    const withSounds = tree();
    withSounds.push(
      { uid: "s1", name: "Dal.MP3", type: "file", size: 9 },
      { uid: "s2", name: "voice.ogg", type: "file", size: 9 },
      { uid: "s3", name: "take.flac", type: "file", size: 9 },
      { uid: "s4", name: "old.wma", type: "file", size: 9 },
    );
    const b = browser(fakeDrive(withSounds));
    expect(await b.video("s1")).toEqual({ mediaType: "audio/mpeg", durationMs: null });
    expect(await b.video("s2")).toEqual({ mediaType: "audio/ogg", durationMs: null });
    expect(await b.video("s3")).toEqual({ mediaType: "audio/flac", durationMs: null });
    await expect(b.video("s4")).rejects.toThrow(NOT_FOUND);
  });

  it("refuses a photo, a document, a folder, and anything in the app's own folder", async () => {
    await expect(browser().video("doc")).rejects.toThrow(NOT_FOUND);
    await expect(browser().video("i2")).rejects.toThrow(NOT_FOUND);
    await expect(browser().video("trip")).rejects.toThrow(NOT_FOUND);
    await expect(browser().video("faces")).rejects.toThrow(PROTECTED);
  });
});

describe("listing a zip of My files", () => {
  const withZip = () => {
    const nodes = tree();
    nodes.push({ uid: "z1", name: "Backup.ZIP", type: "file", size: 9 }, { uid: "z2", name: "backup.7z", type: "file", size: 9 });
    return nodes;
  };
  const listing = { entries: [{ path: "a.txt", size: 1, compressedSize: 1, modifiedMs: null, folder: false, encrypted: false, readable: true }], total: 1, truncated: false };

  it("reads a zip's entries through the zip reader", async () => {
    const asked: string[] = [];
    const b = new MyFilesBrowser(fakeDrive(withZip()), {
      mediaTypeOf,
      zipListing: async (_client, uid) => {
        asked.push(uid);
        return listing;
      },
    });
    expect(await b.zip("z1")).toEqual(listing);
    expect(asked).toEqual(["z1"]);
  });

  it("refuses another archive, a document, a folder, and anything in the app's own folder", async () => {
    const b = new MyFilesBrowser(fakeDrive(withZip()), { mediaTypeOf, zipListing: async () => listing });
    await expect(b.zip("z2")).rejects.toThrow(NOT_FOUND);
    await expect(b.zip("doc")).rejects.toThrow(NOT_FOUND);
    await expect(b.zip("trip")).rejects.toThrow(NOT_FOUND);
    await expect(b.zip("faces")).rejects.toThrow(PROTECTED);
  });
});

describe("opening a photo of My files in full", () => {
  it("lets in a photo by its name", async () => {
    expect(await browser().image("i1")).toEqual({ mediaType: "image/jpeg" });
  });

  it("refuses a video, a document, a folder, and anything in the app's own folder", async () => {
    await expect(browser().image("v1")).rejects.toThrow(NOT_FOUND);
    await expect(browser().image("doc")).rejects.toThrow(NOT_FOUND);
    await expect(browser().image("italy")).rejects.toThrow(NOT_FOUND);
    await expect(browser().image("faces")).rejects.toThrow(PROTECTED);
  });
});

describe("uploading into My files", () => {
  it("uploads each file under a free name in the folder and counts it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-up-"));
    temps.push(dir);
    writeFileSync(join(dir, "pizza.jpg"), "12345");
    writeFileSync(join(dir, "notes.txt"), "ab");
    const client = fakeDrive(tree());
    const b = browser(client);
    expect(await b.startUpload("italy", [join(dir, "pizza.jpg"), join(dir, "notes.txt"), join(dir, "missing.jpg")])).toEqual({ started: true });
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ running: false, total: 3, done: 2, failed: 1, bytesTotal: 7, bytesDone: 7, cancelled: false });
    expect(client.calls.uploaded).toEqual([
      { parent: "italy", name: "pizza (2).jpg", type: "file" },
      { parent: "italy", name: "notes.txt", type: "file" },
    ]);
    expect((await b.browse("italy")).items.map((i) => i.name)).toContain("pizza (2).jpg");
  });

  it("sends each file with the media type its name stands for, and some bytes for a name nothing knows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-types-"));
    temps.push(dir);
    const files = ["notes.md", "report.docx", "song.mp3", "drawing.svg", "app.ts", "data.bin", "README", ".env"];
    for (const name of files) writeFileSync(join(dir, name), "x");
    const client = fakeDrive(tree());
    const b = new MyFilesBrowser(client, { mediaTypeOf: appMediaTypeOf });

    await b.startUpload("f2", files.map((name) => join(dir, name)));
    await waitFor(() => !b.uploadStatus().running);

    expect(Object.fromEntries(client.calls.sent.map((s) => [s.name, s.mediaType]))).toEqual({
      "notes.md": "text/markdown",
      "report.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "song.mp3": "audio/mpeg",
      "drawing.svg": "image/svg+xml",
      "app.ts": "text/x-typescript",
      "data.bin": "application/octet-stream",
      README: "application/octet-stream",
      ".env": "application/octet-stream",
    });
  });

  it("sends empty files, long and accented names, and a large file a piece at a time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-odd-"));
    temps.push(dir);
    const long = `${"Árvíztűrő tükörfúrógép ".repeat(7).trim()}.txt`; // 227 bytes: Linux allows 255 per name
    writeFileSync(join(dir, "empty.txt"), "");
    writeFileSync(join(dir, long), "ok");
    writeFileSync(join(dir, "big.iso"), Buffer.alloc(4 * 1024 * 1024, 7));
    const client = fakeDrive(tree());
    const b = browser(client);

    await b.startUpload("f2", [join(dir, "empty.txt"), join(dir, long), join(dir, "big.iso")]);
    await waitFor(() => !b.uploadStatus().running);

    expect(b.uploadStatus()).toMatchObject({ total: 3, done: 3, failed: 0 });
    const sent = new Map(client.calls.sent.map((s) => [s.name, s]));
    expect(sent.get("empty.txt")?.size).toBe(0);
    expect(sent.get(long)?.size).toBe(2);
    expect(sent.get("big.iso")?.size).toBe(4 * 1024 * 1024);
    expect(sent.get("big.iso")!.chunks).toBeGreaterThan(1);
  });

  it("counts a name Drive refuses as failed and sends the rest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-refused-"));
    temps.push(dir);
    writeFileSync(join(dir, "a.txt"), "a");
    writeFileSync(join(dir, "refused.txt"), "b");
    writeFileSync(join(dir, "c.txt"), "c");
    const client = fakeDrive(tree());
    const upload = client.getFileUploader;
    client.getFileUploader = async (parentUid: string, name: string, metadata?: { mediaType: string }) => {
      if (name === "refused.txt") throw new ValidationError("Invalid name");
      return upload(parentUid, name, metadata);
    };
    const b = browser(client);

    await b.startUpload("f2", ["a.txt", "refused.txt", "c.txt"].map((name) => join(dir, name)));
    await waitFor(() => !b.uploadStatus().running);

    expect(b.uploadStatus()).toMatchObject({ total: 3, done: 2, failed: 1 });
    expect(client.calls.sent.map((s) => s.name)).toEqual(["a.txt", "c.txt"]);
  });

  it("lists each file with the folder it went into", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-rows-"));
    temps.push(dir);
    writeFileSync(join(dir, "pizza.jpg"), "12345");
    const b = browser(fakeDrive(tree()));

    await b.startUpload("italy", [join(dir, "pizza.jpg")]);
    await waitFor(() => !b.uploadStatus().running);

    expect(b.uploadStatus()).toMatchObject({
      itemsTotal: 1,
      items: [{ name: "pizza.jpg", folderUid: "italy", folderPath: "Utazás 2024/Olaszország", status: "done", size: 5, sent: 5 }],
    });
  });

  it("lists the files of a dropped folder under the folder made for it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-rowdir-"));
    temps.push(dir);
    mkdirSync(join(dir, "Work"));
    writeFileSync(join(dir, "Work", "plan.pdf"), "p");
    const b = browser(fakeDrive(tree()));

    await b.startUpload("f2", [join(dir, "Work")]);
    await waitFor(() => !b.uploadStatus().running);

    const [row] = b.uploadStatus().items;
    expect(row).toMatchObject({ name: "plan.pdf", folderPath: "Folder 2/Work", status: "done" });
    expect(row.folderUid).not.toBe("f2");
  });

  it("sends the failed files again into their folder on a retry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-retry-"));
    temps.push(dir);
    writeFileSync(join(dir, "a.txt"), "a");
    writeFileSync(join(dir, "flaky.txt"), "b");
    const client = fakeDrive(tree());
    const upload = client.getFileUploader;
    let refuse = true;
    client.getFileUploader = async (parentUid: string, name: string, metadata?: { mediaType: string }) => {
      if (name === "flaky.txt" && refuse) throw new Error("network");
      return upload(parentUid, name, metadata);
    };
    const b = browser(client);
    await b.startUpload("f2", ["a.txt", "flaky.txt"].map((name) => join(dir, name)));
    await waitFor(() => !b.uploadStatus().running);
    refuse = false;

    expect(b.retryUpload()).toEqual({ started: true });
    await waitFor(() => !b.uploadStatus().running);

    expect(b.uploadStatus()).toMatchObject({ total: 2, done: 2, failed: 0, bytesDone: 2 });
    expect(b.uploadStatus().items.map((i) => i.status)).toEqual(["done", "done"]);
    expect(client.calls.sent.map((s) => s.name)).toEqual(["a.txt", "flaky.txt"]);
  });

  it("sends a video again on a retry with the length the host read for it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-retrymedia-"));
    temps.push(dir);
    writeFileSync(join(dir, "film.mkv"), "v");
    const client = fakeDrive(tree());
    const upload = client.getFileUploader;
    const written: unknown[] = [];
    let refuse = true;
    client.getFileUploader = async (parentUid: string, name: string, metadata?: any) => {
      written.push(metadata?.additionalMetadata);
      if (refuse) throw new Error("network");
      return upload(parentUid, name, metadata);
    };
    const b = browser(client);
    const path = join(dir, "film.mkv");
    await b.startUpload("f2", [path], {}, { [path]: { width: 1920, height: 1080, durationSec: 60.5 } });
    await waitFor(() => !b.uploadStatus().running);
    refuse = false;

    b.retryUpload();
    await waitFor(() => !b.uploadStatus().running);

    expect(written).toEqual([
      { Media: { Width: 1920, Height: 1080, Duration: 60.5 } },
      { Media: { Width: 1920, Height: 1080, Duration: 60.5 } },
    ]);
  });

  it("starts nothing on a retry with nothing failed", async () => {
    const b = browser(fakeDrive(tree()));

    expect(b.retryUpload()).toEqual({ started: false });
  });

  it("forgets a finished upload once cleared", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-clear-"));
    temps.push(dir);
    writeFileSync(join(dir, "a.txt"), "a");
    const b = browser(fakeDrive(tree()));
    await b.startUpload("f2", [join(dir, "a.txt")]);
    await waitFor(() => !b.uploadStatus().running);

    b.clearUpload();

    expect(b.uploadStatus()).toMatchObject({ total: 0, done: 0, items: [], itemsTotal: 0 });
  });

  it("sends the files of a dropped folder with their own media types, dot files too", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-dirtypes-"));
    temps.push(dir);
    mkdirSync(join(dir, "Work"));
    writeFileSync(join(dir, "Work", "plan.pdf"), "p");
    writeFileSync(join(dir, "Work", ".gitignore"), "g");
    const client = fakeDrive(tree());
    const b = browser(client);

    await b.startUpload("f2", [join(dir, "Work")]);
    await waitFor(() => !b.uploadStatus().running);

    expect(Object.fromEntries(client.calls.sent.map((s) => [s.name, s.mediaType]))).toEqual({
      ".gitignore": "application/octet-stream",
      "plan.pdf": "application/pdf",
    });
  });

  it("refuses to upload into the app's own folder", async () => {
    await expect(browser().startUpload("ml", [])).rejects.toThrow(PROTECTED);
  });

  const names = (client: ReturnType<typeof fakeDrive>, uid: string) =>
    browser(client).browse(uid).then((l) => l.items.map((i) => `${i.kind}:${i.name}`));

  it("uploads a dropped folder with its whole tree, empty folders too, counting files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-tree-"));
    temps.push(dir);
    mkdirSync(join(dir, "Balaton", "Day 1"), { recursive: true });
    mkdirSync(join(dir, "Balaton", "Empty"));
    writeFileSync(join(dir, "Balaton", "lake.jpg"), "123");
    writeFileSync(join(dir, "Balaton", "Day 1", "boat.jpg"), "4567");
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.startUpload("trip", [join(dir, "Balaton")]);
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ running: false, total: 2, done: 2, failed: 0, bytesTotal: 7, bytesDone: 7, cancelled: false });
    const top = (await b.browse("trip")).items.find((i) => i.name === "Balaton")!;
    expect(await names(client, top.uid)).toEqual(["folder:Day 1", "folder:Empty", "file:lake.jpg"]);
    const day = (await b.browse(top.uid)).items.find((i) => i.name === "Day 1")!;
    expect(await names(client, day.uid)).toEqual(["file:boat.jpg"]);
  });

  it("gives a dropped folder a free name instead of filling a folder already there", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-clash-"));
    temps.push(dir);
    mkdirSync(join(dir, "Olaszország"));
    writeFileSync(join(dir, "Olaszország", "pizza.jpg"), "1");
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.startUpload("trip", [join(dir, "Olaszország")]);
    await waitFor(() => !b.uploadStatus().running);
    expect(await names(client, "italy")).toEqual(["file:Élet.JPG", "file:jegyek.pdf", "file:pizza.jpg"]);
    const made = (await b.browse("trip")).items.find((i) => i.name === "Olaszország (2)")!;
    expect(await names(client, made.uid)).toEqual(["file:pizza.jpg"]);
  });

  it("never names a dropped folder at the root as the app's own folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-app-"));
    temps.push(dir);
    mkdirSync(join(dir, "Photos for Proton"));
    const client = fakeDrive(tree().filter((n) => n.uid !== "app"));
    const b = browser(client);
    await b.startUpload(undefined, [join(dir, "Photos for Proton")]);
    await waitFor(() => !b.uploadStatus().running);
    expect(await names(client, "root")).toContain("folder:Photos for Proton (2)");
    expect(await names(client, "root")).not.toContain("folder:Photos for Proton");
  });

  it("does not follow a link inside a dropped folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-link-"));
    temps.push(dir);
    mkdirSync(join(dir, "elsewhere"));
    writeFileSync(join(dir, "elsewhere", "secret.jpg"), "x");
    mkdirSync(join(dir, "Drop"));
    writeFileSync(join(dir, "Drop", "kept.jpg"), "y");
    symlinkSync(join(dir, "elsewhere"), join(dir, "Drop", "link"), "junction");
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.startUpload("f2", [join(dir, "Drop")]);
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ total: 1, done: 1, failed: 0 });
    const made = (await b.browse("f2")).items.find((i) => i.name === "Drop")!;
    expect(await names(client, made.uid)).toEqual(["file:kept.jpg"]);
  });

  it("counts the files under a folder that could not be made as failed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-fail-"));
    temps.push(dir);
    mkdirSync(join(dir, "Box"));
    writeFileSync(join(dir, "Box", "a.jpg"), "1");
    writeFileSync(join(dir, "Box", "b.jpg"), "22");
    const client = fakeDrive(tree());
    client.createFolder = async () => {
      throw new Error("refused");
    };
    const b = browser(client);
    await b.startUpload("f2", [join(dir, "Box")]);
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ total: 2, done: 0, failed: 2 });
  });

  const jpeg = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: { r: 40, g: 120, b: 200 } } }).jpeg().toBuffer();

  const stagedFrame = async (base: string) => {
    mkdirSync(join(base, "pfp-frame"), { recursive: true });
    const frame = join(base, "pfp-frame", "frame-0123456789abcdef0123456789abcdef.jpg");
    writeFileSync(frame, await jpeg(1280, 720));
    return frame;
  };

  it("sends a photo up with a grid thumbnail and a preview", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-thumb-"));
    temps.push(dir);
    writeFileSync(join(dir, "sunset.jpg"), await jpeg(2400, 1600));
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.startUpload("f2", [join(dir, "sunset.jpg")]);
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ done: 1, failed: 0 });
    expect(client.calls.thumbs[0].thumbs.map((t) => t.type)).toEqual([ThumbnailType.Type1, ThumbnailType.Type2]);
    expect((await sharp(client.calls.thumbs[0].thumbs[0].thumbnail).metadata()).width).toBe(512);
  });

  it("sends a video up with thumbnails from the host's frame, then deletes the frame", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-frame-"));
    temps.push(dir);
    const video = join(dir, "clip.mp4");
    writeFileSync(video, "not really a video");
    const frame = await stagedFrame(dir);
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.startUpload("f2", [video], { [video.toUpperCase()]: frame });
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ done: 1, failed: 0 });
    expect(client.calls.thumbs[0].thumbs).toHaveLength(2);
    expect(existsSync(frame)).toBe(false);
  });

  it("neither reads nor deletes a frame path that is not the host's own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-foreign-"));
    temps.push(dir);
    const video = join(dir, "clip.mp4");
    writeFileSync(video, "not really a video");
    const precious = join(dir, "precious.jpg");
    writeFileSync(precious, await jpeg(800, 600));
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.startUpload("f2", [video], { [video]: precious });
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ done: 1, failed: 0 });
    expect(client.calls.thumbs[0].thumbs).toEqual([]);
    expect(existsSync(precious)).toBe(true);
  });

  it("still uploads a photo it cannot decode, without thumbnails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-broken-"));
    temps.push(dir);
    writeFileSync(join(dir, "broken.jpg"), "not a jpeg at all");
    const client = fakeDrive(tree());
    const b = browser(client);
    await b.startUpload("f2", [join(dir, "broken.jpg")]);
    await waitFor(() => !b.uploadStatus().running);
    expect(b.uploadStatus()).toMatchObject({ done: 1, failed: 0 });
    expect(client.calls.thumbs[0].thumbs).toEqual([]);
  });

  it("deletes an unused frame when the upload is refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-refused-"));
    temps.push(dir);
    const frame = await stagedFrame(dir);
    await expect(browser().startUpload("ml", [join(dir, "clip.mp4")], { [join(dir, "clip.mp4")]: frame })).rejects.toThrow(PROTECTED);
    expect(existsSync(frame)).toBe(false);
  });

  it("deletes the frames of files a cancel left unsent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-cancel-"));
    temps.push(dir);
    const first = join(dir, "notes.txt");
    writeFileSync(first, "ab");
    const video = join(dir, "clip.mp4");
    writeFileSync(video, "not really a video");
    const frame = await stagedFrame(dir);
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    const client = fakeDrive(tree());
    client.getAvailableName = async (_parent: string, name: string) => {
      await gate;
      return name;
    };
    const b = browser(client);
    await b.startUpload("f2", [first, video], { [video]: frame });
    await new Promise((r) => setTimeout(r, 20));
    b.cancelUpload();
    release();
    await waitFor(() => !b.uploadStatus().running);
    expect(client.calls.thumbs.map((t) => t.name)).not.toContain("clip.mp4");
    expect(existsSync(frame)).toBe(false);
  });
});

describe("downloading from My files", () => {
  it("keeps the folder tree and never writes over what the folder has", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-down-"));
    temps.push(dir);
    mkdirSync(join(dir, "Olaszország"));
    writeFileSync(join(dir, "a.png"), "mine");
    const b = browser();
    await b.startDownload(["italy", "a.png"], dir);
    await waitFor(() => !b.downloadStatus().running);
    expect(b.downloadStatus()).toMatchObject({ running: false, total: 4, done: 4, failed: 0 });
    expect(readFileSync(join(dir, "a.png"), "utf8")).toBe("mine");
    expect(readFileSync(join(dir, "a (2).png"), "utf8")).toBe("a.png");
    expect(readFileSync(join(dir, "Olaszország (2)", "pizza.jpg"), "utf8")).toBe("i2");
    expect(existsSync(join(dir, "Olaszország (2)", "jegyek.pdf"))).toBe(true);
  });

  it("leaves Proton Docs and Sheets out, chosen or inside a chosen folder, without counting them as failed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-down-"));
    temps.push(dir);
    const withDocs = tree();
    withDocs.push(
      { uid: "pd", name: "Plan", type: "file", mediaType: "application/vnd.proton.doc" },
      { uid: "box", name: "Box", type: "folder", children: [
        { uid: "ps", name: "Sums", type: "file", mediaType: "application/vnd.proton.sheet" },
        { uid: "n1", name: "note.txt", type: "file", size: 2 },
      ] },
    );
    const b = browser(fakeDrive(withDocs));
    await b.startDownload(["pd", "box"], dir);
    await waitFor(() => !b.downloadStatus().running);
    expect(b.downloadStatus()).toMatchObject({ running: false, total: 1, done: 1, failed: 0 });
    expect(readdirSync(join(dir, "Box"))).toEqual(["note.txt"]);
    expect(existsSync(join(dir, "Plan"))).toBe(false);
  });
});

/** Polls a read for the viewer until it is in, as the window does. */
async function readWhole(b: MyFilesBrowser, uid: string) {
  for (;;) {
    const status = b.content(uid, "text");
    if (status.state === "ready") return status.value;
    await new Promise((r) => setTimeout(r, 1));
  }
}

describe("a file's content", () => {
  it("is never read, saved or opened in the browser inside the app's own folder", async () => {
    const b = browser();
    await expect(readWhole(b, "faces")).rejects.toThrow(PROTECTED);
    await expect(b.saveText("faces", Buffer.from("x"), "r1")).rejects.toThrow(PROTECTED);
    await expect(b.webUrl("faces")).rejects.toThrow(PROTECTED);
  });

  it("is saved against the revision on the server, not the one this client has cached", async () => {
    const drive = fakeDrive(tree());
    const withRevision = (uid: string) => async (nodeUid: string) => ({
      ...(await drive.getNode(nodeUid)),
      activeRevision: { ok: true, value: { uid } },
    });
    const cached = { ...drive, getNode: withRevision("rev-old") };
    const server = { ...drive, getNode: withRevision("rev-new") };
    const b = new MyFilesBrowser(cached, { mediaTypeOf, fresh: () => server });
    await expect(b.saveText("b.txt", Buffer.from("mine"), "rev-old")).rejects.toThrow(CHANGED);
  });
});

describe("the folders kept on this computer", () => {
  /** A disk file the kept listings write to, shared by browsers made one after another, as across a restart. */
  const disk = () => {
    let bytes: Buffer | null = null;
    return { read: () => bytes, write: (plain: Buffer) => void (bytes = Buffer.from(plain)) };
  };
  const names = (l: { items: { name: string }[] } | null) => l?.items.map((i) => i.name);

  it("has nothing for a folder never read", () => {
    const b = new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings(disk()) });

    expect(b.kept("italy")).toBeNull();
    expect(b.kept()).toBeNull();
  });

  it("shows a folder as last read after a restart, then Drive's renamed and trashed items replace it", async () => {
    const file = disk();
    const drive = fakeDrive(tree());
    await new MyFilesBrowser(drive, { mediaTypeOf, kept: new KeptListings(file) }).browse("italy");
    await drive.renameNode("i2", "pizza napoli.jpg");
    for await (const _ of drive.trashNodes(["doc"])) void _;
    const after = new MyFilesBrowser(drive, { mediaTypeOf, kept: new KeptListings(file) });

    const stale = after.kept("italy");
    const read = await after.browse("italy");

    expect(names(stale)).toEqual(["Élet.JPG", "jegyek.pdf", "pizza.jpg"]);
    expect(stale?.path.map((p) => p.name)).toEqual(["", "Utazás 2024", "Olaszország"]);
    expect(names(read)).toEqual(["Élet.JPG", "pizza napoli.jpg"]);
    expect(names(after.kept("italy"))).toEqual(["Élet.JPG", "pizza napoli.jpg"]);
  });

  it("keeps the top of My files for a look with no folder named", async () => {
    const file = disk();
    await new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings(file) }).browse();

    const kept = new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings(file) }).kept();

    expect(kept?.folderUid).toBe("root");
    expect(names(kept)).toEqual(["Folder 2", "folder 10", "Utazás 2024", "a.png", "b.txt"]);
  });

  it("follows a rename and a move to the trash made here before Drive is read again", async () => {
    const file = disk();
    const b = new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings(file) });
    await b.browse("italy");

    await b.rename("i1", "Life.jpg");
    await b.trash(["doc"]);

    expect(names(new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings(file) }).kept("italy"))).toEqual(["Life.jpg", "pizza.jpg"]);
  });

  it("follows a version restored here, and refuses one in the app's own folder", async () => {
    const file = disk();
    const drive = Object.assign(fakeDrive(tree()), {
      restored: [] as string[],
      iterateRevisions: async function* () {
        yield { uid: "rev-2", state: "active", creationTime: new Date(2026, 10, 2), storageSize: 9, contentAuthor: { ok: true, value: null } };
        yield { uid: "rev-1", state: "superseded", creationTime: new Date(2026, 10, 1), storageSize: 8, contentAuthor: { ok: true, value: null } };
      },
      restoreRevision: async (uid: string) => void drive.restored.push(uid),
    });
    const b = new MyFilesBrowser(drive, { mediaTypeOf, kept: new KeptListings(file) });
    await b.browse("italy");

    await b.restoreVersion("i1", "rev-1");

    expect(drive.restored).toEqual(["rev-1"]);
    expect(b.revisionOf("i1")).toBe("rev-1");
    await expect(b.restoreVersion("faces", "rev-1")).rejects.toThrow(PROTECTED);
    await expect(b.versions("faces")).rejects.toThrow(PROTECTED);
  });

  it("starts over from Drive when the kept copy cannot be read", () => {
    const b = new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings({ read: () => Buffer.from("{not json"), write: () => {} }) });

    expect(b.kept("italy")).toBeNull();
  });
});

describe("a save while the network is down", () => {
  it("fails with the network's own error, not as a file gone, so the edit can wait for it", async () => {
    const drive = fakeDrive(tree());
    const down = Object.assign(new Error("fetch failed"), { name: "ConnectionError" });
    const offline = { ...drive, getNode: async () => Promise.reject(down) };
    const b = new MyFilesBrowser(offline, { mediaTypeOf });

    await expect(b.saveText("b.txt", Buffer.from("mine"), "r1")).rejects.toBe(down);
  });

  it("knows a file's name, type and folder from the folder read here, without asking Drive", async () => {
    const b = browser();
    await b.browse("italy");

    expect(b.placeOf("i2")).toEqual({ name: "pizza.jpg", mediaType: "image/jpeg", parentUid: "italy" });
  });

  it("knows it after a restart from the folders kept on this computer", async () => {
    let bytes: Buffer | null = null;
    const file = { read: () => bytes, write: (plain: Buffer) => void (bytes = Buffer.from(plain)) };
    await new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings(file) }).browse("italy");

    const after = new MyFilesBrowser(fakeDrive(tree()), { mediaTypeOf, kept: new KeptListings(file) });

    expect(after.placeOf("i1")).toEqual({ name: "Élet.JPG", mediaType: "image/jpeg", parentUid: "italy" });
  });

  it("knows a file opened from outside any folder read here, as Drive gave it on opening", async () => {
    const b = browser();
    await b.editorSource("i2").catch(() => undefined);

    expect(b.placeOf("i2")).toEqual({ name: "pizza.jpg", mediaType: "image/jpeg", parentUid: "italy" });
  });

  it("keeps it for a save after the network dropped and the listings were let go", async () => {
    const b = browser();
    await readWhole(b, "b.txt").catch(() => undefined);
    b.invalidate();

    expect(b.placeOf("b.txt")).toEqual({ name: "b.txt", mediaType: "text/plain", parentUid: "root" });
  });

  it("knows nothing of a file in no folder read here", () => {
    expect(browser().placeOf("i1")).toBeNull();
  });
});

/** The same Drive with a computer syncing beside My files, and a folder that belongs to no computer. */
function withComputer() {
  const client: any = fakeDrive(tree());
  const node = (uid: string, name: string, type: "file" | "folder", parentUid?: string) => ({
    uid,
    parentUid,
    name: { ok: true, value: name },
    type,
    activeRevision: { ok: true, value: { uid: `rev-${uid}`, claimedSize: 7, claimedModificationTime: new Date(2022, 1, 3) } },
  });
  const pc = new Map<string, any>([
    ["pcroot", node("pcroot", "Computer root", "folder")],
    ["docs", node("docs", "Documents", "folder", "pcroot")],
    ["notes", node("notes", "notes.txt", "file", "docs")],
    ["shot", node("shot", "shot.jpg", "file", "pcroot")],
    ["stray", node("stray", "Stray", "folder")],
  ]);
  const ownNode = client.getNode;
  const ownChildren = client.iterateFolderChildren;
  const calls = { devices: 0 };
  Object.assign(client, {
    deviceCalls: calls,
    getNode: async (uid: string) => pc.get(uid) ?? ownNode(uid),
    iterateFolderChildren: async function* (uid: string) {
      if (!pc.has(uid)) {
        yield* ownChildren(uid);
        return;
      }
      for (const n of pc.values()) if (n.parentUid === uid) yield n;
    },
    iterateDevices: async function* () {
      calls.devices++;
      yield { uid: "dev1", type: "Windows", name: { ok: true, value: "Office PC" }, rootFolderUid: "pcroot", creationTime: new Date(0), shareId: "s" };
    },
    getFileRevisionDownloader: async () => ({
      downloadToStream: (sink: WritableStream<Uint8Array>) => ({
        completion: async () => {
          const writer = sink.getWriter();
          await writer.write(new TextEncoder().encode("synced text"));
          await writer.close();
        },
      }),
    }),
  });
  return client;
}

describe("a computer's synced folders", () => {
  it("opens a computer's root folder with the path starting at the computer", async () => {
    const listing = await browser(withComputer()).browse("pcroot");

    expect(listing.onDevice).toBe(true);
    expect(listing.path).toEqual([{ uid: "pcroot", name: "Office PC" }]);
    expect(listing.items.map((i) => [i.name, i.onDevice])).toEqual([
      ["Documents", true],
      ["shot.jpg", true],
    ]);
  });

  it("opens a folder deeper on the computer", async () => {
    const listing = await browser(withComputer()).browse("docs");

    expect(listing.path).toEqual([
      { uid: "pcroot", name: "Office PC" },
      { uid: "docs", name: "Documents" },
    ]);
    expect(listing.items.map((i) => i.name)).toEqual(["notes.txt"]);
  });

  it("reads a file synced from a computer", async () => {
    const content = await readWhole(browser(withComputer()), "notes");

    expect(Buffer.from(content.base64, "base64").toString()).toBe("synced text");
  });

  it("refuses every change on a computer but a move to the trash", async () => {
    const client = withComputer();
    const b = browser(client);

    await expect(b.rename("notes", "x.txt")).rejects.toThrow(READ_ONLY);
    await expect(b.createFolder("docs", "New")).rejects.toThrow(READ_ONLY);
    await expect(b.saveText("notes", Buffer.from("x"), "r1")).rejects.toThrow(READ_ONLY);
    expect(client.calls).toMatchObject({ renamed: [], created: [], trashed: [] });
  });

  it("moves an item on a computer to the trash", async () => {
    const client = withComputer();
    const sent: string[][] = [];
    client.trashNodes = async function* (uids: string[]) {
      sent.push(uids);
      for (const uid of uids) yield { uid, ok: true };
    };
    const b = browser(client);

    const done = await b.trash(["shot"]);

    expect(done).toEqual([{ uid: "shot", ok: true }]);
    expect(sent).toEqual([["shot"]]);
  });

  it("never moves a computer's own folder to the trash", async () => {
    const client = withComputer();
    const b = browser(client);

    await expect(b.trash(["pcroot"])).rejects.toThrow(READ_ONLY);
    expect(client.calls).toMatchObject({ trashed: [] });
  });

  it("refuses an upload, a new version and an edited copy on a computer", async () => {
    const client = withComputer();
    const b = browser(client);

    await expect(b.startUpload("docs", [])).rejects.toThrow(READ_ONLY);
    await expect(b.createFolder("pcroot", "New")).rejects.toThrow(READ_ONLY);
    await expect(b.restoreVersion("notes", "rev-old")).rejects.toThrow(READ_ONLY);
    await expect(b.saveEditedPhoto("shot", Buffer.from("x"), "rev-shot")).rejects.toThrow(READ_ONLY);
    await expect(b.saveEditedVideo("shot", { path: "x.mp4", ext: "mp4" } as any)).rejects.toThrow(READ_ONLY);
    expect(client.calls).toMatchObject({ renamed: [], created: [], trashed: [] });
  });

  it("names the items that lie on a computer, its root folder among them", async () => {
    const b = browser(withComputer());

    expect([...(await b.onComputers(["notes", "docs", "pcroot", "b.txt", "stray", "gone"]))].sort()).toEqual(["docs", "notes", "pcroot"]);
  });

  it("does not look at items on the volume it is told to skip", async () => {
    const client = withComputer();
    const asked: string[] = [];
    const getNode = client.getNode;
    client.getNode = async (uid: string) => {
      asked.push(uid);
      return getNode(uid);
    };

    expect([...(await browser(client).onComputers(["photos~p1", "notes"], "photos"))]).toEqual(["notes"]);
    expect(asked).not.toContain("photos~p1");
  });

  it("still refuses a folder outside My files that is on no computer", async () => {
    await expect(browser(withComputer()).browse("stray")).rejects.toThrow(PROTECTED);
  });

  it("reads the computers once for a minute of misses", async () => {
    const client = withComputer();
    const b = browser(client);

    await expect(b.browse("stray")).rejects.toThrow(PROTECTED);
    await expect(b.browse("stray")).rejects.toThrow(PROTECTED);

    expect(client.deviceCalls.devices).toBe(1);
  });

  it("never keeps a computer's folder in My files' offline listings", async () => {
    let bytes: Buffer | null = null;
    const file = { read: () => bytes, write: (plain: Buffer) => void (bytes = Buffer.from(plain)) };
    const b = new MyFilesBrowser(withComputer(), { mediaTypeOf, kept: new KeptListings(file) });

    await b.browse("pcroot");

    expect(b.kept("pcroot")).toBeNull();
  });
});

describe("uploadLocalFile under its own name", () => {
  function exactClient(fail?: unknown) {
    const seen: { names: string[]; revisions: string[]; metadata: any[]; asked: number } = { names: [], revisions: [], metadata: [], asked: 0 };
    const sender = {
      uploadFromStream: async (stream: ReadableStream, _thumbs: unknown, progress: (n: number) => void) => {
        for await (const chunk of stream as any) progress((chunk as Uint8Array).length);
        return { completion: async () => ({}) };
      },
    };
    const client = {
      getAvailableName: async (_parent: string, name: string) => {
        seen.asked++;
        return `${name} (2)`;
      },
      getFileUploader: async (_parent: string, name: string, metadata: any) => {
        seen.names.push(name);
        seen.metadata.push(metadata);
        if (fail) throw fail;
        return sender;
      },
      getFileRevisionUploader: async (uid: string, metadata: any) => {
        seen.revisions.push(uid);
        seen.metadata.push(metadata);
        return sender;
      },
    };
    return { client, seen };
  }

  function localFile() {
    const dir = mkdtempSync(join(tmpdir(), "pfp-myfiles-exact-"));
    temps.push(dir);
    const path = join(dir, "notes.txt");
    writeFileSync(path, "hello");
    return { path, size: 5, modified: new Date("2026-12-01T10:00:00Z") };
  }

  const sameName = (unfinished: boolean) =>
    Object.assign(new Error("A file or folder with that name already exists"), { name: "NodeWithSameNameExistsValidationError", code: 2500, isUnfinishedUpload: unfinished });

  it("sends the file under its own name without asking for a free one, replacing a draft left behind", async () => {
    const { client, seen } = exactClient();

    await uploadLocalFile(client, () => null, "v~p", localFile(), { exact: true, signal: new AbortController().signal, progress: () => {} });

    expect(seen.names).toEqual(["notes.txt"]);
    expect(seen.asked).toBe(0);
    expect(seen.metadata[0].overrideExistingDraftByOtherClient).toBe(true);
  });

  it("answers NAME_TAKEN when Drive holds a finished file of the name", async () => {
    const { client } = exactClient(sameName(false));

    await expect(
      uploadLocalFile(client, () => null, "v~p", localFile(), { exact: true, signal: new AbortController().signal, progress: () => {} }),
    ).rejects.toThrow(NAME_TAKEN);
  });

  it("fails as an upload, not as a taken name, when a draft under the name could not be replaced", async () => {
    const { client } = exactClient(sameName(true));

    await expect(
      uploadLocalFile(client, () => null, "v~p", localFile(), { exact: true, signal: new AbortController().signal, progress: () => {} }),
    ).rejects.toMatchObject({ isUnfinishedUpload: true });
  });

  it("sends the file as a new revision of the file it names", async () => {
    const { client, seen } = exactClient();

    await uploadLocalFile(client, () => null, "v~p", localFile(), { revisionOf: "v~f", signal: new AbortController().signal, progress: () => {} });

    expect(seen.revisions).toEqual(["v~f"]);
    expect(seen.names).toEqual([]);
    expect(seen.asked).toBe(0);
  });

  it("writes a video's size and length the host read, as a Photos upload does", async () => {
    const { client, seen } = exactClient();

    await uploadLocalFile(client, () => null, "v~p", localFile(), { media: { width: 3840, height: 2160, durationSec: 2453.984 }, signal: new AbortController().signal, progress: () => {} });

    expect(seen.metadata[0].additionalMetadata).toEqual({ Media: { Width: 3840, Height: 2160, Duration: 2453.984 } });
  });

  it("writes no media block for a file the host said nothing about", async () => {
    const { client, seen } = exactClient();

    await uploadLocalFile(client, () => null, "v~p", localFile(), { signal: new AbortController().signal, progress: () => {} });

    expect(seen.metadata[0]).not.toHaveProperty("additionalMetadata");
  });

  it("takes a free name and leaves drafts alone without exact", async () => {
    const { client, seen } = exactClient();

    await uploadLocalFile(client, () => null, "v~p", localFile(), { signal: new AbortController().signal, progress: () => {} });

    expect(seen.names).toEqual(["notes.txt (2)"]);
    expect(seen.metadata[0].overrideExistingDraftByOtherClient).toBeUndefined();
  });
});
