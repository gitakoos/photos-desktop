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

// The heavy reading of a file the viewer shows, as one job a worker runs away from the window.

import { highlight, type HighlightToken } from "../highlight";
import { markdownHtml } from "../markdown";
import { iworkPreview } from "./iwork";
import { readOdt, type Block } from "./odt";
import { parseRtf, type RtfDocument } from "./rtf";
import { readWorkbook, type SheetFormat, type Workbook } from "./sheet";
import { readSlides, type Deck } from "./slides";

export type ParseJob =
  | { kind: "markdown"; source: string }
  | { kind: "sheet"; format: SheetFormat; bytes: Uint8Array; text?: string }
  | { kind: "odt"; bytes: Uint8Array }
  | { kind: "slides"; format: "pptx" | "odp"; bytes: Uint8Array }
  | { kind: "rtf"; bytes: Uint8Array }
  | { kind: "highlight"; text: string; lang: string }
  | { kind: "iwork"; bytes: Uint8Array };

export type ParseResults = { markdown: string; sheet: Workbook; odt: Block[]; slides: Deck; rtf: RtfDocument; highlight: HighlightToken[][]; iwork: Blob | null };
export type ParseKind = ParseJob["kind"];

/** What a worker answers: the result, or the message of the error the reading ended with. */
export type ParseReply = { ok: true; result: ParseResults[ParseKind] } | { ok: false; error: string };

export async function runJob(job: ParseJob): Promise<ParseResults[ParseKind]> {
  switch (job.kind) {
    case "markdown":
      return markdownHtml(job.source);
    case "sheet":
      return readWorkbook(job.format, job.bytes, job.text);
    case "odt":
      return readOdt(job.bytes);
    case "slides":
      return readSlides(job.bytes, job.format);
    case "rtf":
      return parseRtf(job.bytes);
    case "highlight":
      return highlight(job.text, job.lang);
    case "iwork":
      return iworkPreview(job.bytes);
  }
}

/** The reply to one job, never a thrown error. */
export async function replyTo(job: ParseJob): Promise<ParseReply> {
  try {
    return { ok: true, result: await runJob(job) };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.message ? e.message : "PARSE_FAILED" };
  }
}
