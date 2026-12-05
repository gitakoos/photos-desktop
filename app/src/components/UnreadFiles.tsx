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
import { FilmstripIcon, ImageIcon } from "./icons";
import { useLang, useT } from "../lib/i18n";
import { missReason } from "../lib/localFaces";
import { rpc } from "../lib/rpc";

/** One file the scan could not read, as the sidecar lists it. */
export type UnreadFile = {
  uid: string;
  state: "waiting" | "skipped";
  cause: string;
  name: string | null;
  captureTime: number | null;
  video: boolean;
};

type UnreadPage = { total: number; entries: UnreadFile[] };

/** How many files one read of the list brings. */
const PAGE = 100;

/**
 * The files the face and search scan could not read: each with its name, when it was taken, why it
 * was not read and whether it waits for another try. A click opens it in the viewer; a waiting one
 * can be skipped for good, and any can be read again on the next pass.
 */
export function UnreadFiles({
  onOpenPhoto,
  onEmpty,
}: {
  onOpenPhoto?: (uid: string, uids: string[]) => void;
  /** The list has nothing left in it. */
  onEmpty: () => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const [rows, setRows] = useState<UnreadFile[] | null>(null);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const reading = useRef(false);
  const end = useRef<HTMLDivElement>(null);

  const readFrom = useCallback(
    async (offset: number) => {
      if (reading.current) return;
      reading.current = true;
      try {
        const page = await rpc<UnreadPage>("scanMissList", { offset, limit: PAGE });
        setTotal(page.total);
        // The scan changes the list while it is open: a file already shown is not shown twice.
        setRows((old) => {
          if (offset === 0 || !old) return page.entries;
          const shown = new Set(old.map((r) => r.uid));
          const added = page.entries.filter((r) => !shown.has(r.uid));
          return added.length ? [...old, ...added] : old;
        });
        if (page.total === 0) onEmpty();
      } catch {
        setRows((old) => old ?? []);
      } finally {
        reading.current = false;
      }
    },
    [onEmpty],
  );

  useEffect(() => {
    void readFrom(0);
  }, [readFrom]);

  // The next page once the end of the list scrolls into view.
  useEffect(() => {
    const el = end.current;
    if (!el || !rows || rows.length >= total) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void readFrom(rows.length);
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [rows, total, readFrom]);

  async function change(method: "scanMissSkip" | "scanMissRetry", row: UnreadFile) {
    setBusy(row.uid);
    try {
      await rpc(method, { uids: [row.uid] });
    } catch {
      setBusy(null);
      return;
    }
    setBusy(null);
    if (method === "scanMissSkip") {
      setRows((old) => old?.map((r) => (r.uid === row.uid ? { ...r, state: "skipped" } : r)) ?? old);
      return;
    }
    setRows((old) => old?.filter((r) => r.uid !== row.uid) ?? old);
    const left = Math.max(0, total - 1);
    setTotal(left);
    if (left === 0) onEmpty();
  }

  if (!rows) return null;
  const uids = rows.map((r) => r.uid);

  return (
    <div className="st-rows">
      {rows.map((row) => {
        const details = [
          row.captureTime ? new Date(row.captureTime).toLocaleDateString(lang) : null,
          t(missReason(row.cause, row.video, row.state)),
          t(row.state === "waiting" ? "scanMisses.state.waiting" : "scanMisses.state.skipped"),
        ].filter(Boolean);
        return (
          <div key={row.uid} className="st-row st-miss">
            <button className="st-miss-open" onClick={() => onOpenPhoto?.(row.uid, uids)} disabled={!onOpenPhoto}>
              <span className="st-row-ico" aria-hidden>
                {row.video ? <FilmstripIcon size={18} /> : <ImageIcon size={18} />}
              </span>
              <div className="st-text">
                <div className="st-label">{row.name ?? ""}</div>
                <div className="st-desc">{details.join(" · ")}</div>
              </div>
            </button>
            <div className="st-miss-actions">
              {row.state === "waiting" && (
                <button className="st-row-btn" disabled={busy !== null} onClick={() => void change("scanMissSkip", row)}>
                  {t("scanMisses.skip")}
                </button>
              )}
              <button className="st-row-btn" disabled={busy !== null} onClick={() => void change("scanMissRetry", row)}>
                {t("scanMisses.retry")}
              </button>
            </div>
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}
