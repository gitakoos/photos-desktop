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

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { rpc } from "../lib/rpc";
import { sameStatus } from "../lib/sameStatus";
import { reviewShown } from "../lib/importProgress";

export type ItemStatus = "pending" | "uploading" | "done" | "skipped" | "failed";
export type UploadItem = {
  name: string;
  album: string | null;
  status: ItemStatus;
  error?: string;
  /** While it uploads: the file's size, and how much of it has gone up. */
  size?: number;
  sent?: number;
  /** While a lighter copy of it is being made: how far along, 0 to 1. */
  compressing?: number;
  /** Bytes the lighter copy that went up saved. */
  saved?: number;
  /** The file's own size, read when it was queued. */
  bytes?: number;
  /** How far the file is through every step it runs, 0 to 1. */
  share?: number;
};
/** An export being made ready before it is queued; see the sidecar's `ImportState`. */
export type ImportState = {
  phase: "downloading" | "unpacking" | "ready" | "planning" | "review";
  done: number;
  total: number;
  part: number;
  parts: number;
  roots?: string[];
  items?: number;
  checked?: number;
  already?: number;
  /** Whether the check reads the library's content hashes; false is Proton's name-and-bytes check only. */
  byContent?: boolean;
  /** While reviewing: photos and videos of the zips that could not be read and are left out. */
  unreadable?: number;
  /** While reviewing: a zip ends early (a download cut short), so the photos after that point are not in it. */
  cutShort?: boolean;
  /** Chosen before it started: it uploads once checked, and no review is shown. */
  direct?: true;
};

/** One item of an export under review; see the sidecar's `ReviewItem`. */
export type ReviewItem = {
  id: number;
  path: string;
  name: string;
  album: string | null;
  video: boolean;
  takenMs?: number;
  latitude?: number;
  longitude?: number;
  description?: string;
  live?: { path: string; name: string };
  favorite?: boolean;
  alsoIn?: string[];
};
export type ReviewCheck = "pending" | "new" | "already";
/** Why an item is already there: the library has its bytes, or the export holds them before it. */
export type ReviewReason = "same_file" | "same_in_export";
export type UploadStatus = {
  running: boolean;
  total: number;
  done: number;
  skipped: number;
  failed: number;
  items: UploadItem[];
  importing?: ImportState;
  importError?: string;
  /** How a move from My files ended: originals sent to the Drive trash, and those kept. */
  moveResult?: { moved: number; kept: number; failed: boolean };
  /** How many rows the whole record holds; `items` is a chosen part of it past 200. */
  itemsTotal?: number;
  /** Bytes the lighter copies saved, over the files in the record. */
  saved?: number;
  /** How many drops held nothing to upload. */
  emptyDrops?: number;
  /** How many files dropped or picked by name were not a photo or video, over every drop. */
  notMedia?: number;
  /** The album being filled after the files went up, which can take a while on a big import. */
  albumStep?: { album: string; added: number; total: number };
  /** Albums the server found full, whose rest went on in "Name (2)", or that missed photos. */
  albumNotes?: AlbumNote[];
  /** The record's weight (each file's bytes plus a fixed share) and how much of it is done. */
  weightTotal?: number;
  weightDone?: number;
};

/** The sidecar's `importError` for an export or chosen folders with no photo or video in them. */
export const IMPORT_NOTHING_FOUND = "nothingFound";
export const IMPORT_STORAGE_FULL = "storageFull";
export const IMPORT_ARCHIVE_DAMAGED = "archiveDamaged";
export const IMPORT_SOURCE_UNREADABLE = "sourceUnreadable";
export const IMPORT_FAILED = "failed";

export type AlbumNote =
  | { kind: "split"; album: string; part: string; moved: number }
  | { kind: "failed"; album: string; count: number };

/**
 * What the host prepared for one drop, keyed by the path each file was named by: a
 * staged picture of what the sidecar cannot open, and what the shell knew about the same
 * files. Both are best-effort, and a file either could not be answered for is absent.
 */
