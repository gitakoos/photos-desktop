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
import {
  facesStatus,
  inTimelineOrder,
  isScanSpeed,
  MIN_PHOTOS_TO_NAME_GROUP,
  missReason,
  nameableInTimeline,
  scanBusy,
  searchIndexing,
  shownSpeed,
  speedHeld,
  statusLine,
  type FaceScanStatus,
} from "./localFaces";
import { PeopleFeed, applyPeopleAnswer, tokenOf } from "../../../sidecar/proton/peopleFeed.ts";
import faceClusterSource from "../../../sidecar/proton/faceCluster.ts?raw";

const status = (over: Partial<FaceScanStatus>): FaceScanStatus => ({
  state: "scanning",
  done: 10,
  total: 100,
  faces: 7,
  accel: "gpu",
  download: null,
  error: null,
  version: 1,
  drive: { savedAt: null, failed: false },
  search: null,
  ...over,
});

describe("face recognition status", () => {
  it("says how far the scan is", () => {
    expect(statusLine(status({}))).toEqual({ key: "faces.state.scanning", values: { done: 10, total: 100, faces: 7 } });
    expect(statusLine(status({ state: "off" }))).toBeNull();
    expect(statusLine(null)).toBeNull();
  });

  it("says all photos were looked at when none waits for another try", () => {
    const done = status({ state: "done", done: 95, total: 100, misses: { waiting: 0, skipped: 5 } });
    expect(statusLine(done)).toEqual({ key: "faces.state.done", values: { total: 100, faces: 7 } });
  });

  it("says how many photos were looked at and how many wait when some wait for another try", () => {
    const done = status({ state: "done", done: 97, total: 100, misses: { waiting: 3, skipped: 1 } });
    expect(statusLine(done)).toEqual({
      key: "faces.state.doneWaiting",
      count: 3,
      values: { done: 97, total: 100, waiting: 3 },
      more: { key: "faces.state.facesFound", values: { faces: 7 } },
    });
  });

  it("says all photos were looked at when the scan reports no record of the misses", () => {
    expect(statusLine(status({ state: "done", done: 100, total: 100 }))?.key).toBe("faces.state.done");
  });

  it("gives the download in megabytes", () => {
    const line = statusLine(status({ state: "models", download: { done: 12_400_000, total: 48_560_647 } }));
    expect(line).toEqual({ key: "faces.state.models", values: { done: 12, total: 49 } });
  });

  it("counts only the working states as busy", () => {
    expect(scanBusy(status({ state: "scanning" }))).toBe(true);
    expect(scanBusy(status({ state: "done" }))).toBe(false);
    expect(scanBusy(status({ state: "paused" }))).toBe(false);
  });

  it("reads a pass that only builds the search index as faces finished", () => {
    const searchOnly = status({ done: 100, total: 100, search: { indexed: 40, unreadable: 2, total: 100 } });
    expect(facesStatus(searchOnly)?.state).toBe("done");
    expect(scanBusy(facesStatus(searchOnly))).toBe(false);
    expect(searchIndexing(searchOnly)).toBe(true);
    expect(facesStatus(status({}))?.state).toBe("scanning");
  });

  it("reads the search index as indexing only while photos are left and the scan works", () => {
    const full = { indexed: 98, unreadable: 2, total: 100 };
    expect(searchIndexing(status({ search: full }))).toBe(false);
    expect(searchIndexing(status({ state: "paused", search: { ...full, indexed: 10 } }))).toBe(false);
    expect(searchIndexing(status({ search: null }))).toBe(false);
  });
});

describe("a person's photos", () => {
  it("follow the timeline's order and leave out what is gone", () => {
    const order = new Map([
      ["c", 0],
      ["a", 1],
      ["b", 2],
    ]);
    expect(inTimelineOrder(["a", "x", "b", "c"], order)).toEqual(["c", "a", "b"]);
  });

  it("count a group with four faces on one photo as one photo", () => {
    const order = new Map([["collage", 0]]);
    expect(inTimelineOrder(["collage"], order)).toHaveLength(1);
  });
});

describe("the unnamed groups to name", () => {
  it("use the sidecar's floor", () => {
    const floor = faceClusterSource.match(/export const MIN_FACES_TO_SHOW_PERSON = (\d+);/)?.[1];
    expect(Number(floor)).toBe(MIN_PHOTOS_TO_NAME_GROUP);
  });

  it("keep a group in two photos of the timeline", () => {
    const group = { uids: ["a", "b"] };
    expect(nameableInTimeline([group])).toEqual([group]);
  });

  it("leave out a group in one photo of the timeline", () => {
    expect(nameableInTimeline([{ uids: ["collage"] }])).toEqual([]);
  });

  it("leave out a group with no photo left", () => {
    expect(nameableInTimeline([{ uids: [] }])).toEqual([]);
  });
});

