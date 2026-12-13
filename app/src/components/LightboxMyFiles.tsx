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

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ViewerShell, type ViewerItem, type ViewerList, type ViewerStage } from "./ViewerShell";
import { ContextMenu, type MenuAction } from "./ContextMenu";
import { Confirm } from "./Confirm";
import { DetailsSection } from "./DetailsSections";
import { ContentCopyIcon, DownloadIcon, PencilIcon, SwapHorizIcon, TrashIcon } from "./icons";
import { PhotoEditor } from "./PhotoEditor";
import { VideoEditor } from "./VideoEditor";
import { myFilesApi, type FileVersion } from "../lib/myFilesApi";
import { myFilesChoices, type EditDone, type SaveMode } from "../lib/editSave";
import { VersionList } from "./VersionHistory";
import { fileTypeLabel, fromBase64 } from "../lib/filePreview";
import { errorKey, isVideoEntry, itemRights, playableBlobType, photoEditable, viewingOf, type MyFilesEntry, type MyFilesViewerAction } from "../lib/myFiles";
import { fetchOriginal, releaseOriginal } from "../lib/originalStore";
import { useProgressiveImage } from "../hooks/useProgressiveImage";
import { formatBytes, formatDate } from "../lib/format";
import { useT, useTn } from "../lib/i18n";
import { isWindows } from "../lib/platform";
import { videoConvertUrl, videoStreamUrl } from "../lib/thumbStore";
import {
  afterPlaying,
  afterTrouble,
  convertedUrl,
  firstStep,
  isConverted,
  isFormatError,
  nativeMayPlay,
  playsHevc,
  seekTo,
  type Playing,
} from "../lib/videoPlayback";
import { copyQuery, needsCopy, sameCopy, type CopyTracks } from "../lib/videoTracks";
import { driveTracksSource, stageTracks, useTrackCopy, useVideoLength } from "../lib/videoTrackSources";

/** The viewer's My files mode: the folder's photos and videos, and the My files actions on them. */
export type MyFilesSource = {
  /** The photos and videos of the folder, in the order the page shows them. */
  items: MyFilesEntry[];
  /** Every file of the folder, where a video's subtitle files are found. */
  siblings?: MyFilesEntry[];
  index: number;
  thumbs: Record<string, string>;
  /** Items whose small picture was asked for and does not exist. */
  missing: ReadonlySet<string>;
  /** Asks for the small pictures of these items, for the strip. */
  wantThumbs: (uids: string[]) => void;
  onIndex: (i: number) => void;
  onClose: () => void;
  onDownload: (entry: MyFilesEntry) => void;
  /** Rejects with the refusal, so the name being typed stays. */
  onRename: (entry: MyFilesEntry, name: string) => Promise<void>;
  /** Whether it went to the Drive trash. */
  onTrash: (entry: MyFilesEntry) => Promise<boolean>;
  /** Closes the viewer and opens the Copy or Move to Photos dialog for it. */
  onToPhotos: (entry: MyFilesEntry, move: boolean) => void;
  /** An older version shown in place of the current one, read only; null for the current one. */
  version?: FileVersion | null;
  onVersion: (entry: MyFilesEntry, version: FileVersion | null) => void;
  /** An older version was made the current one. */
  onRestored: (entry: MyFilesEntry, revisionUid: string) => void;
  /** A photo's edit saved over it as its next revision, or kept here to upload (`pending`). */
  onEdited: (entry: MyFilesEntry, saved: { revisionUid: string; size: number; modifiedMs: number; pending?: true }) => void;
  /** No network: only a file kept offline can be edited, into the queue. */
  offline?: boolean;
  /** New files were saved beside the one shown, as a video's edits may be. */
  onAdded: () => void;
};

/** As long as in the Photos viewer: a photo passed through on the arrow keys never asks for its original. */
const SETTLE_MS = 250;
const STREAM_RETRIES = 2;
/** A strip tile whose picture is still on its way. */
const STRIP_PLACEHOLDER = <span className="g-skel lbx-strip-skel" />;

const canPlayType = (type: string) => document.createElement("video").canPlayType(type);

type LetIn = { uid: string; durationS: number } | { uid: string; refused: true };

