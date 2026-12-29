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

import { shareErrorKey } from "./share";
import { runInTurn, type InTurnResult } from "./albumBulk";

export type BulkShareTarget = { uid: string; name: string };
export type BulkShareRecipientAction = "invited" | "promoted" | "unchanged" | "keptHigher" | "locked" | "failed";

export type BulkShareRecipient = {
  email: string;
  role: string | null;
  action: BulkShareRecipientAction;
  error?: string;
};

export type BulkShareAnswer = {
  uid: string;
  recipients: BulkShareRecipient[];
};

export type BulkShareRun = InTurnResult<BulkShareAnswer>;

export type BulkShareProgress = { done: number; failed: number; total: number };

export type BulkShareSummary = {
  invited: number;
  promoted: number;
  unchanged: number;
  keptHigher: number;
  locked: number;
  failedRecipients: number;
  failedAlbums: { uid: string; name: string; error: unknown }[];
  skippedAlbums: { uid: string; name: string }[];
  attentionAlbums: { uid: string; name: string }[];
};

/**
 * Calls the sidecar one album at a time. A connection drop stops before starting another album,
 * leaving the rest for a retry; anything already applied stays applied and a retry is a no-op for it.
 */
export async function runBulkShare(
  targets: readonly BulkShareTarget[],
  step: (uid: string) => Promise<BulkShareAnswer>,
  onProgress?: (progress: BulkShareProgress) => void,
  signal?: AbortSignal,
): Promise<BulkShareRun> {
  if (signal?.aborted) return { ok: [], failed: [], unattempted: targets.map((target) => target.uid) };
  return runInTurn(
    targets.map((target) => target.uid),
    step,
    onProgress,
    (outcome) =>
      !!signal?.aborted ||
      (outcome.ok
        ? outcome.value.recipients.some((recipient) => recipient.action === "failed" && recipient.error === "SHARE_OFFLINE")
        : shareErrorKey(outcome.error) === "share.offline"),
  );
}

/** Totals the album/recipient answers for the dialog's result view. */
export function summarizeBulkShare(
  targets: readonly BulkShareTarget[],
  run: BulkShareRun,
): BulkShareSummary {
  const names = new Map(targets.map((target) => [target.uid, target.name]));
  const summary: BulkShareSummary = {
    invited: 0,
    promoted: 0,
    unchanged: 0,
    keptHigher: 0,
    locked: 0,
    failedRecipients: 0,
    failedAlbums: run.failed.map(({ uid, error }) => ({ uid, name: names.get(uid) ?? "", error })),
    skippedAlbums: (run.unattempted ?? []).map((uid) => ({ uid, name: names.get(uid) ?? "" })),
    attentionAlbums: [],
  };
  for (const { value } of run.ok) {
    for (const recipient of value.recipients) {
      if (recipient.action === "failed") summary.failedRecipients++;
      else summary[recipient.action]++;
    }
  }
  const attention = new Set<string>([
    ...summary.failedAlbums.map((album) => album.uid),
    ...summary.skippedAlbums.map((album) => album.uid),
    ...run.ok
      .filter(({ value }) => value.recipients.some((recipient) => recipient.action === "failed" || recipient.action === "locked"))
      .map(({ uid }) => uid),
  ]);
  summary.attentionAlbums = targets
    .filter((target) => attention.has(target.uid))
    .map(({ uid, name }) => ({ uid, name }));
  return summary;
}

/** A failed or partly failed album may have created a bare share, so it still needs a refresh. */
export function bulkShareMayHaveChanged(summary: BulkShareSummary): boolean {
  return (
    summary.invited > 0 ||
    summary.promoted > 0 ||
    summary.failedRecipients > 0 ||
    summary.failedAlbums.length > 0
  );
}
