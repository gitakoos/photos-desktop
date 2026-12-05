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

import sharp from "sharp";
import { describe, it, expect, vi } from "vitest";

import {
  addCopyToAlbum,
  cameraOf,
  downloadToBuffer,
  editedName,
  editorPixels,
  joinSourceAlbum,
  locationOf,
  pixelCapEdge,
  saveCloudEdit,
  savedEditName,
} from "./editor.ts";
import { isStall } from "./stallGuard.ts";

describe("editedName", () => {
  const when = new Date(2026, 8, 5, 14, 3, 9); // 2026-09-05 14:03:09 local

  it("names a copy that is not an edit by the stem it is given, without the edit tag", () => {
    expect(savedEditName({ name: "Collage", fileStem: "Collage" }, when)).toBe("Collage_20260905_140309.jpg");
    expect(savedEditName({ name: "beach.jpg" }, when)).toBe("beach_edit_20260905_140309.jpg");
    expect(savedEditName({ name: "beach.jpg", fileStem: "../a/b:c" }, when)).toBe("..abc_20260905_140309.jpg");
    expect(savedEditName({ name: "beach.jpg", fileStem: "  " }, when)).toBe("beach_edit_20260905_140309.jpg");
  });

  it("keeps the stem and stamps a local timestamp with a .jpg extension", () => {
    expect(editedName("beach.HEIC", when)).toBe("beach_edit_20260905_140309.jpg");
  });

  it("replaces the source extension whatever it was", () => {
    expect(editedName("clip.png", when)).toBe("clip_edit_20260905_140309.jpg");
  });

  it("handles a name with no extension", () => {
    expect(editedName("noext", when)).toBe("noext_edit_20260905_140309.jpg");
  });

  it("handles a name that is only an extension (a dotfile)", () => {
    // lastIndexOf('.') is 0, so the whole thing is the stem, not an extension.
    expect(editedName(".gitignore", when)).toBe(".gitignore_edit_20260905_140309.jpg");
  });

  it("falls back to a stem for an empty or blank name", () => {
    expect(editedName("", when)).toBe("photo_edit_20260905_140309.jpg");
    expect(editedName("   ", when)).toBe("photo_edit_20260905_140309.jpg");
  });

  it("zero-pads every field", () => {
    expect(editedName("x.jpg", new Date(2026, 0, 1, 0, 0, 0))).toBe("x_edit_20260101_000000.jpg");
  });
});

describe("locationOf", () => {
  it("reads a valid pair in either casing", () => {
    expect(locationOf({ Location: { Latitude: 47.5, Longitude: 19.05 } })).toEqual({
      latitude: 47.5,
      longitude: 19.05,
    });
    expect(locationOf({ location: { latitude: -33.9, longitude: 151.2 } })).toEqual({
      latitude: -33.9,
      longitude: 151.2,
    });
  });

  it("keeps a real zero coordinate", () => {
    expect(locationOf({ Location: { Latitude: 0, Longitude: 0 } })).toEqual({
      latitude: 0,
      longitude: 0,
    });
  });

  it("rejects a half pair, out-of-range values, and a missing block", () => {
    expect(locationOf({ Location: { Latitude: 47.5 } })).toEqual({ latitude: null, longitude: null });
    expect(locationOf({ Location: { Latitude: 200, Longitude: 19 } })).toEqual({
      latitude: null,
      longitude: null,
    });
    expect(locationOf(null)).toEqual({ latitude: null, longitude: null });
    expect(locationOf({})).toEqual({ latitude: null, longitude: null });
  });
});

describe("cameraOf", () => {
  it("reads and trims the device in either casing", () => {
    expect(cameraOf({ Camera: { Device: "  Apple iPhone 15  " } })).toBe("Apple iPhone 15");
    expect(cameraOf({ camera: { device: "Pixel 8" } })).toBe("Pixel 8");
  });

  it("is null when absent or blank", () => {
    expect(cameraOf(null)).toBeNull();
    expect(cameraOf({})).toBeNull();
    expect(cameraOf({ Camera: { Device: "   " } })).toBeNull();
  });
});

