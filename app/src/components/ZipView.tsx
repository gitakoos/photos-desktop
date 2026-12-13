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

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowBackIcon, DownloadIcon, FileTypeIcon, FolderIcon, LockIcon } from "./icons";
import { DocLoading, DocOpenContext, DocOpening, type DocStep } from "./DocLoading";
import { DocumentBody } from "./DocumentBody";
import { PasswordPrompt } from "./PasswordPrompt";
import { PreviewBoundary } from "./PreviewBoundary";
import { ZipMediaShown } from "./ZipMedia";
import { decodeText, fileIconOf, fromBase64 } from "../lib/filePreview";
import { formatBytes, formatDate } from "../lib/format";
import { useT, useTn } from "../lib/i18n";
import { myFilesApi } from "../lib/myFilesApi";
import { zipEntryViewOf, zipErrorKey, zipLockOf, zipPreviewCap, zipReadKindOf, zipSaveNeedsPassword, type ZipEntryView } from "../lib/zipView";
import type { ZipEntry, ZipListing } from "../../../sidecar/proton/zipListing.ts";

/** A zip of My files the viewer can open files of and save them out of; without it the listing is read only. */
export type ZipSource = { uid: string; name: string };

type MediaView = Exclude<ZipEntryView, { show: "document" }>;
type DocumentView = Extract<ZipEntryView, { show: "document" }>;

type Opened =
  | { index: number; state: "loading"; at: DocStep }
  | { index: number; state: "ready"; view: DocumentView; bytes: Uint8Array }
  | { index: number; state: "media"; view: MediaView; id: string; durationMs: number | null }
  | { index: number; state: "message"; key: string; retry?: boolean };

/** What waits on the password: opening a file, or saving one (`index`) or every file (null) into `dir`. */
type Asking = { wrong: boolean } & ({ open: number } | { save: number | null; dir: string });

const entryName = (entry: ZipEntry) => entry.path.replace(/\/$/, "").split("/").pop() || entry.path;