describe("the scan speed in Settings", () => {
  it("shows the one picked, else the one this PC starts at, else Balanced", () => {
    const fastPc = status({ speed: { chosen: null, machine: "fast", running: "fast" } });
    expect(shownSpeed("gentle", fastPc)).toBe("gentle");
    expect(shownSpeed(null, fastPc)).toBe("fast");
    expect(shownSpeed(null, status({}))).toBe("balanced");
    expect(shownSpeed(null, null)).toBe("balanced");
  });

  it("says when the battery or a metered connection holds it to Gentle", () => {
    const held = status({ speed: { chosen: "fast", machine: "fast", running: "gentle" } });
    expect(speedHeld("fast", held)).toBe(true);
    expect(speedHeld("gentle", held)).toBe(false);
    expect(speedHeld("fast", status({ speed: { chosen: "fast", machine: "fast", running: "fast" } }))).toBe(false);
    expect(speedHeld("fast", null)).toBe(false);
  });

  it("takes only the three speeds from saved settings", () => {
    expect(isScanSpeed("balanced")).toBe(true);
    expect(isScanSpeed("turbo")).toBe(false);
    expect(isScanSpeed(undefined)).toBe(false);
  });
});

describe("reading the people as changes", () => {
  it("applies what changed on top of the list held, and asks for the whole list when it does not follow on", () => {
    const feed = new PeopleFeed("run");
    const person = (id: string, uids: string[]) => ({ id, name: null, isOther: false, uids, cover: null });
    const list = (unnamed: ReturnType<typeof person>[]) => ({
      named: [],
      unnamed,
      hidden: [],
      leftover: 0,
      suggestions: [],
      loose: { faces: [], total: 0 },
    });
    feed.update(list([person("a", ["1", "2"]), person("b", ["3", "4"])]));
    const held = applyPeopleAnswer(null, feed.answer(tokenOf(null)))!;
    feed.update(list([person("b", ["3", "4", "5"])]));
    const answer = feed.answer(tokenOf(held));
    expect(answer.full).toBe(false);
    const next = applyPeopleAnswer(held, answer)!;
    expect(next.list.unnamed).toEqual([person("b", ["3", "4", "5"])]);
    expect(applyPeopleAnswer({ ...held, epoch: "other" }, answer)).toBeNull();
  });
});

describe("the reason a file could not be read", () => {
  it("is the connection for a waiting file that failed on the way to it", () => {
    for (const cause of ["network", "server", "timeout", "offline", "auth", "gaveUp:timeout"]) {
      expect(missReason(cause, false, "waiting")).toBe("scanMisses.reason.connection");
    }
  });

  it("is a plain failed read for a skipped file that failed on the way to it", () => {
    for (const cause of ["network", "server", "timeout", "offline", "auth", "gaveUp:network"]) {
      expect(missReason(cause, false, "skipped")).toBe("scanMisses.reason.unreadable");
    }
  });

  it("is the same for a skipped file as for a waiting one when the cause is in the file", () => {
    expect(missReason("noPreview:tooLarge", true, "skipped")).toBe("scanMisses.reason.tooLarge");
    expect(missReason("gaveUp:crypto", false, "skipped")).toBe("scanMisses.reason.undecodable");
    expect(missReason("noPreview:noFrame", true, "skipped")).toBe("scanMisses.reason.noPicture");
  });

  it("is the size for a file too large to read here", () => {
    expect(missReason("noPreview:tooLarge", true, "waiting")).toBe("scanMisses.reason.tooLarge");
    expect(missReason("unreadable:tooLarge", false, "waiting")).toBe("scanMisses.reason.tooLarge");
  });

  it("is a failed decode for a file the decoder or the decrypt could not read", () => {
    for (const cause of ["undecodable", "crypto", "noPreview:undecodable", "gaveUp:crypto"]) {
      expect(missReason(cause, false, "waiting")).toBe("scanMisses.reason.undecodable");
    }
  });

  it("is no picture for a video with nothing to draw from", () => {
    for (const cause of ["noPreview:noFrame", "noPreview:noTool", "metadata", "gaveUp:metadata", "unavailable", "empty"]) {
      expect(missReason(cause, true, "waiting")).toBe("scanMisses.reason.noPicture");
    }
  });

  it("is a failed decode for a still ffmpeg could not draw either", () => {
    expect(missReason("noPreview:noFrame", false, "waiting")).toBe("scanMisses.reason.undecodable");
  });

  it("is a plain failed read for anything else", () => {
    for (const cause of ["notFound", "other:sdk", "model", "metadata", "noPreview:noTool"]) {
      expect(missReason(cause, false, "waiting")).toBe("scanMisses.reason.unreadable");
    }
  });
});