type FramePrep = {
  frames: Record<string, string>;
  media: Record<string, { width?: number; height?: number; durationSec?: number }>;
};

const EMPTY: UploadStatus = { running: false, total: 0, done: 0, skipped: 0, failed: 0, items: [] };

/** How much of a status has come to rest: uploaded, skipped as a duplicate, or failed. */
const settledIn = (s: UploadStatus): number => s.done + s.skipped + s.failed;

/**
 * Whether a finished drop changed what the library shows, so the views read it again. A photo
 * already in the library is skipped, but the folder's album is still made and the photo put in it,
 * so a drop of nothing but skipped photos counts too.
 */
export function libraryChanged(before: UploadStatus, after: UploadStatus): boolean {
  return after.done > before.done || after.skipped > before.skipped;
}

const POLL_MS = 400;

/**
 * How long an unchanged status is believed to mean "not yet" rather than "nothing".
 *
 * The sidecar walks the drop, folders and all, before the first item appears, so a
 * status that has not moved right after a start is only the plan being made. A drop
 * holding nothing it can upload reports exactly the same thing, and reports it forever:
 * the two cannot be told apart from here, so a standing status is given this long and
 * then taken at its word. Without it the poll ran for the rest of the session on the
 * one channel every thumbnail and preview also queues on.
 */
const IDLE_GIVE_UP_MS = 30_000;

/**
 * Owns uploading for the whole window: a drop anywhere is accepted, progress is
 * polled, and a second drop while one is running simply appends to the queue.
 */