/** Every call made here is a My files one: a My files uid never reaches the Photos library. */
export function LightboxMyFiles({ myFile }: { myFile: MyFilesSource }) {
  const t = useT();
  const tn = useTn();
  const { items, index, thumbs, missing, wantThumbs, onIndex, onClose } = myFile;
  const entry = items[index];
  const uid = entry?.uid ?? "";
  const viewing = entry ? viewingOf(entry) : null;
  const isVideo = viewing?.kind === "video";

  const [previews, setPreviews] = useState<Record<string, string | null>>({});
  const [original, setOriginal] = useState<{ uid: string; url: string | null } | null>(null);
  const [letIn, setLetIn] = useState<LetIn | null>(null);
  const [play, setPlay] = useState<Playing & { uid: string }>({ uid: "", step: "native", startS: 0, playedS: null });
  const [again, setAgain] = useState<{ uid: string; n: number }>({ uid: "", n: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const version = myFile.version ?? null;
  /** The older version shown, as a picture or video the page can play from memory. */
  const [versionShown, setVersionShown] = useState<{ key: string; url: string | null; error?: string } | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!note) return;
    const gone = setTimeout(() => setNote(""), 4000);
    return () => clearTimeout(gone);
  }, [note]);
  const [edits, setEdits] = useState(0);
  const trackCopy = useTrackCopy(uid);
  const [resumeAt, setResumeAt] = useState<{ uid: string; at: number } | null>(null);
  const convertingRef = useRef(false);
  const siblings = myFile.siblings;
  const tracksSource = useMemo(
    () => (isVideo && entry ? driveTracksSource(uid, entry.name, entry.mediaType ?? "", () => !convertingRef.current, siblings) : null),
    [isVideo, uid, entry?.name, entry?.mediaType, siblings],
  );
  const suppressCloseUntil = useRef(0);
  /** The revision of the bytes the photo editor opened, which its save is checked against. */
  const editBase = useRef<string | null>(null);

  useEffect(() => {
    setError("");
    setConfirming(false);
    setEditing(false);
    editBase.current = null;
  }, [uid]);

  useEffect(() => {
    if (!uid || uid in previews) return;
    const stop = new AbortController();
    myFilesApi
      .preview(uid, stop.signal)
      .then((url) => setPreviews((before) => ({ ...before, [uid]: url })))
      .catch(() => {
        if (!stop.signal.aborted) setPreviews((before) => ({ ...before, [uid]: null }));
      });
    return () => stop.abort();
  }, [uid, previews]);

  // The full-size photo once it has been on screen a moment, let go of as soon as the viewer leaves it.
  useEffect(() => {
    if (!uid || viewing?.kind !== "image") return;
    let cancelled = false;
    const settle = setTimeout(() => {
      void fetchOriginal(uid, () => cancelled, viewing.letIn).then((url) => {
        if (!cancelled) setOriginal({ uid, url });
      });
    }, SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(settle);
      releaseOriginal(uid);
    };
  }, [uid, viewing?.kind, viewing?.letIn, edits]);

  useEffect(() => {
    if (!version || !entry) return;
    const key = `${uid}@${version.uid}`;
    const stop = new AbortController();
    let url: string | null = null;
    setVersionShown({ key, url: null });
    myFilesApi
      .versionContent(uid, version.uid, "image", undefined, stop.signal)
      .then((content) => {
        if (stop.signal.aborted) return;
        const type = playableBlobType(entry);
        if (!type) {
          setVersionShown({ key, url: null, error: "myFilesView.noPreview" });
          return;
        }
        url = URL.createObjectURL(new Blob([fromBase64(content.base64) as Uint8Array<ArrayBuffer>], { type }));
        setVersionShown({ key, url });
      })
      .catch((e) => {
        if (!stop.signal.aborted) setVersionShown({ key, url: null, error: errorKey(e) });
      });
    return () => {
      stop.abort();
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, version?.uid]);

  // The server is handed the video's uid only once the sidecar has let it in: asked before, it would look for it in Photos.
  useEffect(() => {
    if (!isVideo) return;
    const stop = new AbortController();
    myFilesApi
      .video(uid, stop.signal)
      .then(({ durationMs }) => setLetIn({ uid, durationS: (durationMs ?? 0) / 1000 }))
      .catch(() => {
        if (!stop.signal.aborted) setLetIn({ uid, refused: true });
      });
    return () => stop.abort();
  }, [uid, isVideo, edits]);

  const known = uid in previews;
  const stillSrc = useProgressiveImage(uid, [
    thumbs[uid],
    previews[uid] ?? null,
    original?.uid === uid ? original.url : null,
  ]);

  // ---- The strip ----
  const thumbsNow = useRef(thumbs);
  thumbsNow.current = thumbs;
  const watching = useRef(new Map<string, Set<(url: string | null) => void>>());
  useEffect(() => {
    for (const [key, listeners] of watching.current) {
      const url = thumbs[key];
      if (url) listeners.forEach((cb) => cb(url));
    }
  }, [thumbs]);
  const thumb = useCallback(
    (key: string, cb: (url: string | null) => void) => {
      const url = thumbsNow.current[key];
      if (url) cb(url);
      else wantThumbs([key]);
      const listeners = watching.current.get(key) ?? new Set();
      listeners.add(cb);
      watching.current.set(key, listeners);
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0) watching.current.delete(key);
      };
    },
    [wantThumbs],
  );
  const at = useCallback(
    (i: number): ViewerItem | undefined => {
      const item = items[i];
      if (!item) return undefined;
      const waiting = !thumbs[item.uid] && !missing.has(item.uid);
      return { key: item.uid, name: item.name, size: item.size ?? null, video: isVideoEntry(item), icon: waiting ? STRIP_PLACEHOLDER : undefined };
    },
    [items, thumbs, missing],
  );
  // A tile rested on reads the preview the viewer opens with, which it keeps for the session as it does the rest.
  const previewAsked = useRef(new Set<string>());
  const prefetch = useCallback(
    (i: number) => {
      const near = items[i]?.uid;
      if (!near || previewAsked.current.has(near)) return;
      previewAsked.current.add(near);
      void myFilesApi
        .preview(near)
        .then((url) => setPreviews((before) => (near in before ? before : { ...before, [near]: url })))
        .catch(() => previewAsked.current.delete(near));
    },
    [items],
  );
  const list = useMemo<ViewerList | null>(
    () => (items.length > 1 ? { count: items.length, index, at, thumb, go: onIndex, prefetch } : null),
    [items.length, index, at, thumb, onIndex, prefetch],
  );
  const letInLength = letIn?.uid === uid && "durationS" in letIn ? letIn : null;
  const durationS = useVideoLength(uid, letInLength?.durationS ?? 0, !!letInLength);

  if (!entry || !viewing) return null;

  // ---- The video ----
  const stream = videoStreamUrl(uid);
  // A chosen sound track or drawn-in subtitle plays from a copy, on Linux too.
  const copiesTracks = needsCopy(trackCopy.tracks);
  const convertBase = (isWindows || copiesTracks) && isVideo ? videoConvertUrl(uid) : null;
  const playNow: Playing =
    play.uid === uid ? play : { step: firstStep(nativeMayPlay(entry.mediaType ?? "", canPlayType), !!convertBase), startS: 0, playedS: null };
  const allowed = letIn?.uid === uid ? letIn : null;
  const videoFailed = !stream || playNow.step === "failed" || (!!allowed && "refused" in allowed);
  const converting = !!convertBase && isConverted(playNow.step);
  convertingRef.current = converting;
  const afterTracks = (copied: boolean, atS: number) => {
    if (copied || (isWindows && !nativeMayPlay(entry.mediaType ?? "", canPlayType))) {
      setPlay({ uid, step: playNow.step === "encoded" ? "encoded" : "converted", startS: atS, playedS: null });
    } else {
      setPlay({ uid, step: "native", startS: 0, playedS: null });
      setResumeAt({ uid, at: atS });
    }
  };
  const playTracks = (next: CopyTracks, atS: number) => {
    const was = trackCopy.tracks;
    if (sameCopy(was, next)) return;
    trackCopy.set(next);
    afterTracks(needsCopy(next), atS);
  };
  const playDown = (atS = 0) => {
    const next = afterTrouble(playNow, atS, !!convertBase);
    if (next.step === "failed" && copiesTracks) {
      trackCopy.fail();
      setError(t("viewer.trackFailed"));
      afterTracks(false, playNow.startS + (Number.isFinite(atS) && atS > 0 ? atS : 0));
      return;
    }
    setPlay({ uid, ...next });
  };
  const tries = again.uid === uid ? again.n : 0;

  const shownVersion = version && versionShown?.key === `${uid}@${version.uid}` ? versionShown : null;
  const versionStage: ViewerStage | null = !version
    ? null
    : shownVersion?.error
      ? { kind: "message", text: t(shownVersion.error) }
      : !shownVersion?.url
        ? { kind: "image", loading: true }
        : isVideo
          ? { kind: "video", url: shownVersion.url, poster: undefined, note: t("viewer.videoError") }
          : { kind: "image", src: shownVersion.url };
  const stage: ViewerStage = versionStage ?? (isVideo
    ? {
        kind: "video",
        url:
          videoFailed || !allowed
            ? null
            : converting && convertBase
              ? convertedUrl(convertBase, playNow.step, playNow.startS, playsHevc(canPlayType), copyQuery(trackCopy.tracks))
              : tries > 0 || edits > 0
                ? `${stream}?again=${tries}&edit=${edits}`
                : stream,
        poster: stillSrc,
        startAt: !converting && resumeAt?.uid === uid ? resumeAt.at : undefined,
        tracks: editing ? undefined : stageTracks(tracksSource, trackCopy.failures, playTracks),
        timeline: converting
          ? { offsetS: playNow.startS, durationS, seek: (s: number) => setPlay({ uid, ...seekTo(playNow, s, durationS) }) }
          : undefined,
        note: videoFailed ? t("viewer.videoError") : t("viewer.videoLoading"),
      }
    : known && !stillSrc
      ? { kind: "message", text: t("myFilesView.noPreview") }
      : { kind: "image", src: stillSrc, loading: !known });

  // ---- The actions ----
  const shown = entry;
  async function rename(name: string) {
    setBusy(true);
    setError("");
    try {
      await myFile.onRename(shown, name);
    } catch (e) {
      setError(t(errorKey(e)));
      throw e;
    } finally {
      setBusy(false);
    }
  }
  async function trash() {
    setConfirming(false);
    setBusy(true);
    setError("");
    const ok = await myFile.onTrash(shown).catch(() => false);
    setBusy(false);
    if (!ok) setError(tn("myFilesView.trashFailed", 1));
  }

  const offered: Record<Exclude<MyFilesViewerAction, "rename">, { label: string; icon: (size?: number) => ReactNode; danger?: boolean; run: () => void }> = {
    toPhotos: { label: t("myFilesView.copyToPhotos"), icon: (s) => <ContentCopyIcon size={s} />, run: () => myFile.onToPhotos(shown, false) },
    moveToPhotos: { label: t("myFilesView.moveToPhotos"), icon: (s) => <SwapHorizIcon size={s} />, run: () => myFile.onToPhotos(shown, true) },
    download: { label: t("selection.download"), icon: (s) => <DownloadIcon size={s} />, run: () => myFile.onDownload(shown) },
    trash: { label: t("selection.trash"), icon: (s) => <TrashIcon size={s} />, danger: true, run: () => setConfirming(true) },
  };
  const rights = itemRights(entry);
  // A video edit may land as a new file beside the video, so it needs the video's folder too.
  const canEdit =
    !version &&
    !!entry.revisionUid &&
    ((viewing.kind === "video" && rights.place) || (viewing.kind === "image" && rights.content && photoEditable(entry.name)));
  const editBlocked = !!myFile.offline && !entry.offline;
  /** Replacing the original is the file's next version, which Drive keeps with the earlier one; a copy is a new file beside it. */
  async function saveEdit(base64: string, mode: SaveMode): Promise<EditDone> {
    const base = editBase.current ?? shown.revisionUid ?? "";
    if (mode === "copy") {
      const copy = await myFilesApi.saveEditedPhotoCopy(shown.uid, base64, base);
      return { result: copy.uid, outcome: { mode: "copy" } };
    }
    const saved = await myFilesApi.saveEditedPhoto(shown.uid, base64, base);
    if (!saved.pending) editBase.current = saved.revisionUid;
    myFile.onEdited(shown, saved);
    return { result: saved.revisionUid, outcome: { mode: "replace" } };
  }
  function edited() {
    setEditing(false);
    setPlay({ uid: "", step: "native", startS: 0, playedS: null });
    setPreviews(({ [shown.uid]: _old, ...rest }) => rest);
    setOriginal(null);
    setEdits((n) => n + 1);
  }

  const actions = viewing.actions.filter((a): a is Exclude<MyFilesViewerAction, "rename"> => a !== "rename");
  const onBar = actions.filter((a) => a !== "moveToPhotos");
  const menuActions: MenuAction[] = actions.map((a, i) => ({
    key: a,
    label: offered[a].label,
    icon: offered[a].icon(),
    danger: offered[a].danger,
    separator: a === "trash" && i > 0,
    disabled: busy,
    onSelect: offered[a].run,
  }));

  return (
    <ViewerShell
      itemKey={uid}
      name={entry.name}
      fileSize={entry.size ?? null}
      stage={stage}
      error={error}
      busy={busy}
      hasPrev={index > 0}
      hasNext={index < items.length - 1}
      onPrev={() => onIndex(index - 1)}
      onNext={() => onIndex(index + 1)}
      list={list}
      onClose={() => {
        if (Date.now() < suppressCloseUntil.current) return;
        onClose();
      }}
      onRename={viewing.actions.includes("rename") ? rename : undefined}
      onKey={(e) => {
        if (e.key === "Delete" && viewing.actions.includes("trash")) setConfirming(true);
      }}
      onContextMenu={(e) => setMenuAt({ x: e.clientX, y: e.clientY })}
      onVideoError={(atS, code) => {
        if (!converting && !isFormatError(code) && tries < STREAM_RETRIES) setAgain({ uid, n: tries + 1 });
        else playDown(atS);
      }}
      onVideoNoPicture={convertBase ? () => playDown() : undefined}
      onVideoPlaying={() => {
        setPlay({ uid, ...afterPlaying(playNow) });
        setResumeAt(null);
      }}
      toolbar={[
        canEdit && (
          <button
            key="edit"
            className="lbx-tbtn"
            disabled={busy || editBlocked}
            onClick={() => setEditing(true)}
            title={editBlocked ? t("offlineMode.unavailable") : t("editor.edit")}
          >
            <PencilIcon size={15} />
            {t("editor.edit")}
          </button>
        ),
        ...onBar.map((a) => (
        <button
          key={a}
          className={`lbx-ibtn${offered[a].danger ? " danger" : ""}`}
          disabled={busy}
          onClick={offered[a].run}
          title={a === "trash" ? `${offered[a].label} (Del)` : offered[a].label}
          aria-label={offered[a].label}
        >
          {offered[a].icon(17)}
        </button>
        )),
      ]}
      menuItems={menuActions.filter((a) => !onBar.includes(a.key as (typeof onBar)[number]))}
      details={
        <DetailsSection id="file" title={t("details.file")}>
          <dl>
            <dt>{t("viewer.name")}</dt>
            <dd>{entry.name || "\u2014"}</dd>
            <dt>{t("viewer.type")}</dt>
            <dd>{fileTypeLabel(entry, t)}</dd>
            <dt>{t("viewer.modified")}</dt>
            <dd>{formatDate(entry.modifiedMs ?? null)}</dd>
            <dt>{t("viewer.size")}</dt>
            <dd>{formatBytes(entry.size ?? null)}</dd>
          </dl>
        </DetailsSection>
      }
      detailsExtra={
        !rights.place ? undefined : (
          <DetailsSection id="versions" title={t("versions.title")}>
            <VersionList
              entry={entry}
              onOpen={(v) => myFile.onVersion(entry, v)}
              onRestored={(revisionUid) => myFile.onRestored(entry, revisionUid)}
              onNote={setNote}
            />
          </DetailsSection>
        )
      }
    >
      {menuAt && (
        <ContextMenu
          x={menuAt.x}
          y={menuAt.y}
          actions={menuActions}
          onClose={() => {
            suppressCloseUntil.current = Date.now() + 350;
            setMenuAt(null);
          }}
        />
      )}
      {confirming && (
        <Confirm
          title={t("myFilesView.trashTitle")}
          message={tn("myFilesView.trashMessage", 1)}
          confirmLabel={t("selection.trash")}
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => void trash()}
        />
      )}
      {error ? null : version ? (
        <div className="lbx-notice vh-banner" onClick={(e) => e.stopPropagation()}>
          <span>{t("versions.banner", { date: formatDate(version.createdMs) })}</span>
          <button className="mfv-link" onClick={() => myFile.onVersion(entry, null)}>
            {t("versions.backToCurrent")}
          </button>
        </div>
      ) : (
        note && (
          <div className="lbx-notice" onClick={(e) => e.stopPropagation()}>
            {note}
          </div>
        )
      )}
      {editing && !isVideo && (
        <PhotoEditor
          sourceKey={`${uid}:${entry.revisionUid ?? ""}`}
          loadSource={() =>
            myFilesApi.editorSource(uid).then((source) => {
              editBase.current = source.revisionUid ?? entry.revisionUid ?? null;
              return source;
            })
          }
          choices={myFilesChoices(rights, !!myFile.offline)}
          saveEdit={(base64, _src, _options, mode) => saveEdit(base64, mode)}
          onClose={() => setEditing(false)}
          onSaved={(_result, outcome) => {
            if (outcome.mode === "copy") myFile.onAdded();
            edited();
          }}
        />
      )}
      {editing && isVideo && (
        <VideoEditor
          source={{ kind: "myFiles", uid, name: entry.name, replace: rights.content }}
          onRevision={(saved) => {
            if (saved.revisionUid)
              myFile.onEdited(shown, {
                revisionUid: saved.revisionUid,
                size: saved.size,
                modifiedMs: saved.modifiedMs,
                ...(saved.pending ? { pending: true as const } : {}),
              });
          }}
          onClose={() => setEditing(false)}
          onSaved={() => {
            myFile.onAdded();
            edited();
          }}
        />
      )}
    </ViewerShell>
  );
}
