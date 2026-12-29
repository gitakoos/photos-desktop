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

import { useEffect, useRef, useState } from "react";
import { backdropClose } from "../lib/backdrop";
import type { BulkShareProgress, BulkShareSummary, BulkShareTarget } from "../lib/bulkShare";
import { dialogKeyAction } from "../lib/dialogKeys";
import { useT, useTn } from "../lib/i18n";
import { MAX_INVITE_MESSAGE_LENGTH } from "../lib/share";
import {
  ShareInviteField,
  ShareInviteRoleMenu,
  useShareInviteField,
  type ShareInviteRole,
} from "./ShareInviteField";
import { CloseIcon, ShareIcon } from "./icons";
import "../styles/Confirm.css";
import "../styles/ShareDialog.css";

export type BulkShareRole = ShareInviteRole;

/**
 * Adds people to several owned albums. It deliberately contains only the invitation half of the
 * single-item Share dialog: Proton albums do not support public links. The role is a minimum, never
 * an instruction to lower someone whose existing access is already higher.
 */
export function BulkShareDialog({
  albums,
  busy,
  progress,
  summary,
  onClose,
  onStop,
  onShare,
}: {
  albums: BulkShareTarget[];
  busy: boolean;
  progress?: BulkShareProgress | null;
  summary?: BulkShareSummary | null;
  onClose: () => void;
  onStop: () => void;
  onShare: (emails: string[], role: BulkShareRole, message: string) => void;
}) {
  const t = useT();
  const tn = useTn();
  const panel = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");
  const locked = busy || !!summary;
  const inviteField = useShareInviteField(locked);

  useEffect(() => {
    panel.current?.focus();
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const action = dialogKeyAction(
        e.key,
        !!panel.current?.contains(e.target as Node),
        inviteField.menuOpen,
        !busy,
      );
      if (action === "allow") return;
      e.stopPropagation();
      if (action === "close") onClose();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, inviteField.menuOpen, onClose]);

  function close() {
    if (!busy) onClose();
  }

  function submit() {
    if (busy) return;
    const emails = inviteField.collect("bulkShare.noPeople");
    if (!emails) return;
    onShare(emails, inviteField.role, message.trim());
  }

  const problems = !!summary && summary.attentionAlbums.length > 0;

  return (
    <div className="cf-backdrop" {...backdropClose(close)}>
      <div
        ref={panel}
        className="cf-panel sh-panel bs-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bs-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <section className="sh-card sh-main">
          <header className="sh-head">
            <span className="sh-headicon mfv-ico folder">
              <ShareIcon size={21} />
            </span>
            <h3 id="bs-title" className="sh-title">
              {tn("bulkShare.title", albums.length)}
            </h3>
            <button
              className="sh-close"
              disabled={busy}
              onClick={close}
              title={t("common.close")}
              aria-label={t("common.close")}
            >
              <CloseIcon size={16} />
            </button>
          </header>

          <div className="bs-albums" aria-label={tn("albums.countLabel", albums.length)}>
            {albums.map((album) => (
              <span className="bs-album" key={album.uid} title={album.name}>
                {album.name || t("albums.untitled")}
              </span>
            ))}
          </div>

          {summary ? (
            <BulkShareResult summary={summary} partial={problems} />
          ) : (
            <>
              <ShareInviteField invite={inviteField} disabled={locked} onEnter={submit} />

              <p className="bs-policy">{t("bulkShare.policy")}</p>

              <label className="bs-message">
                <span>{t("share.addMessage")}</span>
                <textarea
                  className="sh-message"
                  rows={3}
                  maxLength={MAX_INVITE_MESSAGE_LENGTH}
                  value={message}
                  placeholder={t("share.messagePlaceholder")}
                  disabled={locked}
                  onChange={(e) => setMessage(e.currentTarget.value)}
                />
              </label>
              <p className="bs-note">{t("bulkShare.messageNote")}</p>

              {busy && progress && (
                <div className="bs-progress" role="status">
                  <span style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
                  <b>{t("bulkShare.progress", { done: progress.done, total: progress.total })}</b>
                </div>
              )}

              {inviteField.problem && (
                <p className="sh-error" role="alert">
                  {inviteField.problem}
                </p>
              )}

              <div className="bs-actions">
                <button className="cf-btn" onClick={busy ? onStop : close}>
                  {busy ? t("bulkShare.stop") : t("common.cancel")}
                </button>
                <button className="cf-btn primary sh-send" disabled={busy} onClick={submit}>
                  <ShareIcon size={15} />
                  {busy ? t("share.working") : t("selection.share")}
                </button>
              </div>
            </>
          )}

          {summary && (
            <div className="bs-actions">
              <button className="cf-btn primary" onClick={onClose}>
                {t("common.close")}
              </button>
            </div>
          )}
        </section>

        <p className="sh-e2e">
          {t("share.e2e")}
        </p>
      </div>
      <ShareInviteRoleMenu invite={inviteField} />
    </div>
  );
}

function BulkShareResult({ summary, partial }: { summary: BulkShareSummary; partial: boolean }) {
  const t = useT();
  const tn = useTn();
  const rows: { count: number; key: string; text: string }[] = [
    { count: summary.invited, key: "invited", text: tn("bulkShare.invited", summary.invited) },
    { count: summary.promoted, key: "promoted", text: tn("bulkShare.promoted", summary.promoted) },
    { count: summary.unchanged, key: "unchanged", text: tn("bulkShare.unchanged", summary.unchanged) },
    { count: summary.keptHigher, key: "keptHigher", text: tn("bulkShare.keptHigher", summary.keptHigher) },
    { count: summary.locked, key: "locked", text: tn("bulkShare.locked", summary.locked) },
    { count: summary.failedRecipients, key: "failedRecipients", text: tn("bulkShare.failedRecipients", summary.failedRecipients) },
    { count: summary.failedAlbums.length, key: "failedAlbums", text: tn("bulkShare.failedAlbums", summary.failedAlbums.length) },
    { count: summary.skippedAlbums.length, key: "skippedAlbums", text: tn("bulkShare.skippedAlbums", summary.skippedAlbums.length) },
  ];
  const attention = summary.attentionAlbums.map((album) => album.name || t("albums.untitled"));
  return (
    <div className="bs-result" role="status">
      <h4>{t(partial ? "bulkShare.resultPartial" : "bulkShare.resultDone")}</h4>
      <ul>
        {rows
          .filter((row) => row.count > 0)
          .map((row) => (
            <li key={row.key} className={`bs-result-${row.key}`}>
              {row.text}
            </li>
          ))}
      </ul>
      {attention.length > 0 && (
        <div className="bs-attention">
          <span>{t("bulkShare.attentionAlbums")}</span>
          <ul>
            {attention.map((name, index) => (
              <li key={`${name}-${index}`}>{name}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
