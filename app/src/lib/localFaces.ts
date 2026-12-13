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

// Face recognition on this computer, as the window sees it: what the scan is doing, and the
// people it made, turned into the cards and lists the library pages draw.

/** What `faceScanStatus` answers. */
export type FaceScanStatus = {
  state: "off" | "models" | "waiting" | "scanning" | "grouping" | "finding" | "paused" | "done" | "failed";
  done: number;
  total: number;
  faces: number;
  accel: "gpu" | "cpu" | null;
  download: { done: number; total: number } | null;
  error: string | null;
  /** Goes up whenever the people change. */
  version: number;
  /** This computer's copy on Drive: when it was last saved, and whether the last try failed. */
  drive: { savedAt: number | null; failed: boolean };
  /** The search index made here: photos with a vector, those that could not be read, and the library. */
  search: { indexed: number; unreadable: number; total: number } | null;
  /** The photos the scan could not read: waiting for another try, and skipped. */
  misses?: { waiting: number; skipped: number } | null;
  /** Set when another device deleted the face data everywhere and face recognition went off here. */
  offByWipe?: number | null;
  /** The speed picked (null for this PC's own), this PC's own, and the one the scan runs at now. */
  speed?: { chosen: ScanSpeed | null; machine: ScanSpeed; running: ScanSpeed };
};

/** How fast the scan on this computer reads the library. */
export type ScanSpeed = "gentle" | "balanced" | "fast";

export const SCAN_SPEEDS: readonly ScanSpeed[] = ["gentle", "balanced", "fast"];

export function isScanSpeed(value: unknown): value is ScanSpeed {
  return typeof value === "string" && (SCAN_SPEEDS as readonly string[]).includes(value);
}

/** The speed Settings shows as picked: the one chosen, else the one this PC starts at, else Balanced. */
export function shownSpeed(chosen: ScanSpeed | null, status: FaceScanStatus | null): ScanSpeed {
  return chosen ?? status?.speed?.machine ?? "balanced";
}

/** Whether the scan runs Gentle for now, for the battery or a metered connection, instead of the speed shown. */
export function speedHeld(shown: ScanSpeed, status: FaceScanStatus | null): boolean {
  return shown !== "gentle" && status?.speed?.running === "gentle";
}

export type PersonView = {
  id: string;
  name: string | null;
  isOther: boolean;
  uids: string[];
  cover: { uid: string; box: [number, number, number, number] } | null;
};

/** "Might be the same person": an unnamed group and the named person it is close to. */
export type FaceSuggestion = { unnamed: string; named: string; similarity: number };

/** A face in no group worth naming. */
export type LooseFace = { faceId: string; uid: string; box: [number, number, number, number] };

/** A face on one photo, with who it is; `name` is null for an unnamed group or none. */
export type PhotoFace = {
  faceId: string;
  box: [number, number, number, number];
  personId: string | null;
  name: string | null;
};

/** What `facePeople` answers. */
export type LocalPeople = {
  named: PersonView[];
  unnamed: PersonView[];
  /** People hidden from the lists above, kept for the Hidden section. */
  hidden?: PersonView[];
  leftover: number;
  suggestions: FaceSuggestion[];
  loose: { faces: LooseFace[]; total: number };
};

/** Whether the scan is still working through the library, as against finished or waiting. */
export function scanBusy(status: FaceScanStatus | null): boolean {
  return !!status && ["models", "waiting", "scanning", "grouping", "finding"].includes(status.state);
}

/**
 * The scan as face recognition sees it. A pass that only builds the search index leaves the
 * faces' count full, so here it reads as finished.
 */
export function facesStatus(status: FaceScanStatus | null): FaceScanStatus | null {
  if (status?.state === "scanning" && status.total > 0 && status.done >= status.total) return { ...status, state: "done" };
  return status;
}

