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

import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const invoke = vi.fn();
vi.mock("./rpc", () => ({ rpc: (...args: unknown[]) => rpc(...args) }));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string, scheme = "asset") => `${scheme}://localhost/${path}`,
  invoke: (...args: unknown[]) => invoke(...args),
}));

type Store = typeof import("./originalStore");
let store: Store;

const staged = (decode?: string) => ({
  state: "ready",
  via: "file",
  path: "C:\Temp\pfp-view\a1.heic",
  size: 10,
  ...(decode ? { decode } : {}),
});
const DECODED_URL = "http://asset.localhost/C%3A%5CTemp%5Cpfp-view%5Clocal-1.jpg";
const DECODED = { url: DECODED_URL, name: "local-1.jpg" };
const never = () => false;
const lastGetOriginal = () => rpc.mock.calls.filter((call) => call[0] === "getOriginal").pop()?.[1];

beforeEach(async () => {
  rpc.mockReset();
  invoke.mockReset();
  vi.resetModules();
  store = await import("./originalStore");
});

describe("fetchOriginal for a staged original the host decodes", () => {
  it("shows the host's decode of the staged file", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockResolvedValue(DECODED);

    const url = await store.fetchOriginal("uid-A", never);

    expect(url).toBe(DECODED_URL);
    expect(invoke).toHaveBeenCalledWith("decode_staged_original", { path: "C:\Temp\pfp-view\a1.heic" });
  });

  it("tells the sidecar which JPEG the host made, for Copy text to read", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockResolvedValue(DECODED);

    await store.fetchOriginal("uid-A", never);

    expect(rpc).toHaveBeenLastCalledWith("originalDecoded", { uid: "uid-A", name: "local-1.jpg" });
  });

  it("tells the sidecar the host made no JPEG when the decode fails", async () => {
    rpc.mockResolvedValue(staged("dng"));
    invoke.mockRejectedValue("decode_staged_original/failed");

    await store.fetchOriginal("uid-A", never);

    expect(rpc).toHaveBeenLastCalledWith("originalDecoded", { uid: "uid-A", name: null });
  });

  it("tells the sidecar nothing of a decode the viewer left", async () => {
    let left = false;
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockImplementationOnce(async () => {
      left = true;
      return DECODED;
    });
    invoke.mockResolvedValue(undefined);

    await store.fetchOriginal("uid-A", () => left);

    expect(rpc).not.toHaveBeenCalledWith("originalDecoded", expect.anything());
  });

  it("draws a staged file that needs no decoding straight from the folder", async () => {
    rpc.mockResolvedValue(staged());

    const url = await store.fetchOriginal("uid-A", never);

    expect(url).toBe("asset://localhost/C:\Temp\pfp-view\a1.heic");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps the preview when the decode fails", async () => {
    rpc.mockResolvedValue(staged("dng"));
    invoke.mockRejectedValue("this file could not be decoded");

    const url = await store.fetchOriginal("uid-A", never);

    expect(url).toBeNull();
  });

  it("asks the same format again after an ordinary decode failure", async () => {
    rpc.mockResolvedValue(staged("dng"));
    invoke.mockRejectedValue("this file could not be decoded");

    await store.fetchOriginal("uid-A", never);
    await store.fetchOriginal("uid-B", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-B", noCodec: [] });
  });

  it("tells the sidecar to stop fetching a format the host has no codec for", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockRejectedValue("decode_preview/no-codec");

    const url = await store.fetchOriginal("uid-A", never);
    await store.fetchOriginal("uid-B", never);

    expect(url).toBeNull();
    expect(lastGetOriginal()).toEqual({ uid: "uid-B", noCodec: ["heif"] });
  });

  it("stops fetching a format after two decodes of it fail in a row", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockRejectedValue("decode_staged_original/failed");

    await store.fetchOriginal("uid-A", never);
    await store.fetchOriginal("uid-B", never);
    await store.fetchOriginal("uid-C", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-C", noCodec: ["heif"] });
  });

  it("starts the count again after a decode that works", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockRejectedValueOnce("decode_staged_original/failed");
    invoke.mockResolvedValueOnce(DECODED);
    invoke.mockRejectedValueOnce("decode_staged_original/failed");

    await store.fetchOriginal("uid-A", never);
    await store.fetchOriginal("uid-B", never);
    await store.fetchOriginal("uid-C", never);
    await store.fetchOriginal("uid-D", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-D", noCodec: [] });
  });

  it("does not count a decode that fails after the viewer left", async () => {
    rpc.mockResolvedValue(staged("heif"));
    let left = false;
    invoke.mockImplementation(async () => {
      left = true;
      throw "decode_staged_original/failed";
    });

    await store.fetchOriginal("uid-A", () => left);
    left = false;
    await store.fetchOriginal("uid-B", () => left);
    left = false;
    await store.fetchOriginal("uid-C", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-C", noCodec: [] });
  });

  it("does not take a missing codec reported after the viewer left as final", async () => {
    rpc.mockResolvedValue(staged("heif"));
    let left = false;
    invoke.mockImplementation(async () => {
      left = true;
      throw "decode_preview/no-codec";
    });

    await store.fetchOriginal("uid-A", () => left);
    left = false;
    await store.fetchOriginal("uid-B", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-B", noCodec: [] });
  });

  it("does not count a staged original that was already gone", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockRejectedValue("decode_staged_original/gone");

    await store.fetchOriginal("uid-A", never);
    await store.fetchOriginal("uid-B", never);
    await store.fetchOriginal("uid-C", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-C", noCodec: [] });
  });

  it("does not count a photo too large to decode", async () => {
    rpc.mockResolvedValue(staged("dng"));
    invoke.mockRejectedValue("decode_staged_original/too-large");

    await store.fetchOriginal("uid-A", never);
    await store.fetchOriginal("uid-B", never);
    await store.fetchOriginal("uid-C", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-C", noCodec: [] });
  });

  it("keeps a DNG failure from counting against HEIF", async () => {
    const families: Record<string, string> = { "uid-A": "heif", "uid-B": "dng", "uid-C": "heif" };
    rpc.mockImplementation(async (_method: string, params: { uid: string }) => staged(families[params.uid]));
    invoke.mockRejectedValue("decode_staged_original/failed");

    await store.fetchOriginal("uid-A", never);
    await store.fetchOriginal("uid-B", never);
    await store.fetchOriginal("uid-C", never);

    expect(lastGetOriginal()).toEqual({ uid: "uid-C", noCodec: [] });
  });

  it("releases the decoded picture with the original when the viewer steps away", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockResolvedValue(DECODED);
    await store.fetchOriginal("uid-A", never);
    rpc.mockResolvedValue({ released: true });
    invoke.mockResolvedValue(undefined);

    store.releaseOriginal("uid-A");

    expect(invoke).toHaveBeenLastCalledWith("release_decoded_original", { url: DECODED_URL });
    expect(rpc).toHaveBeenLastCalledWith("releaseOriginal", { uid: "uid-A" });
  });

  it("leaves the decoded picture alone on a release for another photo", async () => {
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockResolvedValue(DECODED);
    await store.fetchOriginal("uid-B", never);

    store.releaseOriginal("uid-A");

    expect(invoke).not.toHaveBeenCalledWith("release_decoded_original", expect.anything());
  });

  it("drops a decode that finishes after the viewer has moved on", async () => {
    let left = false;
    rpc.mockResolvedValue(staged("heif"));
    invoke.mockImplementationOnce(async () => {
      left = true;
      return DECODED;
    });
    invoke.mockResolvedValue(undefined);

    const url = await store.fetchOriginal("uid-A", () => left);

    expect(url).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("release_decoded_original", { url: DECODED_URL });
  });

  it("does not decode for a viewer that left while an earlier decode ran", async () => {
    rpc.mockResolvedValue(staged("heif"));
    let finishFirst: (decoded: typeof DECODED) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise<typeof DECODED>((resolve) => (finishFirst = resolve)));
    let secondLeft = false;

    const first = store.fetchOriginal("uid-A", never);
    const second = store.fetchOriginal("uid-B", () => secondLeft);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    secondLeft = true;
    finishFirst(DECODED);

    expect(await first).toBe(DECODED_URL);
    expect(await second).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("originalUnavailable", () => {
  it("is false while the original is still on its way", () => {
    expect(store.originalUnavailable("a1", null, null)).toBe(false);
  });

  it("is true when the original came back as nothing", () => {
    expect(store.originalUnavailable("a1", { uid: "a1", url: null }, null)).toBe(true);
  });

  it("is true when the original arrived but could not be drawn", () => {
    expect(store.originalUnavailable("a1", { uid: "a1", url: "view://localhost/t" }, "a1")).toBe(true);
  });

  it("is false when the original is drawn", () => {
    expect(store.originalUnavailable("a1", { uid: "a1", url: "view://localhost/t" }, null)).toBe(false);
  });

  it("ignores an answer left over from another photo", () => {
    expect(store.originalUnavailable("a2", { uid: "a1", url: null }, "a1")).toBe(false);
  });
});
