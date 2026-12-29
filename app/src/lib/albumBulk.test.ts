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
import { albumBulkOffer, keepShown, photosToDownload, runInTurn, sortDeletes } from "./albumBulk";

const own = (uid: string, photoCount = 3, offline = false) => ({ uid, photoCount, offline });
const guest = (uid: string, photoCount = 3) => ({ uid, photoCount, offline: false, sharedWithMe: true });

describe("albumBulkOffer", () => {
  it("offers nothing for an empty selection", () => {
    expect(albumBulkOffer([])).toEqual({
      share: false,
      delete: false,
      leave: false,
      hide: false,
      download: false,
      offlineAdd: false,
      offlineRemove: false,
    });
  });

  it("offers delete, hide, download and keeping offline for own albums", () => {
    expect(albumBulkOffer([own("a"), own("b")])).toEqual({
      share: true,
      delete: true,
      leave: false,
      hide: true,
      download: true,
      offlineAdd: true,
      offlineRemove: false,
    });
  });

  it("offers leave and not delete when every album was shared with the user", () => {
    const offer = albumBulkOffer([guest("a"), guest("b")]);
    expect(offer.share).toBe(false);
    expect(offer.leave).toBe(true);
    expect(offer.delete).toBe(false);
  });

  it("offers neither delete nor leave for a mix of own and shared albums", () => {
    const offer = albumBulkOffer([own("a"), guest("b")]);
    expect(offer.share).toBe(false);
    expect(offer.delete).toBe(false);
    expect(offer.leave).toBe(false);
    expect(offer.hide).toBe(true);
  });

  it("offers no offline action on a mix of own and shared albums", () => {
    const offer = albumBulkOffer([own("a"), guest("b")]);
    expect(offer.offlineAdd).toBe(false);
    expect(offer.offlineRemove).toBe(false);
  });

  it("leaves download out when every selected album is empty", () => {
    expect(albumBulkOffer([own("a", 0), own("b", 0)]).download).toBe(false);
  });

  it("offers download when one album of the selection holds a photo", () => {
    expect(albumBulkOffer([own("a", 0), own("b", 1)]).download).toBe(true);
  });

  it("offers taking the offline copies back only once every album is kept", () => {
    const offer = albumBulkOffer([own("a", 3, true), own("b", 3, true)]);
    expect(offer.offlineRemove).toBe(true);
    expect(offer.offlineAdd).toBe(false);
  });

  it("offers keeping offline while one album of the selection is not kept yet", () => {
    const offer = albumBulkOffer([own("a", 3, true), own("b", 3, false)]);
    expect(offer.offlineAdd).toBe(true);
    expect(offer.offlineRemove).toBe(false);
  });
});

describe("keepShown", () => {
  it("answers null when every selected album is still on screen", () => {
    expect(keepShown(new Set(["a", "b"]), ["a", "b", "c"])).toBeNull();
  });

  it("drops the albums a search took off the screen", () => {
    expect(keepShown(new Set(["a", "b"]), ["b", "c"])).toEqual(new Set(["b"]));
  });

  it("empties the selection when no selected album is shown", () => {
    expect(keepShown(new Set(["a"]), [])).toEqual(new Set());
  });
});

describe("runInTurn", () => {
  it("runs the albums one after another in the order given", async () => {
    const seen: string[] = [];
    await runInTurn(["a", "b", "c"], async (uid) => {
      seen.push(uid);
    });
    expect(seen).toEqual(["a", "b", "c"]);
  });

  it("keeps going past an album that fails", async () => {
    const run = await runInTurn(["a", "b", "c"], async (uid) => {
      if (uid === "b") throw new Error("refused");
      return uid;
    });
    expect(run.ok.map((r) => r.uid)).toEqual(["a", "c"]);
    expect(run.failed.map((r) => r.uid)).toEqual(["b"]);
  });

  it("reports progress after every album", async () => {
    const progress: { done: number; failed: number; total: number }[] = [];
    await runInTurn(
      ["a", "b"],
      async (uid) => {
        if (uid === "a") throw new Error("refused");
      },
      (p) => progress.push(p),
    );
    expect(progress).toEqual([
      { done: 1, failed: 1, total: 2 },
      { done: 2, failed: 1, total: 2 },
    ]);
  });

  it("stops when told and hands back the albums not attempted", async () => {
    const seen: string[] = [];
    const run = await runInTurn(
      ["a", "b", "c", "d"],
      async (uid) => {
        seen.push(uid);
        return uid;
      },
      undefined,
      (outcome) => outcome.ok && outcome.value === "b",
    );
    expect(seen).toEqual(["a", "b"]);
    expect(run.unattempted).toEqual(["c", "d"]);
  });

  it("does nothing for no albums", async () => {
    const run = await runInTurn([], async () => 1);
    expect(run).toEqual({ ok: [], failed: [] });
  });
});

describe("sortDeletes", () => {
  it("splits deleted, held back and failed albums", () => {
    const sorted = sortDeletes({
      ok: [
        { uid: "a", value: { status: "deleted" } },
        { uid: "b", value: { status: "photosNotInTimeline", count: 4 } },
      ],
      failed: [{ uid: "c", error: new Error("x") }],
    });
    expect(sorted).toEqual({ deleted: ["a"], stranded: [{ uid: "b", count: 4 }], failed: ["c"] });
  });

  it("counts a held-back album with no number as zero photos", () => {
    const sorted = sortDeletes({ ok: [{ uid: "a", value: { status: "photosNotInTimeline" } }], failed: [] });
    expect(sorted.stranded).toEqual([{ uid: "a", count: 0 }]);
  });
});

describe("photosToDownload", () => {
  it("lists a photo in two albums once", () => {
    expect(photosToDownload([["p1", "p2"], ["p2", "p3"]], new Set())).toEqual(["p1", "p2", "p3"]);
  });

  it("leaves out the photos already on this computer", () => {
    expect(photosToDownload([["p1", "p2"]], new Set(["p1"]))).toEqual(["p2"]);
  });

  it("is empty for empty albums", () => {
    expect(photosToDownload([[], []], new Set())).toEqual([]);
  });
});
