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

// Reading a file in a worker of its own: the window never waits on it, a reading that runs too
// long is stopped by ending its worker, and so is one the view no longer needs.

import type { ParseJob, ParseKind, ParseReply, ParseResults } from "./parseJobs";

export const PARSE_TIMED_OUT = "PARSE_TIMED_OUT";
export const PARSE_ABORTED = "PARSE_ABORTED";
export const PARSE_FAILED = "PARSE_FAILED";
/** How long one reading may take before its worker is ended. */
export const PARSE_TIMEOUT_MS = 30_000;

/** The part of a worker the client uses. */
export type WorkerLike = {
  postMessage: (message: unknown) => void;
  terminate: () => void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  onmessageerror: ((e: MessageEvent) => void) | null;
};

export type Parse = <K extends ParseKind>(job: Extract<ParseJob, { kind: K }>, signal?: AbortSignal) => Promise<ParseResults[K]>;

/** A reader that runs each job in a new worker from `spawn` and ends that worker once the job settles. */
export function makeParse(spawn: () => WorkerLike, timeoutMs = PARSE_TIMEOUT_MS): Parse {
  return <K extends ParseKind>(job: Extract<ParseJob, { kind: K }>, signal?: AbortSignal) =>
    new Promise<ParseResults[K]>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error(PARSE_ABORTED));
        return;
      }
      let worker: WorkerLike;
      try {
        worker = spawn();
      } catch {
        reject(new Error(PARSE_FAILED));
        return;
      }
      let settled = false;
      const finish = (settle: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
        settle();
      };
      const fail = (reason: string) => finish(() => reject(new Error(reason)));
      const aborted = () => fail(PARSE_ABORTED);
      const timer = setTimeout(() => fail(PARSE_TIMED_OUT), timeoutMs);
      signal?.addEventListener("abort", aborted);
      worker.onmessage = (e) => {
        const reply = e.data as ParseReply;
        if (reply?.ok) finish(() => resolve(reply.result as ParseResults[K]));
        else fail(reply?.error || PARSE_FAILED);
      };
      worker.onerror = () => fail(PARSE_FAILED);
      worker.onmessageerror = () => fail(PARSE_FAILED);
      worker.postMessage(job);
    });
}

/** Reads a file in a worker bundled beside the app. */
export const parseOffThread: Parse = makeParse(
  () => new Worker(new URL("./parseWorker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike,
);