export function useUploads(onFinished: () => void) {
  const [status, setStatus] = useState<UploadStatus>(EMPTY);
  const [dragging, setDragging] = useState(false);
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState("");
  // The last drop held no photo or video, so nothing was uploaded.
  const [nothingFound, setNothingFound] = useState(false);
  // How many files of the last drop, dropped or picked by name, were not a photo or video.
  const [notMedia, setNotMedia] = useState(0);
  /** The last reading, so a new drop can tell what was already in the record. */
  const latest = useRef<UploadStatus>(EMPTY);
  /** Where a drop goes instead of Photos while a page that takes files of its own is shown. */
  const dropTo = useRef<((paths: string[]) => void) | null>(null);
  const divertDrops = useCallback((to: ((paths: string[]) => void) | null) => {
    dropTo.current = to;
  }, []);

  /**
   * Starts an upload, into `album` when one is given. A refusal is reported here rather than thrown: a drop is
   * accepted anywhere in the window and has no caller waiting to catch anything, and
   * swallowing it is what made a failed drop look like nothing happening at all.
   */
  const start = useCallback(async (paths: string[], album?: { uid: string; name: string }) => {
    if (paths.length === 0) return;
    setError("");
    setNothingFound(false);
    setNotMedia(0);
    try {
      // The record as it stands before this drop is added to it. Read rather than
      // assumed: reloading the window throws away this side's copy of it and not the
      // sidecar's, and the poll below measures against this to know what is new.
      latest.current = await rpc<UploadStatus>("uploadStatus").catch(() => latest.current);
      // Windows is asked about every video in the drop before the upload starts, because
      // the sidecar thumbnails with a still-image library and a video defeats it, and a
      // length exists only once something has opened the container. Both come off one
      // shell item per file. Both ways in come through here, so a dropped folder and a
      // picked file get the same treatment. A refusal is swallowed rather than raised:
      // the upload is what was asked for, and a video with neither thumbnail nor length
      // still uploads.
      const prep = await invoke<FramePrep>("upload_frames", { paths }).catch(
        (): FramePrep => ({ frames: {}, media: {} }),
      );
      await rpc("startUpload", {
        paths,
        frames: prep.frames,
        media: prep.media,
        albumUid: album?.uid,
        albumName: album?.name,
      });
      setPolling(true);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  /**
   * Starts importing a Google Takeout or Ente export: zips, or folders. The sidecar
   * unpacks it and reports `ready`; the poll below then has the host make the video
   * frames and queues it.
   */
  const startImport = useCallback(async (paths: string[]) => {
    if (paths.length === 0) return;
    setError("");
    setNothingFound(false);
    setNotMedia(0);
    try {
      latest.current = await rpc<UploadStatus>("uploadStatus").catch(() => latest.current);
      await rpc("startImport", { paths });
      setPolling(true);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  /**
   * Starts bringing in the photos of folders in My files. They download first; then, like an
   * export, the host makes their video frames and they come up for review, or with `direct`
   * (the albums were chosen already) upload once checked against the library.
   */
  const startMyFilesImport = useCallback(
    async (
      folders: { uid: string; name: string }[],
      files: { uid: string; folder: string; album?: string | null; albumUid?: string }[],
      move: boolean,
      direct = false,
    ) => {
    if (folders.length === 0 && files.length === 0) return;
    setError("");
    setNothingFound(false);
    setNotMedia(0);
    try {
      latest.current = await rpc<UploadStatus>("uploadStatus").catch(() => latest.current);
      await rpc("startMyFilesImport", { folders, files, move, direct });
      setPolling(true);
    } catch (e) {
      setError(String(e));
    }
  },
    [],
  );

  /** An export the poll has already handed to the host for frames, so it is read once. */
  const queuingImport = useRef(false);
  /** The export under review, once read, and what the library check has found so far. */
  const [review, setReview] = useState<ReviewItem[] | null>(null);
  const [checks, setChecks] = useState<ReviewCheck[]>([]);
  const [reasons, setReasons] = useState<(ReviewReason | null)[]>([]);
  const loadingReview = useRef(false);
  /** Whether the items are in hand, and the check count the marks were last read at. */
  const reviewLoaded = useRef(false);
  const marksAt = useRef(-1);

  /** Uploads the reviewed export, less what was left out. */
  const confirmImport = useCallback(async (exclude: number[], albums: boolean, live: boolean) => {
    try {
      // The review stays until the sidecar takes it, so a refusal keeps what was chosen.
      await rpc("confirmImport", { exclude, albums, live });
      setReview(null);
      setChecks([]);
      setReasons([]);
      reviewLoaded.current = false;
      marksAt.current = -1;
      setPolling(true);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  /** Drops the export under review; what was unpacked for it is deleted. */
  const discardImport = useCallback(async () => {
    setReview(null);
    setChecks([]);
    reviewLoaded.current = false;
    marksAt.current = -1;
    await rpc("discardImport").catch(() => {});
  }, []);

  // Picks up where the sidecar is after the window reloads: an upload still running, or
  // an export waiting for its review, would otherwise be left with no one watching, and
  // a waiting export refuses the next import.
  useEffect(() => {
    void rpc<UploadStatus>("uploadStatus")
      .then((s) => {
        latest.current = s;
        setStatus(s);
        if (s.running || s.importing) setPolling(true);
      })
      .catch(() => {});
  }, []);

  // Native drag and drop, window-wide. Paths, never bytes, cross the boundary.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "over") setDragging(true);
        else if (p.type === "leave") setDragging(false);
        else if (p.type === "drop") {
          setDragging(false);
          const to = dropTo.current;
          if (to) to(p.paths);
          else void start(p.paths);
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [start]);

  // A drop onto the Linux file-manager drive uploads through the same queue, and the
  // host says so, so the panel follows it the way it follows a drop on the window.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen("drive-upload", () => setPolling(true))
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // RPC is request/response, so progress is polled rather than pushed.
  useEffect(() => {
    if (!polling) return;
    // What the record already held when this drop was accepted. The sidecar appends to
    // one running record rather than starting a fresh one, so a drop that finished
    // earlier is still sitting in it, and without this the first reading of the new
    // drop would read as a completed one and end the poll before anything had begun.
    const before = latest.current;
    let sawRunning = false;
    let idlePolls = 0;

    const id = setInterval(async () => {
      try {
        const next = await rpc<UploadStatus>("uploadStatus");
        latest.current = next;
        const leftOut = (next.notMedia ?? 0) - (before.notMedia ?? 0);
        if (leftOut > 0) setNotMedia(leftOut);
        // The same answer again keeps the old object, so the views reading it do not draw again.
        setStatus((before) => (sameStatus(before, next) ? before : next));
        // An export on disk: the host makes frames for its videos, then it is queued.
        // Its own frames call, because these are files the drop never named.
        if (next.importing?.phase === "ready" && next.importing.roots && !queuingImport.current) {
          queuingImport.current = true;
          const roots = next.importing.roots;
          void (async () => {
            try {
              const prep = await invoke<FramePrep>("upload_frames", { paths: roots }).catch(
                (): FramePrep => ({ frames: {}, media: {} }),
              );
              await rpc("prepareImport", { frames: prep.frames, media: prep.media });
            } catch (e) {
              setError(String(e));
            } finally {
              queuingImport.current = false;
            }
          })();
        }
        // Under review: the items once, then the library check's marks until it is done.
        if (reviewShown(next.importing)) {
          const checked = next.importing.checked ?? 0;
          if (!loadingReview.current && (!reviewLoaded.current || marksAt.current !== checked)) {
            loadingReview.current = true;
            void (async () => {
              try {
                if (!reviewLoaded.current) {
                  const got = await rpc<{ items: ReviewItem[] } | null>("getImportReview");
                  if (got) {
                    setReview(got.items);
                    reviewLoaded.current = true;
                  }
                }
                const marks = await rpc<{ checks: ReviewCheck[]; reasons?: (ReviewReason | null)[] } | null>("getImportChecks");
                if (marks) {
                  setChecks(marks.checks);
                  setReasons(marks.reasons ?? []);
                  marksAt.current = checked;
                }
              } catch {
                /* the next poll asks again */
              } finally {
                loadingReview.current = false;
              }
            })();
          }
        }
        if (next.running || next.importing) {
          sawRunning = true;
          return;
        }
        if ((next.emptyDrops ?? 0) > (before.emptyDrops ?? 0) && next.total === before.total) {
          setPolling(false);
          // A drop of files that are none of them photos says that instead.
          if (leftOut <= 0) setNothingFound(true);
          return;
        }

        // Three ways a drop is over, and it takes all three. The stopped edge is the
        // ordinary one, and the only one that can end a cancel, which strands the items
        // that never ran. A single small file, or a selection that turns out to be all
        // duplicates, is finished before the first reading and is never once seen
        // running, so it is the record having moved that says so. And a drop holding
        // nothing uploadable is never acknowledged at all, so a record that never moves
        // is eventually taken to mean exactly that.
        const stopped = sawRunning;
        const moved = settledIn(next) !== settledIn(before) || next.total !== before.total;
        const nothingCame = ++idlePolls >= IDLE_GIVE_UP_MS / POLL_MS;

        if (stopped || moved || nothingCame) {
          setPolling(false);
          if (libraryChanged(before, next)) onFinished(); // refresh the views once, at the end
        }
      } catch {
        /* a single failed poll is not fatal */
      }
    }, POLL_MS);
    return () => clearInterval(id);
  }, [polling, onFinished]);

  const cancel = useCallback(() => {
    void rpc("cancelUpload").catch(() => {});
  }, []);

  const clear = useCallback(async () => {
    await rpc("clearUploads").catch(() => {});
    setStatus(EMPTY);
    latest.current = EMPTY;
    setError("");
    setNothingFound(false);
    setNotMedia(0);
    // Clearing the queue leaves nothing to report, so the poll goes with it. Resetting
    // the status alone left it running against a record that would never move again.
    setPolling(false);
  }, []);

  const settled = settledIn(status);

  return {
    status,
    dragging,
    error,
    nothingFound,
    notMedia,
    start,
    startImport,
    startMyFilesImport,
    divertDrops,
    review,
    checks,
    confirmImport,
    reasons,
    discardImport,
    cancel,
    clear,
    running: status.running,
    progressLabel: status.albumStep
      ? `${status.albumStep.added}/${status.albumStep.total}`
      : status.total > 0
        ? `${settled}/${status.total}`
        : "",
    albumStep: status.albumStep,
  };
}
