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

import { useCallback, useEffect, useMemo, useState } from "react";
import { copyQuery, needsCopy, sameCopy, type CopyTracks } from "../lib/videoTracks";
import { localTracksSource, stageTracks, useTrackCopy } from "../lib/videoTrackSources";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { forgetThumbnail, useFolderMedia } from "../hooks/useFolderMedia";
import { useUploads } from "../hooks/useUploads";
import { formatBytes, formatDate, dimensionsOf } from "../lib/format";
import { rpc } from "../lib/rpc";
import { isRawPhoto } from "../lib/cloudEditor";
import type { ClipPayload } from "../lib/motion";
import {
  baseName,
  canUpload,
  classifyFailure,
  decodePreview,
  deleteLocalFile,
  deletePrompt,
  isMissingCodec,
  localEditorSource,
  localFileInfo,
  localFileUrl,
  localVideoConvert,
  looksLikeVideo,
  needsDecode,
  renameLocalFile,
  copyFormatFor,
  saveLocalEdit,
  toMillis,
  type LocalFileInfo,
  type OpenFailure,
} from "../lib/localFile";
import { SAVE_WARN_MS, localPhotoPlan, localReplaceable, saveChoices, saveLocal, savedMessage, type SaveOutcome } from "../lib/editSave";
import { Confirm } from "./Confirm";
import { MotionClip } from "./MotionClip";
import { PhotoEditor } from "./PhotoEditor";
import { VideoEditor } from "./VideoEditor";
import { ViewerShell, type ViewerStage } from "./ViewerShell";
import { PencilIcon, TrashIcon, UploadArrowIcon } from "./icons";
import { useClearAfter } from "../hooks/useClearAfter";
import { useT } from "../lib/i18n";
import { isMac, isWindows } from "../lib/platform";
import {
  NATIVE,
  afterPlaying,
  afterTrouble,
  convertedUrl,
  firstStep,
  isConverted,
  nativeMayPlay,
  playsHevc,
  seekTo,
  type Playing,
} from "../lib/videoPlayback";

const APP_TITLE = "Photos for Proton";

type Props = {
  /** The file to show. Changing it swaps the viewer over to the new one. */
  path: string;
  /**
   * Which delivery this path arrived on. The viewer can be stepped along to another file
   * in the same folder, so the same path arriving a second time is a request to come back
   * to it, not the nothing that comparing the two strings would make it.
   */
  delivery?: number;
  onClose: () => void;
  /** Bring up the app, where signing in is possible. */
  onSignIn: () => void;
  /** A rename moves the file, so the caller has to follow it to the new path. */
  onRetarget: (path: string) => void;
};

/** What the engine makes of a URL, which is the only reliable way to ask. */
function engineCanDraw(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = new Image();
    probe.addEventListener("load", () => resolve(true), { once: true });
    probe.addEventListener("error", () => resolve(false), { once: true });
    probe.src = url;
  });
}

/** Something about the file itself the viewer has to say instead of drawing it. */
type MediaProblem = "nocodec" | "failed" | "videoUnsupported";

const canPlayType = (type: string) => document.createElement("video").canPlayType(type);

/**
 * The viewer for a file on this machine.
 *
 * It shares the whole shell with the cloud viewer and differs in exactly two
 * places: one action instead of seven, and details read off the file rather
 * than fetched from the SDK. That second difference is the point of it, because
 * it is what lets this open with nobody signed in.
 */