/** Whether the search index made here still has photos to read. */
export function searchIndexing(status: FaceScanStatus | null): boolean {
  const search = status?.search;
  return !!search && search.indexed + search.unreadable < search.total && scanBusy(status);
}

/**
 * A person's photos in the timeline's order, newest first, keeping only those still in it;
 * `order` maps a uid to its place.
 */
export function inTimelineOrder(uids: string[], order: Map<string, number>): string[] {
  return uids.filter((u) => order.has(u)).sort((a, b) => order.get(a)! - order.get(b)!);
}

/** The unnamed groups still in enough timeline photos to be offered for naming; the phone gates on the same count. */
export function nameableInTimeline<T extends { uids: string[] }>(groups: T[]): T[] {
  return groups.filter((g) => g.uids.length >= MIN_PHOTOS_TO_NAME_GROUP);
}

/** The sidecar's MIN_FACES_TO_SHOW_PERSON, held to it by a test: the sidecar's module does not load here. */
export const MIN_PHOTOS_TO_NAME_GROUP = 2;

/**
 * The status line under the switch, as a key and its values; null when there is nothing to say. A
 * line with `count` takes the plural form for it, and `more` is said after it.
 */
export type StatusLine = {
  key: string;
  values?: Record<string, string | number>;
  count?: number;
  more?: { key: string; values: Record<string, string | number> };
};

export function statusLine(status: FaceScanStatus | null): StatusLine | null {
  if (!status) return null;
  switch (status.state) {
    case "off":
      return null;
    case "models":
      return status.download
        ? {
            key: "faces.state.models",
            values: {
              done: Math.round(status.download.done / 1_000_000),
              total: Math.round(status.download.total / 1_000_000),
            },
          }
        : { key: "faces.state.preparing" };
    case "waiting":
      return { key: "faces.state.waiting" };
    case "scanning":
      return { key: "faces.state.scanning", values: { done: status.done, total: status.total, faces: status.faces } };
    case "grouping":
      return { key: "faces.state.grouping" };
    case "finding":
      return { key: "faces.state.finding", values: { done: status.done, total: status.total } };
    case "paused":
      return { key: "faces.state.paused", values: { done: status.done, total: status.total } };
    case "done": {
      // Photos still waiting for another try were not all looked at.
      const waiting = status.misses?.waiting ?? 0;
      if (waiting > 0) {
        return {
          key: "faces.state.doneWaiting",
          count: waiting,
          values: { done: status.done, total: status.total, waiting },
          more: { key: "faces.state.facesFound", values: { faces: status.faces } },
        };
      }
      return { key: "faces.state.done", values: { total: status.total, faces: status.faces } };
    }
    case "failed":
      return { key: "faces.state.failed" };
  }
}

/** The scan's causes that are about the connection rather than the file. */
const CONNECTION_CAUSES = new Set(["network", "server", "timeout", "offline", "auth"]);
/** The causes that say a video has no picture in it to read. */
const NO_PICTURE_CAUSES = new Set(["metadata", "noPreview", "unavailable", "empty"]);

/** The reason shown for a file the scan could not read, as a text key; a skipped one waits for no connection. */
export function missReason(cause: string, video: boolean, state: "waiting" | "skipped"): string {
  if (cause.startsWith("gaveUp:")) return missReason(cause.slice("gaveUp:".length), video, state);
  const [tag, detail] = cause.split(":", 2);
  if (CONNECTION_CAUSES.has(tag)) return state === "waiting" ? "scanMisses.reason.connection" : "scanMisses.reason.unreadable";
  if (detail === "tooLarge") return "scanMisses.reason.tooLarge";
  if (tag === "undecodable" || tag === "crypto" || cause === "noPreview:undecodable") return "scanMisses.reason.undecodable";
  if (video && NO_PICTURE_CAUSES.has(tag)) return "scanMisses.reason.noPicture";
  if (cause === "noPreview:noFrame") return "scanMisses.reason.undecodable";
  return "scanMisses.reason.unreadable";
}
