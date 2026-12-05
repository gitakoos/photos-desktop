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

import { Suspense, useEffect, useState } from "react";
import { EntryIcon, MyFilesDetailsPane, type DetailsActions } from "./MyFilesDetailsPane";
import { DocumentBody, type DocumentShown } from "./DocumentBody";
import { DocLoading, DocOpening, type DocStep } from "./DocLoading";
import { PreviewBoundary } from "./PreviewBoundary";
import { VersionList } from "./VersionHistory";
import { VideoControls } from "./VideoControls";
import { CloudUploadIcon, FileTypeIcon } from "./icons";
import { myFilesApi } from "../lib/myFilesApi";
import { errorKey, isVideoEntry, itemRights, type MyFilesEntry, type PendingEdit } from "../lib/myFiles";
import { contentKindOf, decodeText, fileIconOf, fromBase64, hasContent, paneReadOf, previewKindOf, tooLarge } from "../lib/filePreview";
import { videoStreamUrl } from "../lib/thumbStore";
import type { FileVersion } from "../lib/myFilesApi";
import type { TFunc } from "../lib/i18n";
import "../styles/DocumentViewer.css";
import "../styles/Lightbox.css";

type Tn = (key: string, n: number, vars?: Record<string, string | number>) => string;

type Read = { uid: string; at: DocStep } | { uid: string; shown: DocumentShown } | { uid: string; failed: string };

/** Reads a file for the side pane, as the full viewer would show it. */
function usePaneRead(entry: MyFilesEntry, attempt: number): Read {
  const [read, setRead] = useState<Read>({ uid: "", at: { step: "download", done: 0, total: 0 } });
  useEffect(() => {
    const kind = previewKindOf(entry);
    const uid = entry.uid;
    const does = paneReadOf(kind);
    if (!kind || does === "none" || does === "web") return setRead({ uid, failed: "myFilesView.noPreview" });
    if (does === "audio") return setRead({ uid, shown: { state: "audio" } });
    if (tooLarge(kind, entry.size)) return setRead({ uid, failed: "myFilesView.errorTooLarge" });
    const stop = new AbortController();
    setRead({ uid, at: { step: "download", done: 0, total: entry.size ?? 0 } });
    const fail = (e: unknown) => !stop.signal.aborted && setRead({ uid, failed: errorKey(e) });
    if (does === "zip") {
      myFilesApi
        .zip(uid, stop.signal)
        .then((listing) => !stop.signal.aborted && setRead({ uid, shown: { state: "zip", listing } }))
        .catch(fail);
    } else {
      const as = contentKindOf(kind);
      myFilesApi
        .content(uid, as, entry.revisionUid, (p) => !stop.signal.aborted && setRead({ uid, at: { step: "download", ...p } }), stop.signal)
        .then((content) => {
          if (stop.signal.aborted) return;
          const bytes = fromBase64(content.base64);
          if (as === "document") return setRead({ uid, shown: { state: "bytes", bytes } });
          const decoded = decodeText(bytes);
          setRead(decoded ? { uid, shown: { state: "text", text: decoded.text } } : { uid, failed: "myFilesView.noPreview" });
        })
        .catch(fail);
    }
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.uid, entry.revisionUid, attempt]);
  return read.uid === entry.uid ? read : { uid: entry.uid, at: { step: "download", done: 0, total: 0 } };
}

