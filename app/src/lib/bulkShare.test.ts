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
import { bulkShareMayHaveChanged, runBulkShare, summarizeBulkShare, type BulkShareAnswer } from "./bulkShare";

const targets = [
  { uid: "a", name: "Alps" },
  { uid: "b", name: "Beach" },
  { uid: "c", name: "City" },
];

const answer = (uid: string, recipients: BulkShareAnswer["recipients"] = []): BulkShareAnswer => ({ uid, recipients });

describe("running a bulk album share", () => {
  it("runs the albums one at a time and reports progress", async () => {
    const seen: string[] = [];
    const progress: { done: number; failed: number; total: number }[] = [];
    const run = await runBulkShare(
      targets,
      async (uid) => {
        seen.push(uid);
        return answer(uid, [{ email: "a@example.com", role: "viewer", action: "invited" }]);
      },
      (p) => progress.push(p),
    );
    expect(seen).toEqual(["a", "b", "c"]);
    expect(run.ok).toHaveLength(3);
    expect(progress.map((p) => p.done)).toEqual([1, 2, 3]);
  });

  it("keeps going after an album fails for a reason other than being offline", async () => {
    const run = await runBulkShare(targets, async (uid) => {
      if (uid === "b") throw new Error("SHARE_FAILED");
      return answer(uid);
    });
    expect(run.ok.map((r) => r.uid)).toEqual(["a", "c"]);
    expect(run.failed.map((r) => r.uid)).toEqual(["b"]);
    expect(run.unattempted).toBeUndefined();
  });

  it("stops before another album after the connection drops and leaves the rest to retry", async () => {
    const run = await runBulkShare(targets, async (uid) => {
      if (uid === "b") throw new Error("SHARE_OFFLINE");
      return answer(uid);
    });
    expect(run.ok.map((r) => r.uid)).toEqual(["a"]);
    expect(run.failed.map((r) => r.uid)).toEqual(["b"]);
    expect(run.unattempted).toEqual(["c"]);
  });

  it("also stops when one recipient inside an answered album went offline", async () => {
    const run = await runBulkShare(targets, async (uid) =>
      answer(uid, [
        {
          email: "a@example.com",
          role: null,
          action: "failed",
          error: uid === "b" ? "SHARE_OFFLINE" : "SHARE_FAILED",
        },
      ]),
    );
    expect(run.ok.map((r) => r.uid)).toEqual(["a", "b"]);
    expect(run.unattempted).toEqual(["c"]);
  });

  it("does not start an album after the caller has stopped the run", async () => {
    const stop = new AbortController();
    stop.abort();
    let calls = 0;
    const run = await runBulkShare(
      targets,
      async (uid) => {
        calls++;
        return answer(uid);
      },
      undefined,
      stop.signal,
    );
    expect(calls).toBe(0);
    expect(run.unattempted).toEqual(["a", "b", "c"]);
  });

  it("stops before the next album when stopped during an answered album", async () => {
    const stop = new AbortController();
    const run = await runBulkShare(
      targets,
      async (uid) => {
        if (uid === "b") stop.abort();
        return answer(uid);
      },
      undefined,
      stop.signal,
    );
    expect(run.ok.map((result) => result.uid)).toEqual(["a", "b"]);
    expect(run.unattempted).toEqual(["c"]);
  });
});

describe("summarising the result", () => {
  it("totals per-recipient actions and names albums that failed or were skipped", () => {
    const run = {
      ok: [
        {
          uid: "a",
          value: answer("a", [
            { email: "new@example.com", role: "viewer", action: "invited" },
            { email: "up@example.com", role: "editor", action: "promoted" },
            { email: "same@example.com", role: "viewer", action: "unchanged" },
            { email: "high@example.com", role: "admin", action: "keptHigher" },
            { email: "locked@example.com", role: "viewer", action: "locked" },
            { email: "bad@example.com", role: null, action: "failed", error: "SHARE_FAILED" },
          ]),
        },
      ],
      failed: [{ uid: "b", error: new Error("refused") }],
      unattempted: ["c"],
    };
    const summary = summarizeBulkShare(targets, run);
    expect(summary).toMatchObject({
      invited: 1,
      promoted: 1,
      unchanged: 1,
      keptHigher: 1,
      locked: 1,
      failedRecipients: 1,
      failedAlbums: [{ uid: "b", name: "Beach" }],
      skippedAlbums: [{ uid: "c", name: "City" }],
      attentionAlbums: [
        { uid: "a", name: "Alps" },
        { uid: "b", name: "Beach" },
        { uid: "c", name: "City" },
      ],
    });
  });

  it("may have changed sharing after an album with only failed recipients", () => {
    const summary = summarizeBulkShare(targets, {
      ok: [
        {
          uid: "a",
          value: answer("a", [{ email: "a@example.com", role: null, action: "failed", error: "SHARE_FAILED" }]),
        },
      ],
      failed: [],
    });
    expect(summary.attentionAlbums).toEqual([{ uid: "a", name: "Alps" }]);
    expect(bulkShareMayHaveChanged(summary)).toBe(true);
  });

  it("does not refresh when every recipient was already satisfied or locked", () => {
    const summary = summarizeBulkShare(targets, {
      ok: [
        {
          uid: "a",
          value: answer("a", [
            { email: "same@example.com", role: "viewer", action: "unchanged" },
            { email: "higher@example.com", role: "admin", action: "keptHigher" },
            { email: "locked@example.com", role: "viewer", action: "locked" },
          ]),
        },
      ],
      failed: [],
    });
    expect(bulkShareMayHaveChanged(summary)).toBe(false);
  });
});