export function LocalViewer({ path, delivery = 0, onClose, onSignIn, onRetarget }: Props) {
  const t = useT();
  // The live path, which a rename moves. Seeded from the prop and pushed back up
  // to it, so the two never disagree about which file is on screen.
  const [current, setCurrent] = useState(path);
  const [info, setInfo] = useState<LocalFileInfo | null>(null);
  const [infoFor, setInfoFor] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ kind: OpenFailure; reason: string } | null>(null);
  const [src, setSrc] = useState<string | undefined>(undefined);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  // On Windows, a video the webview cannot play is played as a copy the app makes while it plays.
  const [play, setPlay] = useState<Playing & { path: string }>({ path, ...NATIVE });
  const [copy, setCopy] = useState<{ path: string; url: string; durationS: number } | null>(null);
  const [problem, setProblem] = useState<MediaProblem | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editingVideo, setEditingVideo] = useState(false);
  const [error, setError] = useState("");
  // What a save that did not go as asked says, and how many times an edit took this file's own place.
  const [saveWarn, setSaveWarn] = useState("");
  const [rewritten, setRewritten] = useState(0);
  // Whether an upload has been asked for at all, so a record left over from
  // earlier in the session is not reported as this file's own result.
  const [sent, setSent] = useState(false);
  const [signInDismissed, setSignInDismissed] = useState(false);

  useEffect(() => {
    setCurrent(path);
    // `delivery` and not only `path`: opening the file this window was launched with a
    // second time has to bring it back, even after the folder has been stepped through.
  }, [path, delivery]);

  // Nothing here refreshes a grid: this viewer has none behind it.
  const onUploadFinished = useCallback(() => {}, []);
  const uploads = useUploads(onUploadFinished);

  // A window opened over one file still has the rest of its folder to step through, and
  // this is where that list comes from. Stepping stays inside this component: the path
  // the caller opened is not disturbed, so a rename still reports back to it as before.
  const folder = useFolderMedia(current, setCurrent, rewritten);

  const name = info?.name ?? baseName(current);
  // The extension answers immediately, so the stage starts on the right branch
  // without waiting for the host; the real media type settles it once it lands.
  const isVideo = info ? info.mime.startsWith("video/") : looksLikeVideo(current);
  const playNow = play.path === current ? play : { path: current, ...NATIVE };
  // A chosen sound track or drawn-in subtitle plays from a copy, on Linux too.
  const trackCopy = useTrackCopy(current);
  const copiesTracks = needsCopy(trackCopy.tracks);
  const converting = (isWindows || copiesTracks) && isVideo && isConverted(playNow.step);
  const [resumeAt, setResumeAt] = useState<{ path: string; at: number } | null>(null);
  const tracksSource = useMemo(() => (isVideo ? localTracksSource(current, name) : null), [isVideo, current, name]);

  // A type the webview says it cannot play goes to the copy as soon as the host names it; the
  // details of the file stepped away from are not this one's.
  const mime = infoFor === current ? (info?.mime ?? "") : "";
  useEffect(() => {
    if (!isWindows || !mime.startsWith("video/")) return;
    if (firstStep(nativeMayPlay(mime, canPlayType), true) === "native") return;
    setPlay((p) => (p.path !== current || p.step === "native" ? { path: current, step: "converted", startS: 0, playedS: null } : p));
  }, [current, mime]);

  useEffect(() => {
    if (!converting || copy?.path === current) return;
    let cancelled = false;
    localVideoConvert(current)
      .then((made) => {
        if (!cancelled) setCopy({ path: current, ...made });
      })
      .catch(() => {
        if (cancelled) return;
        setPlay({ path: current, step: "failed", startS: 0, playedS: null });
        setProblem("videoUnsupported");
      });
    return () => {
      cancelled = true;
    };
  }, [current, converting, copy?.path]);

  /** The next step down the ladder for the video on screen; the message once none is left. */
  function afterTracks(copied: boolean, atS: number) {
    if (copied || (isWindows && !nativeMayPlay(mime, canPlayType))) {
      setPlay({ path: current, step: playNow.step === "encoded" ? "encoded" : "converted", startS: atS, playedS: null });
    } else {
      setPlay({ path: current, ...NATIVE });
      setResumeAt({ path: current, at: atS });
    }
  }

  function playTracks(next: CopyTracks, atS: number) {
    const was = trackCopy.tracks;
    if (sameCopy(was, next)) return;
    trackCopy.set(next);
    afterTracks(needsCopy(next), atS);
  }

  function playDown(atS = 0) {
    const next = afterTrouble(playNow, atS, isWindows || copiesTracks);
    if (next.step === "failed" && copiesTracks) {
      trackCopy.fail();
      setError(t("viewer.trackFailed"));
      afterTracks(false, playNow.startS + (Number.isFinite(atS) && atS > 0 ? atS : 0));
      return;
    }
    setPlay({ path: current, ...next });
    if (next.step === "failed") {
      setVideoUrl(null);
      setProblem("videoUnsupported");
    }
  }

  // The taskbar and Alt+Tab name the file being viewed, so a window opened from
  // Explorer says what it holds before it is even focused.
  useEffect(() => {
    const win = getCurrentWindow();
    void win.setTitle(`${name} - ${APP_TITLE}`).catch(() => {});
    return () => {
      void win.setTitle(APP_TITLE).catch(() => {});
    };
  }, [name]);

  useEffect(() => {
    setSent(false);
    setSignInDismissed(false);
  }, [current]);

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setFailure(null);
    setError("");
    (async () => {
      try {
        const meta = await localFileInfo(current);
        if (!cancelled) {
          setInfo(meta);
          setInfoFor(current);
        }
      } catch (e) {
        if (!cancelled) setFailure({ kind: classifyFailure(e), reason: String(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [current, rewritten]);

  useEffect(() => {
    let cancelled = false;
    setSrc(undefined);
    setVideoUrl(null);
    setProblem(null);
    setLoading(true);
    setPlay((p) => (p.path === current ? p : { path: current, ...NATIVE }));

    (async () => {
      let url: string;
      try {
        const at = await localFileUrl(current);
        // The same path holds new bytes after an edit took its place, so the webview must not reuse what it drew.
        url = rewritten > 0 ? `${at}?v=${rewritten}` : at;
      } catch (e) {
        if (!cancelled) {
          setFailure({ kind: classifyFailure(e), reason: String(e) });
          setLoading(false);
        }
        return;
      }
      if (cancelled) return;

      // A video plays from the file itself. The base64 route the cloud viewer
      // uses exists only because those bytes live in the sidecar.
      if (isVideo) {
        setVideoUrl(url);
        setLoading(false);
        return;
      }

      // A format the engine draws itself paints straight from the file, and the
      // probe that follows is only the safety net for one whose extension lied.
      if (!needsDecode(current)) {
        setSrc(url);
        setLoading(false);
        if (await engineCanDraw(url)) return;
        if (cancelled) return;
        setSrc(undefined);
        setLoading(true);
      }

      try {
        const decoded = await decodePreview(current);
        if (!cancelled) {
          setSrc(decoded);
          setLoading(false);
        }
      } catch (e) {
        if (cancelled) return;
        setLoading(false);
        setProblem(isMissingCodec(e) ? "nocodec" : "failed");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [current, isVideo, rewritten]);

  // The clip inside a motion photo, or the movie a Live Photo was exported beside. Asked for
  // up front, because a file with none must not offer a play control at all.
  const [clip, setClip] = useState<{ path: string; clip: ClipPayload } | null>(null);
  useEffect(() => {
    setClip(null);
    if (isVideo) return;
    let cancelled = false;
    void rpc<ClipPayload | null>("localMotionClip", { path: current }).then(
      (found) => {
        if (!cancelled && found) setClip({ path: current, clip: found });
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [current, isVideo]);

  // A drop anywhere on the window uploads too, and that deserves the same line
  // of feedback as the button does.
  useEffect(() => {
    if (uploads.running) setSent(true);
  }, [uploads.running]);

  /**
   * The queue's record of this file. Matching on the name rather than counting
   * is what keeps an earlier upload in the same session from being read as this
   * one's result; the last match is always the most recent.
   */
  const queued = useMemo(() => {
    const items = uploads.status.items;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].name === name) return items[i];
    }
    return null;
  }, [uploads.status, name]);

  // Uploading needs an account, and this viewer deliberately does not have one,
  // so the refusal becomes an offer to sign in rather than an error nobody can act on.
  const needsSignIn = /not signed in/i.test(uploads.error) && !signInDismissed;

  const uploadable = canUpload(current);

  const deleteAsk = deletePrompt(info?.canTrash, isWindows ? "windows" : isMac ? "mac" : "linux");

  function upload() {
    setSent(true);
    setSignInDismissed(false);
    void uploads.start([current]);
  }

  /**
   * Send the open file to the recycle bin (the trash on Linux and macOS), then move off it.
   *
   * Stepping to a neighbour rather than closing, because the viewer walks the folder
   * and clearing one file out of the way is a thing done mid-walk. Only the last file
   * in the folder closes it, since by then there is nothing left to be looking at.
   *
   * "cancelled" comes back when the shell warned that the file could not be recycled
   * and the answer was no. Nothing was deleted, so nothing moves and nothing is said. Where
   * no trash takes the file, the host leaves it where it is and says so.
   */
  async function remove() {
    setConfirmDelete(false);
    setBusy(true);
    setError("");
    try {
      await deleteLocalFile(current);
      if (folder.hasNext) folder.next();
      else if (folder.hasPrev) folder.prev();
      else onClose();
    } catch (e) {
      if (String(e).includes("cancelled")) return;
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Rethrows so the shell keeps the editor open on a name the file system refused. */
  async function rename(next: string) {
    setBusy(true);
    setError("");
    try {
      const moved = await renameLocalFile(current, next);
      setCurrent(moved);
      onRetarget(moved);
    } catch (e) {
      setError(String(e));
      throw e;
    } finally {
      setBusy(false);
    }
  }

  const problemText =
    problem === "nocodec"
      ? t(isWindows ? "local.noCodec" : "local.noCodecLinux")
      : problem === "videoUnsupported"
        ? t("local.videoUnsupported")
        : problem === "failed"
          ? // Not the same thing as a file that would not open: this one opened, and the
            // picture inside it is what the decoder could make nothing of.
            t("local.decodeFailed")
          : null;

  const failureText =
    failure?.kind === "missing"
      ? t("local.notFound")
      : failure?.kind === "unreadable"
        ? t("local.unreadable")
        : failure?.kind === "notMedia"
          ? t("local.notMedia")
          : t("local.openFailed");

  const stage: ViewerStage = failure
    ? {
        kind: "message",
        text: failureText,
        detail: failure.kind === "unknown" ? failure.reason : current,
      }
    : isVideo
      ? {
          kind: "video",
          url: editingVideo
            ? null
            : converting
              ? copy?.path === current
                ? convertedUrl(copy.url, playNow.step, playNow.startS, playsHevc(canPlayType), copyQuery(trackCopy.tracks))
                : null
              : playNow.step === "failed"
                ? null
                : videoUrl,
          startAt: !converting && resumeAt?.path === current ? resumeAt.at : undefined,
          tracks: editingVideo ? undefined : stageTracks(tracksSource, trackCopy.failures, playTracks),
          timeline:
            converting && copy?.path === current
              ? {
                  offsetS: playNow.startS,
                  durationS: copy.durationS,
                  seek: (s: number) => setPlay((p) => (p.path === current ? seekTo(p, s, copy.durationS) : p)),
                }
              : undefined,
          note: editingVideo ? null : (problemText ?? t("viewer.videoLoading")),
        }
      : problemText && !src
        ? { kind: "message", text: problemText }
        : { kind: "image", src, loading };

  // A photo is edited only once it has actually drawn: not a file that would not open, or one
  // still resolving.
  const isRaw = !isVideo && isRawPhoto(null, current);
  const canEditPhoto = !failure && !isVideo && (isRaw || (stage.kind === "image" && !!src));
  // A video opens the video editor, which reads the file itself.
  const canEditVideo = !failure && isVideo && !!info;
  const canEdit = canEditPhoto || canEditVideo;
  const rawNotice = t("editor.rawUnsupported");
  const clearRawNotice = useCallback(
    (shown: string) => setError((now) => (now === shown ? "" : now)),
    [],
  );
  useClearAfter(error === rawNotice ? error : "", clearRawNotice);
  const startEdit = () => {
    if (isRaw) setError(rawNotice);
    else if (isVideo) setEditingVideo(true);
    else setEditing(true);
  };

  const clearSaveWarn = useCallback(
    (shown: string) => setSaveWarn((now) => (now === shown ? "" : now)),
    [],
  );
  useClearAfter(saveWarn, clearSaveWarn, SAVE_WARN_MS);
  /** After a save: the viewer moves to the edit, or reloads a file the edit took the place of. */
  const afterSave = (next: string | null, outcome: SaveOutcome, media: "photo" | "video") => {
    const said = savedMessage(outcome, media);
    if (said.warn) setSaveWarn(t(said.key));
    if (!next) return;
    if (next === current) {
      forgetThumbnail(current);
      setRewritten((n) => n + 1);
      return;
    }
    setCurrent(next);
    onRetarget(next);
  };
  const replaceable = localReplaceable(info);
  const localSteps = { recycle: deleteLocalFile, rename: renameLocalFile };

  const shownError = error || saveWarn || (needsSignIn ? "" : uploads.error);
  const notice =
    !sent || needsSignIn
      ? null
      : queued?.status === "done"
        ? t("local.uploaded")
        : queued?.status === "skipped"
          ? t("local.uploadSkipped")
          : queued?.status === "failed"
            ? t("local.uploadFailed")
            : uploads.running || !queued
              ? t("local.uploading")
              : null;

  const uploadLabel = uploadable ? t("local.upload") : t("local.uploadUnsupported");
  const captureTime = toMillis(info?.captureTime);
  const dims = dimensionsOf(info ? { width: info.width, height: info.height } : null);

  return (
    <ViewerShell
      // The file on screen, not the one the window was opened with: stepping through the
      // folder has to reset the fit and drop a half-typed rename, exactly as arriving at
      // a new file from Explorer does.
      itemKey={current}
      textSource={{ path: current }}
      stageExtra={
        clip?.path === current ? (
          <MotionClip itemKey={current} kind={/\.hei[cf]$/i.test(current) ? "live" : "motion"} load={() => Promise.resolve(clip.clip)} />
        ) : undefined
      }
      name={name}
      stage={stage}
      error={shownError}
      busy={busy}
      list={folder.list}
      onRange={folder.onRange}
      hasPrev={folder.hasPrev}
      hasNext={folder.hasNext}
      onPrev={folder.prev}
      onNext={folder.next}
      onClose={onClose}
      // This viewer is the whole of its window, so there is no app title bar to move
      // it by or close it with: its own bar has to be both.
      ownsWindow
      onRename={info?.canRename === false ? undefined : rename}
      onVideoError={(at) => playDown(at)}
      onVideoNoPicture={isWindows || copiesTracks ? () => playDown() : undefined}
      onVideoPlaying={() => {
        setPlay((p) => (p.path === current ? afterPlaying(p) : p));
        setResumeAt(null);
      }}
      fileSize={info?.size ?? null}
      toolbar={
        // The reason this is unavailable is the whole point of the label, and the
        // button carrying it is disabled in exactly that case. The engine draws no
        // tooltip on a disabled control, so the title sits on a wrapper that is
        // never disabled and the button keeps its own accessible name.
        <>
          {canEdit && (
            <button
              className="lbx-tbtn"
              disabled={busy}
              onClick={startEdit}
              title={t("editor.edit")}
            >
              <PencilIcon size={15} />
              {t("editor.edit")}
            </button>
          )}
          <span className="lbx-ibtn-wrap" title={uploadLabel}>
            <button
              className="lbx-ibtn"
              disabled={busy || !uploadable}
              onClick={upload}
              aria-label={uploadLabel}
            >
              <UploadArrowIcon size={17} />
            </button>
          </span>
          <button
            className="lbx-ibtn"
            disabled={busy || !!failure}
            onClick={() => setConfirmDelete(true)}
            title={t("local.delete")}
            aria-label={t("local.delete")}
          >
            <TrashIcon size={17} />
          </button>
        </>
      }
      details={
        !info ? (
          <p className="lbx-dim">{failure ? failureText : t("common.loading")}</p>
        ) : (
          <dl>
            <dt>{t("viewer.name")}</dt>
            <dd>{info.name || "—"}</dd>
            <dt>{t("viewer.type")}</dt>
            <dd>{info.mime || "—"}</dd>
            {dims && (
              <>
                <dt>{t("viewer.dimensions")}</dt>
                <dd>{dims}</dd>
              </>
            )}
            {captureTime && (
              <>
                <dt>{t("viewer.taken")}</dt>
                <dd>{formatDate(captureTime)}</dd>
              </>
            )}
            {info.camera && (
              <>
                <dt>{t("local.camera")}</dt>
                <dd>{info.camera}</dd>
              </>
            )}
            <dt>{t("viewer.modified")}</dt>
            <dd>{formatDate(toMillis(info.modified))}</dd>
            <dt>{t("local.created")}</dt>
            <dd>{formatDate(toMillis(info.created))}</dd>
            <dt>{t("viewer.size")}</dt>
            <dd>{formatBytes(info.size)}</dd>
            <dt>{t("local.path")}</dt>
            <dd className="lbx-mono">{info.path}</dd>
          </dl>
        )
      }
    >
      {notice && !shownError && (
        <div className="lbx-notice" onClick={(e) => e.stopPropagation()}>
          {notice}
        </div>
      )}

      {needsSignIn && (
        <Confirm
          title={t("local.signInTitle")}
          message={t("local.signInBody")}
          confirmLabel={t("local.signInAction")}
          onCancel={() => setSignInDismissed(true)}
          // The app comes up in its own window and this one stays as it is, so the
          // dialog goes: it has been answered, and the file behind it is still here.
          onConfirm={() => {
            setSignInDismissed(true);
            onSignIn();
          }}
        />
      )}

      {confirmDelete && deleteAsk.kind === "confirm" && (
        <Confirm
          title={t("local.deleteTitle")}
          message={t(deleteAsk.messageKey, { name })}
          confirmLabel={t("local.delete")}
          danger
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void remove()}
        />
      )}

      {/* A file the trash cannot be reached for: said before anything is confirmed, and
          nothing is deleted. */}
      {confirmDelete && deleteAsk.kind === "outOfReach" && (
        <Confirm
          title={t(deleteAsk.titleKey)}
          message={t(deleteAsk.messageKey, { name })}
          confirmLabel={t("common.close")}
          noCancel
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => setConfirmDelete(false)}
        />
      )}

      {/* Over the whole viewer while it is up. Saving writes a new file beside the original,
          or puts it in the original's place, and the viewer follows it, exactly as a rename does. */}
      {editingVideo && (
        <VideoEditor
          source={{ kind: "local", path: current, picksPlace: info?.savesBeside === false, replace: replaceable }}
          onClose={() => setEditingVideo(false)}
          onSaved={(paths, outcome) => {
            setEditingVideo(false);
            afterSave(paths[0] ?? null, outcome, "video");
          }}
        />
      )}

      {editing && (
        <PhotoEditor
          sourceKey={current}
          loadSource={() => localEditorSource(current)}
          choices={saveChoices(replaceable)}
          saveFormats={["jpeg", "png", "webp"]}
          defaultFormat={copyFormatFor(current)}
          saveEdit={(base64, _src, options, mode) => {
            const plan = localPhotoPlan(current, mode, options.format, clip?.path === current);
            return saveLocal(localSteps, current, plan, () => saveLocalEdit(current, base64, plan.format, t("editor.saveCopyWhereLinux")));
          }}
          onClose={() => setEditing(false)}
          onSaved={(p, outcome) => {
            setEditing(false);
            afterSave(p, outcome, "photo");
          }}
        />
      )}
    </ViewerShell>
  );
}
