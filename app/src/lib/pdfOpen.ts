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

import { PDFWorker, PasswordResponses, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

let worker: PDFWorker | null = null;
let port: Worker | null = null;

/** The most pages a PDF shows; a count past it is either forged or more than anyone scrolls through. */
export const PDF_PAGES_MAX = 2000;
/** The largest picture inside a PDF that is decoded, in pixels. */
export const PDF_IMAGE_PIXELS_MAX = 100_000_000;
/** How long opening a PDF or drawing one page may take before it is given up. */
export const PDF_STEP_MS = 30_000;

export const PDF_TIMED_OUT = "PDF_TIMED_OUT";

/** How many of a PDF's pages are shown, whatever page count it claims. */
export function shownPages(claimed: number): number {
  return Number.isFinite(claimed) ? Math.max(0, Math.min(PDF_PAGES_MAX, Math.floor(claimed))) : 0;
}

/** `promise`, or a rejection with `PDF_TIMED_OUT` once `ms` pass without it settling. */
export function withTimeout<T>(promise: Promise<T>, ms = PDF_STEP_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(PDF_TIMED_OUT)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Whether a PDF failed to open for its password: none given yet, or a wrong one. */
export function pdfLockOf(error: unknown): "needed" | "wrong" | null {
  const e = error as { name?: unknown; code?: unknown } | null;
  if (e?.name !== "PasswordException") return null;
  return e.code === PasswordResponses.INCORRECT_PASSWORD ? "wrong" : "needed";
}

/** Ends the shared worker, as one stuck on a file cannot be stopped any other way; the next PDF starts a new one. */
export function resetPdfWorker(): void {
  worker?.destroy();
  port?.terminate();
  worker = null;
  port = null;
}

/**
 * A PDF opened by pdf.js with nothing fetched from outside and no scripts run. Every task shares
 * one worker of the window's own: a task given a worker never ends it when it is destroyed, where
 * one made from a shared port would end it under every other PDF still open.
 */
export function openPdf(bytes: Uint8Array, password?: string) {
  if (!worker || worker.destroyed) {
    // Bundled beside the app and loaded from it: nothing comes from outside.
    port = new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
    worker = PDFWorker.create({ port });
  }
  return getDocument({
    // A copy: the worker takes the buffer it is given.
    data: bytes.slice(),
    password,
    worker,
    useWasm: false,
    useWorkerFetch: false,
    enableXfa: false,
    useSystemFonts: true,
    stopAtErrors: false,
    maxImageSize: PDF_IMAGE_PIXELS_MAX,
  });
}
