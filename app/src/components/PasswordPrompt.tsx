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

import { useEffect, useRef, useState, type FormEvent } from "react";
import { LockIcon } from "./icons";
import { useT } from "../lib/i18n";
import "../styles/Confirm.css";
import "../styles/ZipSave.css";

/** Asks for a file's password in place of the file; what is typed goes to `onSubmit` and is kept nowhere here. */
export function PasswordPrompt({
  message,
  wrong,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  message: string;
  /** The last password given did not open it. */
  wrong: boolean;
  submitLabel: string;
  onSubmit: (password: string) => void;
  onCancel?: () => void;
}) {
  const t = useT();
  const [value, setValue] = useState("");
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wrong) field.current?.focus();
  }, [wrong]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!value) return;
    const typed = value;
    setValue("");
    onSubmit(typed);
  }

  return (
    <div className="dv-lock">
      <form className="cf-panel dv-lock-panel" onSubmit={submit} onClick={(e) => e.stopPropagation()}>
        <span className="dv-lock-icon" aria-hidden>
          <LockIcon size={22} />
        </span>
        <h3 className="cf-title">{t("lock.title")}</h3>
        <p className="zs-note">{message}</p>
        <label className="zs-field">
          <span>{t("lock.password")}</span>
          <input
            ref={field}
            className="zs-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
          />
        </label>
        {wrong && (
          <p className="zs-error" role="alert">
            {t("lock.wrong")}
          </p>
        )}
        <div className="cf-actions">
          {onCancel && (
            <button type="button" className="cf-btn cancel" onClick={onCancel}>
              {t("common.cancel")}
            </button>
          )}
          <button type="submit" className="cf-btn primary" disabled={!value}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