/** The entries of a zip as its directory lists them; with `source`, a file opens on a click and saves out, a locked one after its password. */
export default function ZipView({ listing, zoom, source }: { listing: ZipListing; zoom: number; source?: ZipSource }) {
  const t = useT();
  const tn = useTn();
  // The zip's password, held only while this view is open, so each file does not ask again.
  const password = useRef<string | undefined>(undefined);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const reading = useRef<AbortController | null>(null);

  useEffect(() => () => reading.current?.abort(), []);
  const mediaId = opened?.state === "media" ? opened.id : null;
  useEffect(() => (mediaId ? () => myFilesApi.zipMediaDone(mediaId) : undefined), [mediaId]);
  useEffect(() => {
    if (!note) return;
    const gone = setTimeout(() => setNote(""), 6000);
    return () => clearTimeout(gone);
  }, [note]);

  const read = (index: number) => {
    if (!source) return;
    const entry = listing.entries[index];
    reading.current?.abort();
    const view = zipEntryViewOf(entry.path);
    if (!entry.readable) return setOpened({ index, state: "message", key: "zipView.unsupported" });
    if (!view) return setOpened({ index, state: "message", key: "myFilesView.noPreview" });
    const cap = zipPreviewCap(view);
    if (cap !== null && entry.size > cap) return setOpened({ index, state: "message", key: "zipView.tooLarge" });
    if (entry.encrypted && !password.current) {
      setOpened(null);
      return setAsking({ open: index, wrong: false });
    }
    const stop = new AbortController();
    reading.current = stop;
    setOpened({ index, state: "loading", at: { step: "download", done: 0, total: entry.compressedSize } });
    const given = entry.encrypted ? password.current : undefined;
    const shown =
      view.show === "document"
        ? myFilesApi
            .zipEntry(source.uid, index, given, zipReadKindOf(view.kind), (p) => {
              if (!stop.signal.aborted) setOpened({ index, state: "loading", at: { step: "download", ...p } });
            }, stop.signal)
            .then((content) => {
              if (!stop.signal.aborted) setOpened({ index, state: "ready", view, bytes: fromBase64(content.base64) });
            })
        : myFilesApi.zipMedia(source.uid, index, given, view.mediaType, stop.signal).then((media) => {
            if (stop.signal.aborted) return myFilesApi.zipMediaDone(media.id);
            setOpened({ index, state: "media", view, id: media.id, durationMs: media.durationMs });
          });
    shown.catch((e) => {
      if (stop.signal.aborted) return;
      const lock = zipLockOf(e);
      if (lock) {
        password.current = undefined;
        setOpened(null);
        return setAsking({ open: index, wrong: lock === "wrong" });
      }
      setOpened({ index, state: "message", key: zipErrorKey(e), retry: true });
    });
  };

  const save = async (index: number | null, dir?: string) => {
    if (!source || saving) return;
    const targets = index === null ? listing.entries : [listing.entries[index]];
    const where = dir ?? (await invoke<string | null>("pick_save_folder").catch(() => null));
    if (typeof where !== "string") return;
    if (zipSaveNeedsPassword(targets) && !password.current) return setAsking({ save: index, dir: where, wrong: false });
    setSaving(true);
    try {
      const saved = await myFilesApi.zipSave(source.uid, index, password.current, where, source.name);
      if (index !== null) setNote(t("zipView.saved", { path: saved.path }));
      else if (saved.failed > 0) setNote(t("zipView.savedPartial", { ok: saved.saved, failed: saved.failed, path: saved.path }));
      else setNote(tn("zipView.savedAll", saved.saved, { path: saved.path }));
    } catch (e) {
      const lock = zipLockOf(e);
      if (lock) {
        password.current = undefined;
        setAsking({ save: index, dir: where, wrong: lock === "wrong" });
      } else setNote(t(zipErrorKey(e)));
    } finally {
      setSaving(false);
    }
  };

  const answer = (typed: string) => {
    if (!asking) return;
    password.current = typed;
    setAsking(null);
    if ("open" in asking) read(asking.open);
    else void save(asking.save, asking.dir);
  };

  if (asking) {
    const what =
      "open" in asking
        ? t("lock.zipFile", { name: entryName(listing.entries[asking.open]) })
        : asking.save === null
          ? t("lock.zipAll")
          : t("lock.zipFile", { name: entryName(listing.entries[asking.save]) });
    return (
      <PasswordPrompt
        message={what}
        wrong={asking.wrong}
        submitLabel={"open" in asking ? t("lock.open") : t("zipView.save")}
        onSubmit={answer}
        onCancel={() => setAsking(null)}
      />
    );
  }

  if (opened && source) {
    const entry = listing.entries[opened.index];
    return (
      <div className="dv-zip-open">
        <div className="dv-zip-bar">
          <button
            className="mfv-btn"
            onClick={() => {
              reading.current?.abort();
              setOpened(null);
            }}
            title={t("editor.back")}
          >
            <ArrowBackIcon size={16} />
            <span>{t("editor.back")}</span>
          </button>
          <span className="dv-zip-path" title={entry.path}>
            {entry.path}
          </span>
          {note && <span className="dv-zip-saved">{note}</span>}
          <button className="mfv-btn" disabled={saving || !entry.readable} onClick={() => void save(opened.index)}>
            <DownloadIcon size={16} />
            <span>{t("zipView.save")}</span>
          </button>
        </div>
        <ZipEntryShown
          key={opened.index}
          opened={opened}
          entry={entry}
          zoom={zoom}
          onRetry={() => read(opened.index)}
          onSave={() => void save(opened.index)}
          onFailed={() => setOpened({ index: opened.index, state: "message", key: "myFilesView.noPreview" })}
        />
      </div>
    );
  }

  const locked = listing.entries.some((e) => e.encrypted);
  return (
    <div className="dv-scroll">
      <div className="dv-zip" style={{ zoom }}>
        {source && listing.entries.length > 0 && (
          <div className="dv-zip-head">
            {locked && (
              <span className="dv-zip-lock" title={t("zipView.locked")}>
                <LockIcon size={14} />
                {t("zipView.locked")}
              </span>
            )}
            {note && <span className="dv-zip-saved">{note}</span>}
            <button className="mfv-btn" disabled={saving} onClick={() => void save(null)}>
              <DownloadIcon size={16} />
              <span>{t("zipView.saveAll")}</span>
            </button>
          </div>
        )}
        {listing.truncated && (
          <div className="dv-zip-note">{t("myFilesView.zipTruncated", { shown: listing.entries.length, total: listing.total })}</div>
        )}
        {listing.entries.length === 0 ? (
          <div className="dv-zip-note">{t("myFilesView.zipEmpty")}</div>
        ) : (
          <table className={`dv-zip-table${source ? " opens" : ""}`}>
            <thead>
              <tr>
                <th>{t("viewer.name")}</th>
                <th className="num">{t("viewer.size")}</th>
                <th>{t("viewer.modified")}</th>
                {source && <th aria-label={t("zipView.save")} />}
              </tr>
            </thead>
            <tbody>
              {listing.entries.map((entry, i) => {
                const icon = fileIconOf({ name: entry.path.replace(/\/$/, "") });
                const opens = !!source && !entry.folder;
                return (
                  <tr key={i} className={opens ? "opens" : undefined} onClick={opens ? () => read(i) : undefined}>
                    <td className="path" title={entry.path}>
                      <span className="dv-zip-name">
                        <span className={`mfv-ico ${entry.folder ? "folder" : icon}`}>
                          {entry.folder ? <FolderIcon size={16} /> : <FileTypeIcon kind={icon} size={16} />}
                        </span>
                        <span>{entry.path}</span>
                        {entry.encrypted && (
                          <span className="dv-zip-locked" title={t("zipView.locked")} aria-label={t("zipView.locked")}>
                            <LockIcon size={12} />
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="num">{entry.folder ? "" : formatBytes(entry.size)}</td>
                    <td>{formatDate(entry.modifiedMs)}</td>
                    {source && (
                      <td className="act">
                        {opens && entry.readable && (
                          <button
                            className="dv-zip-save"
                            disabled={saving}
                            title={t("zipView.save")}
                            aria-label={t("zipView.save")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void save(i);
                            }}
                          >
                            <DownloadIcon size={15} />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** A file of the zip as read: drawn by its kind, or a line saying why not with a way to save it. */
function ZipEntryShown({
  opened,
  entry,
  zoom,
  onRetry,
  onSave,
  onFailed,
}: {
  opened: Opened;
  entry: ZipEntry;
  zoom: number;
  onRetry: () => void;
  onSave: () => void;
  onFailed: () => void;
}) {
  const t = useT();
  const name = entryName(entry);
  const kind = fileIconOf({ name });
  const icon = (
    <span className={`mfv-ico ${kind}`}>
      <FileTypeIcon kind={kind} size={40} />
    </span>
  );
  const context = useMemo(() => ({ icon, name, drawing: () => {}, atOnce: true }), [name]);
  if (opened.state === "loading") return <DocLoading icon={icon} name={name} at={opened.at} />;
  if (opened.state === "message") {
    return (
      <div className="dv-zip-message">
        {icon}
        <p>{t(opened.key)}</p>
        <span className="dv-actions">
          {opened.retry && (
            <button className="mfv-btn" onClick={onRetry}>
              <span>{t("myFilesView.retry")}</span>
            </button>
          )}
          {entry.readable && (
            <button className="mfv-btn primary" onClick={onSave}>
              <DownloadIcon size={16} />
              <span>{t("zipView.save")}</span>
            </button>
          )}
        </span>
      </div>
    );
  }
  let node: ReactNode;
  if (opened.state === "media") {
    node = (
      <ZipMediaShown
        id={opened.id}
        show={opened.view.show}
        mediaType={opened.view.mediaType}
        name={name}
        durationMs={opened.durationMs}
        zoom={zoom}
        onFailed={onFailed}
      />
    );
  } else {
    const view = opened.view;
    const text = view.kind === "text" || view.kind === "markdown" ? decodeText(opened.bytes) : null;
    if ((view.kind === "text" || view.kind === "markdown") && !text) {
      node = <ZipEntryShown opened={{ index: opened.index, state: "message", key: "myFilesView.noPreview" }} entry={entry} zoom={zoom} onRetry={onRetry} onSave={onSave} onFailed={onFailed} />;
    } else {
      node = (
        <DocumentBody
          kind={view.kind}
          uid=""
          name={name}
          icon={icon}
          shown={text ? { state: "text", text: text.text } : { state: "bytes", bytes: opened.bytes }}
          zoom={zoom}
          onFailed={onFailed}
          onNoPreview={onFailed}
        />
      );
    }
  }
  return (
    <DocOpenContext.Provider value={context}>
      <PreviewBoundary onFailed={onFailed}>
        <Suspense fallback={<DocOpening />}>{node}</Suspense>
      </PreviewBoundary>
    </DocOpenContext.Provider>
  );
}
