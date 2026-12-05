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

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { formatBytes } from "../lib/format";
import { useT } from "../lib/i18n";

/** Where a file being opened stands: its bytes coming in, or being drawn from them. */
export type DocStep = { step: "download"; done: number; total: number } | { step: "open" };

/** The file being opened, for the placeholder a document view shows while it draws. */
export const DocOpenContext = createContext<{
  icon: ReactNode;
  name: string;
  drawing: (on: boolean) => void;
  /** The download was on screen, so the next step follows it at once rather than after a pause. */
  atOnce: boolean;
} | null>(null);

/** The file's icon and name over the step it is at, with a bar while its bytes come in. */
export function DocLoading({ icon, name, at }: { icon: ReactNode; name: string; at: DocStep }) {
  const t = useT();
  const share = at.step === "download" && at.total > 0 ? Math.min(1, at.done / at.total) : null;
  return (
    <div className="dv-opening" role="status" aria-live="polite">
      <div className="dv-opening-icon">{icon}</div>
      <div className="dv-opening-name">{name}</div>
      <div className="dv-opening-step">
        {at.step === "download" ? t("docViewer.downloading") : t("docViewer.opening")}
        {at.step === "download" && at.total > 0 && (
          <span className="dv-opening-bytes">
            {t("docViewer.bytesOf", { done: formatBytes(at.done), total: formatBytes(at.total) })}
          </span>
        )}
      </div>
      <div className={`mfv-transferbar dv-opening-bar${share === null ? " busy" : ""}`}>
        <span style={share === null ? undefined : { width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

/** How long a file draws before the step is shown, so a quick one never flashes it. */
const OPENING_DELAY_MS = 250;

/** What a document view shows while it draws the file from its bytes. */
export function DocOpening() {
  const file = useContext(DocOpenContext);
  const [seen, setSeen] = useState(file?.atOnce ?? false);
  useEffect(() => {
    if (!file) return;
    file.drawing(true);
    return () => file.drawing(false);
  }, [file]);
  useEffect(() => {
    const reveal = setTimeout(() => setSeen(true), OPENING_DELAY_MS);
    return () => clearTimeout(reveal);
  }, []);
  if (!file || !seen) return <div className="dv-loading" />;
  return <DocLoading icon={file.icon} name={file.name} at={{ step: "open" }} />;
}
