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

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { backdropClose } from "../lib/backdrop";
import { useT, useTn } from "../lib/i18n";
import { isWindows } from "../lib/platform";
import { cancelZipSave, saveZip, zipFileName, zipMessages, zipPasswordProblem, type ZipProgress } from "../lib/zipSave";
import { DownloadProgress } from "./DownloadProgress";
import "../styles/Confirm.css";
import "../styles/ZipSave.css";

/** The choice before a ZIP is saved: plain, or with a password typed twice; the password goes no further than the save. */
function ZipSaveDialog({ onSave, onCancel }: { onSave: (password: string | null) => void; onCancel: () => void }) {
  const t = useT();
  const [locked, setLocked] = useState(false);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      e.stopPropagation();
      if (e.key === "Escape") onCancel();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!locked) return onSave(null);
    const wrong = zipPasswordProblem(password, repeat);
    if (wrong) return setProblem(wrong);
    onSave(password);
  }

  const options: { on: boolean; title: string; desc: string }[] = [
    { on: false, title: t("zip.plain"), desc: t("zip.plainDesc") },
    { on: true, title: t("zip.locked"), desc: t(isWindows ? "zip.lockedDesc" : "zip.lockedDescLinux") },
  ];

  return createPortal(
    <div className="cf-backdrop" {...backdropClose(onCancel)}>
      <form className="cf-panel zs-panel" role="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3 className="cf-title">{t("selection.downloadZip")}</h3>
        <div className="zs-options" role="radiogroup">
          {options.map((o) => (
            <button
              key={String(o.on)}
              type="button"
              className={`zs-option${locked === o.on ? " on" : ""}`}
              role="radio"
              aria-checked={locked === o.on}
              onClick={() => {
                setLocked(o.on);
                setProblem(null);
              }}
            >
              <span className="zs-radio" aria-hidden />
              <span className="zs-optiontext">
                <b>{o.title}</b>
                <span>{o.desc}</span>
              </span>
            </button>
          ))}
        </div>
        {locked && (
          <div className="zs-fields">
            <label className="zs-field">
              <span>{t("zip.password")}</span>
              <input
                className="zs-input"
                type="password"
                autoComplete="new-password"
                autoFocus
                value={password}
                onChange={(e) => {
                  setPassword(e.currentTarget.value);
                  setProblem(null);
                }}
              />
            </label>
            <label className="zs-field">
              <span>{t("zip.repeat")}</span>
              <input
                className="zs-input"
                type="password"
                autoComplete="new-password"
                value={repeat}
                onChange={(e) => {
                  setRepeat(e.currentTarget.value);
                  setProblem(null);
                }}
              />
            </label>
            <p className="zs-note">{t("zip.notStored")}</p>
            {problem && <p className="zs-error">{t(problem)}</p>}
          </div>
        )}
        <div className="cf-actions">
          <button type="button" className="cf-btn cancel" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="cf-btn primary" autoFocus={!locked}>
            {t("zip.continue")}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/** Download as ZIP for a view: `start` asks plain or password, then saves; `ui` is the dialog and the running save's toast. */
export function useZipSave(setToast: (message: string) => void): {
  start: (uids: string[], onSaved?: () => void) => void;
  running: boolean;
  ui: ReactNode;
} {
  const t = useT();
  const tn = useTn();
  const [asking, setAsking] = useState<{ uids: string[]; onSaved?: () => void } | null>(null);
  const [progress, setProgress] = useState<ZipProgress | null>(null);

  const start = useCallback((uids: string[], onSaved?: () => void) => {
    if (uids.length > 0) setAsking({ uids, onSaved });
  }, []);

  async function run(uids: string[], password: string | null, onSaved?: () => void) {
    try {
      const result = await saveZip(
        uids,
        password,
        { defaultName: zipFileName(new Date()), filterName: t("zip.fileType") },
        setProgress,
      );
      if (result.outcome === "saved" && result.done > 0) onSaved?.();
      const lines = zipMessages(result).map((m) => (m.n === undefined ? t(m.key, m.vars) : tn(m.key, m.n, m.vars)));
      if (lines.length > 0) setToast(lines.join("\n"));
    } catch (e) {
      setToast(String(e));
    } finally {
      setProgress(null);
    }
  }

  const ui = (
    <>
      {asking && (
        <ZipSaveDialog
          onCancel={() => setAsking(null)}
          onSave={(password) => {
            const { uids, onSaved } = asking;
            setAsking(null);
            void run(uids, password, onSaved);
          }}
        />
      )}
      {progress && progress.total > 0 && (
        <div className="g-toast zs-toast">
          <DownloadProgress
            label={t("zip.progress", { done: progress.done, total: progress.total })}
            done={progress.done}
            failed={progress.failed}
            total={progress.total}
          />
          <button className="zs-stop" onClick={() => void cancelZipSave()}>
            {t("common.cancel")}
          </button>
        </div>
      )}
    </>
  );

  return { start, running: progress !== null, ui };
}