describe("addCopyToAlbum", () => {
  it("adds the saved copy, alone, to the album it was opened from", async () => {
    const add = vi.fn(async () => [{ uid: "vol~copy", ok: true }]);
    const added = await addCopyToAlbum(add, "vol~album", "vol~copy");
    expect(added).toBe(true);
    expect(add).toHaveBeenCalledWith("vol~album", ["vol~copy"]);
  });

  it("reports a copy the server refused to add", async () => {
    const add = async () => [{ uid: "vol~copy", ok: false, error: "album is full" }];
    expect(await addCopyToAlbum(add, "vol~album", "vol~copy")).toBe(false);
  });

  it("reports an add that came back with no answer for the copy", async () => {
    const add = async () => [];
    expect(await addCopyToAlbum(add, "vol~album", "vol~copy")).toBe(false);
  });

  it("reports a thrown add instead of failing the save", async () => {
    const add = async (): Promise<{ uid: string; ok: boolean }[]> => {
      throw new Error("Not signed in");
    };
    expect(await addCopyToAlbum(add, "vol~album", "vol~copy")).toBe(false);
  });
});

describe("joinSourceAlbum", () => {
  it("leaves a copy saved outside an album as it is, without asking to add it", async () => {
    const add = vi.fn(async () => [{ uid: "vol~copy", ok: true }]);
    const out = await joinSourceAlbum(add, { uid: "vol~copy", size: 10 }, null);
    expect(out).toEqual({ uid: "vol~copy", size: 10 });
    expect(add).not.toHaveBeenCalled();
  });

  it("returns the saved copy unmarked once it is in the album", async () => {
    const add = async () => [{ uid: "vol~copy", ok: true }];
    expect(await joinSourceAlbum(add, { uid: "vol~copy" }, "vol~album")).toEqual({ uid: "vol~copy" });
  });

  it("keeps the saved copy and marks it when the album add fails", async () => {
    const add = async () => [{ uid: "vol~copy", ok: false, error: "refused" }];
    expect(await joinSourceAlbum(add, { uid: "vol~copy", size: 10 }, "vol~album")).toEqual({
      uid: "vol~copy",
      size: 10,
      albumFailed: true,
    });
  });
});

describe("a download under a time limit", () => {
  /** A client whose one slot is held, so a downloader waits for it until its signal fires; `free` lets it through. */
  function heldSlot() {
    const state = { asked: 0, released: 0, free: () => {} };
    const client = {
      getFileDownloader(_uid: string, signal: AbortSignal) {
        state.asked++;
        return new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("AbortError")), { once: true });
          state.free = () =>
            resolve({
              downloadToStream: () => ({
                completion: async () => {
                  state.released++;
                  if (signal.aborted) throw new Error("AbortError");
                },
              }),
            });
        });
      },
    };
    return { client, state };
  }

  it("gives up on the wait for a download slot", async () => {
    const { client } = heldSlot();
    const err = await downloadToBuffer(client, "vol~a", 20).catch((e) => e);
    expect(isStall(err)).toBe(true);
  });

  it("hands back a slot that comes after the wait was given up on", async () => {
    const { client, state } = heldSlot();
    client.getFileDownloader = (_uid: string, _signal: AbortSignal) => {
      state.asked++;
      return new Promise((resolve) => {
        state.free = () =>
          resolve({
            downloadToStream: () => ({
              completion: async () => {
                state.released++;
              },
            }),
          });
      });
    };
    await expect(downloadToBuffer(client, "vol~a", 20)).rejects.toSatisfy(isStall);
    state.free();
    await vi.waitFor(() => expect(state.released).toBe(1));
  });
});

