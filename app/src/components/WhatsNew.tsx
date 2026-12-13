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

import { useEffect, useRef, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useT } from "../lib/i18n";
import {
  BackupIcon,
  CalendarIcon,
  ClosedCaptionOffIcon,
  DownloadIcon,
  FaceIcon,
  ImageIcon,
  LockIcon,
  MusicNoteIcon,
  OpenInNewIcon,
  PencilIcon,
  PlayArrowIcon,
  SearchIcon,
  UploadArrowIcon,
  VolumeUpIcon,
  ZipIcon,
} from "./icons";
import { isMac, isWindows } from "../lib/platform";
import {
  FEATURES_URL,
  WHATS_NEW_CLOSING,
  WHATS_NEW_SEE_ALL,
  whatsNewSections,
  type WhatsNewIcon,
} from "../lib/whatsNewCards";
import { backdropClose } from "../lib/backdrop";
import "../styles/WhatsNew.css";

/** Which "what's new" a reader has seen; a new one gets a new id. */
export const WHATS_NEW_ID = "2026-12-1.6.0";

const ICONS: Record<WhatsNewIcon, ReactNode> = {
  download: <DownloadIcon size={20} />,
  zip: <ZipIcon size={20} />,
  lock: <LockIcon size={20} />,
  subtitles: <ClosedCaptionOffIcon size={20} />,
  calendar: <CalendarIcon size={20} />,
  edit: <PencilIcon size={20} />,
  play: <PlayArrowIcon size={20} />,
  sound: <VolumeUpIcon size={20} />,
  audio: <MusicNoteIcon size={20} />,
  upload: <UploadArrowIcon size={20} />,
  face: <FaceIcon size={20} />,
  search: <SearchIcon size={20} />,
  image: <ImageIcon size={20} />,
  backup: <BackupIcon size={20} />,
};

/** What this version brought, shown once, the first time the new version opens. */
export function WhatsNew({ onClose }: { onClose: () => void }) {
  const t = useT();
  const done = useRef<HTMLButtonElement>(null);
  // autoFocus would scroll a long list to its end, past the title and the first cards.
  useEffect(() => done.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sections = whatsNewSections(isWindows ? "windows" : isMac ? "mac" : "linux").map((section) => ({
    heading: t(section.heading),
    items: section.cards.map((card) => ({ icon: ICONS[card.icon], title: t(card.title), body: card.body && t(card.body) })),
  }));

  const seeAll = (
    <button className="wn-more" onClick={() => void openUrl(FEATURES_URL)}>
      {t(WHATS_NEW_SEE_ALL)}
      <OpenInNewIcon size={14} />
    </button>
  );

  return (
    <div className="wn-backdrop" {...backdropClose(onClose, false)}>
      <div className="wn-card" role="dialog" aria-label={t("whatsNew.title")} onClick={(e) => e.stopPropagation()}>
        <h2 className="wn-title">{t("whatsNew.title")}</h2>
        {seeAll}
        {sections.map((section) => (
          <section className="wn-section" key={section.heading}>
            <h3 className="wn-heading">{section.heading}</h3>
            <ul className="wn-list">
              {section.items.map((entry) => (
                <li className={entry.body ? "wn-item" : "wn-item wn-item-short"} key={entry.title}>
                  <span className="wn-icon">{entry.icon}</span>
                  <span className="wn-text">
                    <span className="wn-itemtitle">{entry.title}</span>
                    {entry.body && <span className="wn-itembody">{entry.body}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <p className="wn-closing">{t(WHATS_NEW_CLOSING)}</p>
        <div className="wn-footer">
          {seeAll}
          <button className="wn-done" ref={done} onClick={onClose}>
            {t("whatsNew.done")}
          </button>
        </div>
      </div>
    </div>
  );
}