/** A photo or video of My files in the side pane: the bigger picture, and the video playing in place. */
function PaneMedia({ entry, thumb, t, play }: { entry: MyFilesEntry; thumb?: string | null; t: TFunc; play: boolean }) {
  const video = isVideoEntry(entry);
  const [big, setBig] = useState<{ uid: string; url: string | null } | null>(null);
  const [playable, setPlayable] = useState<{ uid: string; ok: boolean } | null>(null);
  const [broken, setBroken] = useState(false);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const [aspect, setAspect] = useState(16 / 9);
  useEffect(() => {
    setBroken(false);
    const stop = new AbortController();
    if (video) {
      myFilesApi
        .video(entry.uid, stop.signal)
        .then(() => setPlayable({ uid: entry.uid, ok: true }))
        .catch(() => !stop.signal.aborted && setPlayable({ uid: entry.uid, ok: false }));
    } else {
      myFilesApi
        .preview(entry.uid, stop.signal)
        .then((url) => setBig({ uid: entry.uid, url }))
        .catch(() => !stop.signal.aborted && setBig({ uid: entry.uid, url: null }));
    }
    return () => stop.abort();
  }, [entry.uid, entry.revisionUid, video]);

  const poster = thumb ?? undefined;
  if (video) {
    const stream = videoStreamUrl(entry.uid);
    const ready = playable?.uid === entry.uid ? playable.ok : undefined;
    if (ready && stream && !broken) {
      return (
        <div className="mfp-media">
          <div ref={setStageEl} className="mfp-vstage" tabIndex={-1} style={{ ["--ar" as string]: aspect }}>
            <video
              key={entry.uid}
              ref={setVideoEl}
              src={stream}
              poster={poster}
              autoPlay={play}
              onLoadedMetadata={(e) => e.currentTarget.videoHeight > 0 && setAspect(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
              onError={() => setBroken(true)}
            />
            <VideoControls video={videoEl} docked keyScope={stageEl} />
          </div>
        </div>
      );
    }
    return (
      <div className="mfp-media">
        {poster ? <img src={poster} alt="" draggable={false} /> : <span className="g-skel mfp-skelpic" />}
        {(ready === false || broken) && <p className="mfp-medianote">{t("viewer.videoError")}</p>}
      </div>
    );
  }
  const url = big?.uid === entry.uid ? (big.url ?? poster) : poster;
  return <div className="mfp-media">{url ? <img src={url} alt={entry.name} draggable={false} /> : <span className="g-skel mfp-skelpic" />}</div>;
}

/** A Proton Docs or Sheets file, which only Proton's web app opens: its icon, where it opens, and the way there. */
function PaneWebFile({ entry, t, onOpenInBrowser }: { entry: MyFilesEntry; t: TFunc; onOpenInBrowser?: () => void }) {
  const kind = fileIconOf(entry);
  return (
    <div className="mfp-message">
      <span className={`mfv-ico ${kind}`}>
        <FileTypeIcon kind={kind} size={72} />
      </span>
      <p>{t(kind === "protonSheet" ? "myFilesView.opensInSheets" : "myFilesView.opensInDocs")}</p>
      {onOpenInBrowser && (
        <span className="dv-actions">
          <button className="mfv-btn primary" onClick={onOpenInBrowser}>
            <span>{t("myFilesView.openInBrowser")}</span>
          </button>
        </span>
      )}
    </div>
  );
}

/** A file shown whole in the side pane: a photo, a video, or a document drawn read only. */
export function MyFilesPanePreview({
  entry,
  thumb,
  t,
  onDownload,
  onOpenInBrowser,
  play = true,
}: {
  entry: MyFilesEntry;
  thumb?: string | null;
  t: TFunc;
  onDownload?: () => void;
  onOpenInBrowser?: () => void;
  /** A video starts playing as it shows. */
  play?: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  /** A view that gave up on the file, or found nothing in it to draw. */
  const [stopped, setStopped] = useState<{ uid: string; key: string } | null>(null);
  const kind = previewKindOf(entry);
  const pending = usePaneRead(entry, attempt);
  const read: Read = stopped?.uid === entry.uid ? { uid: entry.uid, failed: stopped.key } : pending;
  const retry = () => {
    setStopped(null);
    setAttempt((n) => n + 1);
  };
  const viewFailed = () => setStopped({ uid: entry.uid, key: "myFilesView.errorFailed" });
  if (entry.isMedia) return <PaneMedia entry={entry} thumb={thumb} t={t} play={play} />;
  if (paneReadOf(kind) === "web") return <PaneWebFile entry={entry} t={t} onOpenInBrowser={onOpenInBrowser} />;
  const icon = (
    <span className={`mfv-ico ${fileIconOf(entry)}`}>
      <FileTypeIcon kind={fileIconOf(entry)} size={40} />
    </span>
  );
  if ("at" in read) return <DocLoading icon={icon} name={entry.name} at={read.at} />;
  if ("failed" in read || !kind) {
    return (
      <div className="mfp-message">
        {icon}
        <p>{t("failed" in read ? read.failed : "myFilesView.noPreview")}</p>
        <span className="dv-actions">
          {"failed" in read && read.failed !== "myFilesView.noPreview" && (
            <button className="mfv-btn" onClick={retry}>
              <span>{t("myFilesView.retry")}</span>
            </button>
          )}
          {onDownload && (
            <button className="mfv-btn primary" onClick={onDownload}>
              <span>{t("selection.download")}</span>
            </button>
          )}
        </span>
      </div>
    );
  }
  return (
    <div className="mfp-doc">
      <PreviewBoundary key={`${entry.uid}:${attempt}`} onFailed={viewFailed}>
        <Suspense fallback={<DocOpening />}>
          <DocumentBody kind={kind} uid={entry.uid} name={entry.name} icon={icon} shown={read.shown} zoom={1} onFailed={viewFailed} onNoPreview={() => setStopped({ uid: entry.uid, key: "myFilesView.noPreview" })} />
        </Suspense>
      </PreviewBoundary>
    </div>
  );
}

/** Counts what a folder holds for its details, from the listing kept on this computer first, then from Drive. */
function useFolderCount(entry: MyFilesEntry | null): number | undefined {
  const [count, setCount] = useState<{ uid: string; n: number } | null>(null);
  useEffect(() => {
    if (!entry || entry.kind !== "folder") return;
    const stop = new AbortController();
    const uid = entry.uid;
    myFilesApi
      .kept(uid, stop.signal)
      .then((l) => l && !stop.signal.aborted && setCount((c) => (c?.uid === uid ? c : { uid, n: l.items.length })))
      .catch(() => {});
    myFilesApi
      .browse(uid, false, stop.signal)
      .then((l) => !stop.signal.aborted && setCount({ uid, n: l.items.length }))
      .catch(() => {});
    return () => stop.abort();
  }, [entry?.uid, entry?.kind]);
  return entry && count?.uid === entry.uid ? count.n : undefined;
}

/** The details of one item of My files at the side of the list. */
export function MyFilesItemDetails({
  t,
  tn,
  entry,
  thumb,
  location,
  actions,
  busy,
  offline,
  onClose,
  onVersion,
  onRestored,
  onNote,
  showFile = true,
  pending,
  onDiscardPending,
  onRetryPending,
  onOpenInBrowser,
}: {
  t: TFunc;
  tn: Tn;
  entry: MyFilesEntry;
  thumb?: string | null;
  location: string;
  actions: DetailsActions;
  busy: boolean;
  offline: boolean;
  onClose: () => void;
  onVersion: (version: FileVersion) => void;
  onRestored: (revisionUid: string) => void;
  onNote: (text: string) => void;
  /** Reads the file into the stage, as split view does; otherwise its picture or icon stands there. */
  showFile?: boolean;
  /** The edit of this file made with no network, while it waits to upload. */
  pending?: PendingEdit;
  onDiscardPending?: () => void;
  onRetryPending?: () => void;
  /** Opens a Proton Docs or Sheets file in Proton's web app. */
  onOpenInBrowser?: () => void;
}) {
  const itemCount = useFolderCount(entry);
  const web = entry.kind === "file" && paneReadOf(previewKindOf(entry)) === "web";
  const shows = !web && showFile && entry.kind === "file" && (entry.isMedia || previewKindOf(entry) !== null);
  const picture = !shows && thumb ? thumb : null;
  return (
    <div className="mfp-split-body">
      <div className={`mfp-stage${shows || picture || web ? "" : " icon"}`}>
        {web ? (
          <PaneWebFile entry={entry} t={t} onOpenInBrowser={onOpenInBrowser} />
        ) : shows ? (
          <MyFilesPanePreview entry={entry} thumb={thumb} t={t} onDownload={actions.onDownload} play={false} />
        ) : picture ? (
          <div className="mfp-media">
            <img src={picture} alt={entry.name} draggable={false} />
          </div>
        ) : (
          <EntryIcon entry={entry} size={72} />
        )}
      </div>
      {pending && (
        <div className={`mfp-pending${pending.state === "failed" ? " failed" : ""}`} role="status">
          <CloudUploadIcon size={18} />
          <span className="mfp-pending-text">
            {t(pending.state === "failed" ? "myFilesView.pendingFailed" : pending.state === "uploading" ? "myFilesView.pendingUploading" : "myFilesView.pendingUpload")}
          </span>
          {pending.state === "failed" && onRetryPending && (
            <button className="mfv-btn" disabled={busy} onClick={onRetryPending}>
              <span>{t("myFilesView.retry")}</span>
            </button>
          )}
          {onDiscardPending && (
            <button className="mfv-btn" disabled={busy} onClick={onDiscardPending}>
              <span>{t("myFilesView.pendingDiscard")}</span>
            </button>
          )}
        </div>
      )}
      <MyFilesDetailsPane
        key={entry.uid}
      t={t}
      tn={tn}
      entry={entry}
      thumb={thumb}
      location={location}
      itemCount={itemCount}
      versions={
        entry.kind === "file" && hasContent(entry) && itemRights(entry).place ? (
          <VersionList key={`${entry.uid}:${entry.revisionUid ?? ""}`} entry={entry} onOpen={onVersion} onRestored={onRestored} onNote={onNote} />
        ) : undefined
      }
      actions={actions}
      busy={busy}
      offline={offline}
      bare
      onClose={onClose}
    />
    </div>
  );
}