describe("editorPixels", () => {
  const solid = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: { r: 40, g: 90, b: 160 } } });

  it("opens an upright JPEG larger than 4096 px at its own size, byte for byte", async () => {
    const bytes = await solid(6000, 4000).jpeg().toBuffer();

    const pixels = await editorPixels(bytes);

    expect(pixels).toEqual({ bytes, mediaType: "image/jpeg", width: 6000, height: 4000 });
  });

  it("opens an upright PNG as it is, under its own media type", async () => {
    const bytes = await solid(300, 200).png().toBuffer();

    const pixels = await editorPixels(bytes);

    expect(pixels).toEqual({ bytes, mediaType: "image/png", width: 300, height: 200 });
  });

  it("turns a photo with an EXIF rotation upright, its sides swapped", async () => {
    const bytes = await solid(600, 400).jpeg().withMetadata({ orientation: 6 }).toBuffer();

    const pixels = await editorPixels(bytes);

    expect([pixels.mediaType, pixels.width, pixels.height]).toEqual(["image/jpeg", 400, 600]);
    expect((await sharp(pixels.bytes).metadata()).orientation ?? 1).toBe(1);
  });

  it("keeps the long side within the edge it is given", async () => {
    const bytes = await solid(6000, 4000).jpeg().toBuffer();

    const pixels = await editorPixels(bytes, 1200);

    expect([pixels.mediaType, pixels.width, pixels.height]).toEqual(["image/jpeg", 1200, 800]);
  });

  it("keeps a wide photo within the pixels it is given, its height kept in proportion", async () => {
    const bytes = await solid(6000, 1000).jpeg().toBuffer();

    const pixels = await editorPixels(bytes, undefined, 1_500_000);

    expect([pixels.mediaType, pixels.width, pixels.height]).toEqual(["image/jpeg", 3000, 500]);
  });

  it("never enlarges a photo smaller than the edge it is given", async () => {
    const bytes = await solid(300, 200).jpeg().toBuffer();

    const pixels = await editorPixels(bytes, 1200);

    expect([pixels.width, pixels.height]).toEqual([300, 200]);
  });

  it("re-encodes a format the webview cannot open as a full-size JPEG", async () => {
    const bytes = await solid(5000, 3000).tiff().toBuffer();

    const pixels = await editorPixels(bytes);

    expect([pixels.mediaType, pixels.width, pixels.height]).toEqual(["image/jpeg", 5000, 3000]);
  });

  it("refuses bytes that are not an image", async () => {
    await expect(editorPixels(Buffer.from("not an image"))).rejects.toThrow("UNSUPPORTED");
  });
});

describe("pixelCapEdge", () => {
  it("leaves a 108 MP photo whole", () => {
    expect(pixelCapEdge(12000, 9000)).toBeUndefined();
  });

  it("shrinks a 200 MP photo to the long edge that fits the cap", () => {
    expect(pixelCapEdge(16320, 12240)).toBe(13063);
  });

  it("shrinks a photo to the long edge that fits a smaller pixel limit it is given", () => {
    expect(pixelCapEdge(12000, 2000, 6_000_000)).toBe(6000);
  });
});

describe("saving an edited cloud photo", () => {
  /** A photos client whose uploader writes down the name, media type and bytes it was given. */
  function photosThatKeep() {
    const got: { name: string; mediaType: string; bytes: Buffer }[] = [];
    const photos = {
      getFileUploader: async (name: string, meta: { mediaType: string }) => ({
        uploadFromStream: async (stream: ReadableStream<Uint8Array>) => {
          const parts: Buffer[] = [];
          for await (const part of stream as unknown as AsyncIterable<Uint8Array>) parts.push(Buffer.from(part));
          got.push({ name, mediaType: meta.mediaType, bytes: Buffer.concat(parts) });
          return { completion: async () => ({ nodeUid: "vol~new" }) };
        },
      }),
    };
    return { photos, got };
  }

  const meta = { name: "shot.png", captureTime: null, camera: null, latitude: null, longitude: null };

  it("goes up as a JPEG by default", async () => {
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const { photos, got } = photosThatKeep();

    await saveCloudEdit(photos, jpeg.toString("base64"), meta, { name: "shot_edit.jpg" });

    expect(got[0]!.mediaType).toBe("image/jpeg");
    expect(got[0]!.bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("goes up in the format it is asked for", async () => {
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const { photos, got } = photosThatKeep();

    await saveCloudEdit(photos, jpeg.toString("base64"), meta, { name: "shot.png", format: "png" });

    expect(got[0]).toMatchObject({ name: "shot.png", mediaType: "image/png" });
    expect(got[0]!.bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  });
});
