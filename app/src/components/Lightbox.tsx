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
import { invoke } from "@tauri-apps/api/core";
import { rpc } from "../lib/rpc";
import { afterStreamFailed, videoConvertUrl, videoStreamUrl } from "../lib/thumbStore";
import { cachedDuration } from "../lib/durations";
import { isWindows } from "../lib/platform";
import {
  NATIVE,
  afterPlaying,
  afterTrouble,
  convertedUrl,
  fitsWhole,
  isConverted,
  isFormatError,
  nativeMayPlay,
  playsHevc,
  seekTo,
  type Playing,
} from "../lib/videoPlayback";
import { knownName, learnNames, rememberName } from "../lib/photoNames";
import { needsCopy, copyQuery, sameCopy, type CopyTracks } from "../lib/videoTracks";
import { driveTracksSource, stageTracks, useTrackCopy, useVideoLength } from "../lib/videoTrackSources";
import { downloadPhotos, explorerMode } from "../lib/download";
import { pinOffline, unpinOffline } from "../lib/offline";
import { cachedPreview, dropPreview, loadPreview } from "../lib/previewStore";
import { fetchOriginal, originalUnavailable, releaseOriginal } from "../lib/originalStore";
import { useCloudMedia, type CloudItem } from "../hooks/useCloudMedia";
import { useProgressiveImage } from "../hooks/useProgressiveImage";
import { formatBytes, formatDate, dimensionsOf } from "../lib/format";
import { Confirm } from "./Confirm";
import { ShareDialog } from "./ShareDialog";
import { AlbumPicker } from "./AlbumDialogs";
import { PhotoAlbums, useAlbumList } from "./PhotoAlbums";
import type { Album } from "../views/Albums";
import { ContextMenu, type MenuAction } from "./ContextMenu";
import { ViewerShell, type ViewerStage } from "./ViewerShell";
import { LightboxMyFiles, type MyFilesSource } from "./LightboxMyFiles";
import {
  CalendarIcon,
  PlaceIcon,
  CompressIcon,
  GifIcon,
  CloudIcon,
  DownloadIcon,
  FolderOpenIcon,
  HeartIcon,
  InfoIcon,
  LibraryAddIcon,
  LibraryRemoveIcon,
  OfflinePinIcon,
  PencilIcon,
  ShareIcon,
  SlideshowIcon,
  TextIcon,
  TrashIcon,
  VisibilityIcon,
  VisibilityOffIcon,
  PrivacyTipIcon,
} from "./icons";
import { PhotoEditor } from "./PhotoEditor";
import { Slideshow } from "./Slideshow";
import { MotionClip } from "./MotionClip";
import { CameraSection, DetailsSection, PlaceSection, useFilePlace } from "./DetailsSections";
import { AdvancedRows, SignatureBanner } from "./NodeDetailsParts";
import { authorShown, signatureState, type AuthorCheck } from "../lib/nodeDetails";
import { fileTypeLabel, mediaTypeShown } from "../lib/filePreview";
import { motionKindOf, type ClipPayload } from "../lib/motion";
import { nodeDevice, nodePlace } from "../lib/cameraFacts";
import { VideoEditor } from "./VideoEditor";
import { DateEditPanel } from "./DateEditPanel";
import { PlaceEditPanel } from "./PlaceEditPanel";
import { MetaEditPanel, PhotoDescription, type MetaKind } from "./MetaEditPanel";
import { cloudEditorSource, isEditableImage, isRawPhoto, saveCloudEdit } from "../lib/cloudEditor";
import { SAVE_WARN_MS, saveChoices, savedMessage, type SaveOutcome } from "../lib/editSave";
import { TAG, withFavorite } from "../lib/tags";
import { offeredFor } from "../lib/hiddenActions";
import { useClearAfter } from "../hooks/useClearAfter";
import { useT, useTn } from "../lib/i18n";
import "../styles/Lightbox.css";

type Details = {
  uid: string;
  name: string;
  type: string;
  mediaType: string | null;
  captureTime: number | null;
  creationTime: number;
  modificationTime: number | null;
  size: number | null;
  storageSize: number | null;
  sha1: string | null;
  sha1Verified: boolean | null;
  extra: Record<string, unknown> | null;
  tags: number[];
  albumCount: number;
  /** The albums the photo is in; absent while only the offline copies can be read. */
  albumUids?: string[];
  isShared: boolean;
  isSharedPublicly: boolean;
  owner: string | null;
  /** The photo's signers and Easy Switch flag; absent while only the offline copies can be read. */
  keyAuthor?: AuthorCheck;
  nameAuthor?: AuthorCheck;
  contentAuthor?: AuthorCheck;
  imported?: boolean;
};

type Props = {
  uid: string;
  fallbackUrl: string | null;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onTrashed: (uid: string) => void;
  onRenamed: (uid: string, name: string) => void;
  /**
   * A saved edit created a new timeline photo, so the caller reloads to show it. `copy` is the
   * new photo's uid (the first one when several parts were saved), for the viewer to move to.
   */
  onEdited?: (copy?: string) => void;
  /** Whether the edit control is offered. Off for shared photos this account cannot edit. */
  editable?: boolean;
  /** The album the viewer was opened in, which a saved edit joins. */
  album?: string;
  /** Whether this photo is downloaded (hydrated), which drives Download vs Free up. */
  isLocal?: boolean;
  /** Whether the app holds its own encrypted copy, a different place from `isLocal`. */
  isOffline?: boolean;
  /**
   * What the caller already knows this node to be, from the timeline tags. When
   * given, the viewer branches image/video and starts the preview (or the video)
   * immediately, without waiting for the details lookup. Callers with a plain photo
   * list omit it, and the details settle the media type instead, as before.
   */
  kind?: "image" | "video";
  /**
   * The caller's cached favourite state, so the heart is right on the first frame.
   * Callers without cached tags omit it and the details lookup settles it instead.
   */
  isFavorite?: boolean;
  onFavoriteChanged?: (uid: string, isFavorite: boolean) => void;
  /**
   * The list this photo sits in, for the filmstrip and the contents list. The caller
   * already holds it, so it is passed rather than fetched; without it the viewer is
   * exactly what it was, one photo and two arrows.
   *
   * `index` is where `uid` sits in it, and `onJump` is handed the index to move to.
   */
  items?: CloudItem[];
  index?: number;
  onJump?: (i: number) => void;
  /** Shown under the details, such as the people found on the photo. */
  detailsExtra?: ReactNode;
  /** Moving the photo into Hidden or out of it; absent where neither applies. */
  hiding?: { hidden: boolean; toggle: () => void };
  /** The photo is in Hidden: what would take it out of there is not offered (`offeredWhenHidden`). */
  inHidden?: boolean;
  /** Opens with this side panel already out, as an album's "Contents" asks. */
  openWith?: "contents";
  /** Opens straight into the slideshow, as an album's "Play slideshow" asks. */
  startSlideshow?: boolean;
  /**
   * Where photos can be re-dated: the date editor opens beside the photo, and this is told once
   * a run has started, so the caller follows it; the viewer then closes, since the photo it shows
   * is being replaced by its corrected copy.
   */
  onDateEditStarted?: (kind?: "date" | "place" | "meta") => void;
  /** Asks to compress this photo on Drive (the caller confirms and runs it). */
  onCompress?: (uid: string) => void;
  /** Opens the GIF maker for this video. */
  onMakeGif?: (uid: string) => void;
  /**
   * Offers Remove from album for `album`, and is told once the photo has left it. Given only
   * where the album is the reader's own, so a shared album never offers it.
   */
  onRemovedFromAlbum?: (uid: string) => void;
  /** Shows the photo's albums in the details, a cover opening its album; absent for hidden or shared photos. */
  onOpenAlbum?: (album: Album) => void;
};

/**
 * How long a photo has to be the one on screen before the calls that are not its
 * picture go out for it.
 *
 * Those calls are the full-resolution upgrade, the details behind the name and the info
 * panel, and a video's own bytes. Each is worth having for a photo somebody is looking
 * at and worth nothing at all for one passed through on the way to another. The
 * sidecar answers one call at a time, so a run through fifty photos would put three
 * rounds of them in front of the one photo the reader stopped on. Waiting for the photo
 * to settle means a photo passed through never asks for any of them.
 *
 * Long enough to cover a held arrow key, short enough that stopping does not read as a
 * pause: the picture is already up by then either way, because the preview is
 * deliberately NOT behind this and goes out the instant the photo opens, exactly as it
 * always has.
 */
const SETTLE_MS = 250;
/** How many times a stream that failed while playing is opened again before the whole file is tried. */
const STREAM_RETRIES = 2;

const canPlayType = (type: string) => document.createElement("video").canPlayType(type);

/** Decode base64 video bytes (from the sidecar) into a playable Blob. */
function b64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

// The original's place in the viewer's progressive sources: thumbnail, preview, original.
const ORIGINAL_RANK = 2;

/** With `myFile` it shows a folder of My files, sharing only the shell, so no My files uid meets a Photos call. */
export function Lightbox(props: Props | { myFile: MyFilesSource }) {
  return "myFile" in props ? <LightboxMyFiles myFile={props.myFile} /> : <PhotoLightbox {...props} />;
}

/**
 * The viewer for a photo in Proton. The stage, the navigation, the keyboard and
 * the panel around the rows are the shared shell; what is left here is the
 * actions that need an account and the SDK lookup that fills the rows.
 */
function PhotoLightbox({
  uid,
  fallbackUrl,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
  onTrashed,
  onRenamed,
  onEdited,
  editable = true,
  album,
  isLocal = false,
  isOffline = false,
  kind,
  isFavorite,
  onFavoriteChanged,
  items,
  index = -1,
  onJump,
  detailsExtra,
  hiding,
  inHidden = false,
  openWith,
  startSlideshow = false,
  onDateEditStarted,
  onCompress,
  onMakeGif,
  onRemovedFromAlbum,
  onOpenAlbum,
}: Props) {
  const t = useT();
  const tn = useTn();
  const neighbours = useCloudMedia(items, index, onJump);
  // Both carry the photo they belong to. A uid change re-renders before the effect
  // below can clear them, so an untagged value would spend that render paired with the
  // new photo — showing the one just stepped away from under the new photo's name.
  const [preview, setPreview] = useState<{ uid: string; url: string | null } | null>(null);
  const [original, setOriginal] = useState<{ uid: string; url: string | null } | null>(null);
  const [undrawable, setUndrawable] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  // The small video whose stream and copies would not play, so it is fetched whole instead.
  const [streamFailed, setStreamFailed] = useState<string | null>(null);
  // A stream that failed while playing reopens where it was, STREAM_RETRIES times in a row, before a converted copy.
  const streamRetries = useRef<{ uid: string; n: number }>({ uid: "", n: 0 });
  // The photo shown now, for an answer that lands after the viewer stepped on.
  const shownUid = useRef(uid);
  shownUid.current = uid;
  const [resumeAt, setResumeAt] = useState<{ uid: string; at: number } | null>(null);
  const [videoState, setVideoState] = useState<"idle" | "loading" | "ready" | "toolarge" | "error">(
    "idle",
  );
  // On Windows, a video the webview cannot play is played as a copy made while it plays, from
  // `startS` seconds in; its length is the one Drive keeps, which the copy cannot tell the player.
  const [play, setPlay] = useState<Playing & { uid: string }>({ uid, ...NATIVE });
  const [lengthS, setLengthS] = useState<{ uid: string; s: number } | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  // The names of the open photo and those around it, asked of the sidecar's cache as the
  // reader steps, so the title shows a photo's name the moment it opens rather than "…"
  // until its details come back. Not let go of per step: the answer comes from a cache and
  // is cheap, and one dropped at every step of a quick run would never land.
  const [, setNamesLearned] = useState(0);
  const namesGone = useRef<AbortController | null>(null);
  useEffect(() => {
    namesGone.current = new AbortController();
    return () => namesGone.current?.abort();
  }, []);
  useEffect(() => {
    const around = [uid];
    if (items && index >= 0) {
      for (let d = 1; d <= 3; d++) {
        const next = items[index + d];
        const prev = items[index - d];
        if (next) around.push(next.uid);
        if (prev) around.push(prev.uid);
      }
    }
    void learnNames(around, namesGone.current?.signal, () => setNamesLearned((n) => n + 1));
  }, [uid, index, items]);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editingVideo, setEditingVideo] = useState(false);
  const [error, setError] = useState("");
  // What a save that did not go as asked says (the original kept, an album missed); it outlasts the move to the edit.
  const [saveWarn, setSaveWarn] = useState("");
  const clearSaveWarn = useCallback((shown: string) => setSaveWarn((now) => (now === shown ? "" : now)), []);
  useClearAfter(saveWarn, clearSaveWarn, SAVE_WARN_MS);
  const warnAfterSave = (outcome: SaveOutcome, media: "photo" | "video") => {
    const said = savedMessage(outcome, media);
    if (said.warn) setSaveWarn(t(said.key));
  };
  // Our own optimistic flip, which outranks both sources below until the uid
  // changes. Cleared on failure, so the heart falls back to the truth.
  const [favOverride, setFavOverride] = useState<boolean | null>(null);
  // The right-click menu, and the "add to album" picker it can open.
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [pickingAlbum, setPickingAlbum] = useState(false);
  // The photo the date editor is open for, beside the picture; closed on paging to another.
  const [dateFor, setDateFor] = useState<string | null>(null);
  const [placeFor, setPlaceFor] = useState<string | null>(null);
  // Where the slideshow started, while it runs. It walks `items`, so it needs more than one.
  const canSlideshow = !!items && items.length > 1;
  const [slideshowAt, setSlideshowAt] = useState<number | null>(() =>
    startSlideshow && canSlideshow ? Math.max(index, 0) : null,
  );
  const [metaFor, setMetaFor] = useState<{ uid: string; kind: MetaKind } | null>(null);
  useEffect(() => {
    if (dateFor && dateFor !== uid) setDateFor(null);
  }, [uid, dateFor]);
  // A menu dismissed by a click-away must not also close the viewer: the menu closes on
  // the mousedown, so this brief window swallows the click that lands right after it.
  const suppressCloseUntil = useRef(0);

  // The caller's kind wins when it has one, so the video branch fires on open
  // without waiting for the details. Without it, the media type comes from the
  // details as before (the fallback path fetches them on open).
  const isVideo =
    kind === "video" || (kind === undefined && (details?.mediaType ?? "").startsWith("video/"));
  // The kind this photo was opened with. A caller that learns it only later, often from these
  // very details, passes it on a later render: that is no new photo, and starting it over
  // cleared the title and restarted a video as it began to play.
  const opened = useRef<{ uid: string; kind: typeof kind }>({ uid, kind });
  if (opened.current.uid !== uid) opened.current = { uid, kind };
  const openKind = opened.current.kind;
  const kindNow = useRef(kind);
  kindNow.current = kind;

  // The caller's cached tags win when it has them (instant, and it is the state
  // the grid renders); callers without them fall back to the details lookup.
  // `null` means not known yet, which keeps the heart disabled rather than lying.
  const fav: boolean | null =
    favOverride ?? isFavorite ?? (details ? details.tags.includes(TAG.Favorite) : null);

  // The cloud editor opens what sharp or the app's ffmpeg can decode; a camera raw file keeps
  // the Edit control, which says it cannot be edited rather than opening an edit that would fail.
  const isRaw = !!details && isRawPhoto(details.mediaType, details.name);
  const canEditPhoto = editable && !isVideo && !!details && (isRaw || isEditableImage(details.mediaType, details.name));
  // A video opens the video editor, which downloads it to a temporary file of its own.
  const canEditVideo = editable && isVideo && !!details;
  const canEdit = (canEditPhoto || canEditVideo) && offeredFor(inHidden, "edit");
  const canAddToAlbum = offeredFor(inHidden, "album");
  const canShare = offeredFor(inHidden, "share");
  const makeGif = offeredFor(inHidden, "makeGif") ? onMakeGif : undefined;
  const compress = offeredFor(inHidden, "compress") ? onCompress : undefined;
  const rawNotice = t("editor.rawUnsupported");
  const clearRawNotice = useCallback(
    (shown: string) => setError((now) => (now === shown ? "" : now)),
    [],
  );
  useClearAfter(error === rawNotice ? error : "", clearRawNotice);
  const startEdit = () => {
    if (isRaw && !isVideo) setError(rawNotice);
    else if (isVideo) setEditingVideo(true);
    else setEditing(true);
  };

  useEffect(() => {
    setError("");
    setConfirming(false);
    setSharing(false);
    if (streamRetries.current.uid !== uid) {
      streamRetries.current = { uid, n: 0 };
      setResumeAt(null);
      // A stream that failed for another video is tried again for this one.
      setStreamFailed((s) => (s === uid ? s : null));
    }
    setDetails(null);
    setFavOverride(null);
    setVideoUrl(null);
    setVideoState("idle");
    setPlay((p) => (p.uid === uid ? p : { uid, ...NATIVE }));

    let cancelled = false;
    // Resolves true once this photo has been the one on screen for long enough to be
    // worth more than its picture, and false the moment the viewer leaves it. Both
    // outcomes settle, so nothing below is left suspended on a photo nobody is on.
    let onSettle: (stayed: boolean) => void = () => {};
    const settled = new Promise<boolean>((resolve) => {
      onSettle = resolve;
    });
    const settleTimer = setTimeout(() => onSettle(true), SETTLE_MS);

    // A prefetched neighbour is already here, so stepping across is instant.
    const cached = cachedPreview(uid) ?? null;
    setPreview({ uid, url: cached });
    setOriginal(null);
    setLoadingPreview(cached === null);

    // The HD still is what the user is waiting for, so it goes out on its own and
    // never queues behind the details lookup on the single channel. (A video shows
    // this as its poster while its bytes load in the effect below.)
    (async () => {
      try {
        const hd = await loadPreview(uid);
        if (!cancelled) setPreview({ uid, url: hd });
      } finally {
        // Whether the HD arrived or not, the load attempt is over — stop the
        // spinner. A failed preview simply falls back to the grid thumbnail
        // instead of spinning forever.
        if (!cancelled) setLoadingPreview(false);
      }

      // Then, and only then, the photo's own bytes. The preview is a thumbnail, so it
      // is as sharp as this viewer could ever get before this step; the full file
      // replaces it in place once it has decoded.
      //
      // Deliberately after the preview rather than alongside it: both are served by the
      // one sidecar, and nothing may make the fast path slower. Behind the settle as
      // well, because a preview already in the cache resolves instantly and would
      // otherwise let a photo being stepped past start a transfer of its own. It
      // resolves to null for a format the engine cannot draw, for a video reaching here
      // before the details have settled its type, and for a transfer that fails. In
      // every one of those the preview simply stays, which is what the viewer showed
      // before.
      // Asked again after the settle: the caller may have learned meanwhile that it is a video.
      const notVideo = () => kindNow.current !== "video";
      if (!cancelled && notVideo() && (await settled) && notVideo()) {
        const full = await fetchOriginal(uid, () => cancelled);
        if (!cancelled) setOriginal({ uid, url: full });
      }
    })();

    // The details carry the filename shown in the top bar and everything in the
    // info panel. They go out once the photo has settled, so a photo being passed
    // through never asks for them and the one the reader stops on is not queued behind
    // the lookups of everything before it. Re-runs per photo, so stepping keeps the name
    // in sync. `kind` (when the caller has it) already drives the image/video branch
    // below, so the preview never waits on these details to start.
    (async () => {
      if (!(await settled)) return;
      try {
        const meta = await rpc<Details>("getNodeDetails", { uid });
        // An answer after the viewer closed is dropped whole: a lock in between forgot the
        // names, and keeping this one would bring it back.
        if (cancelled) return;
        if (meta?.name) rememberName(uid, meta.name);
        setDetails(meta);
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(settleTimer);
      onSettle(false);
      // The staged original is a decrypted photo sitting on disk, so it goes as soon as
      // the viewer steps off this one or closes, rather than lingering until the next
      // photo displaces it. A photo left before it ever asked for one has nothing to
      // drop, and the release knows it.
      releaseOriginal(uid);
    };
    // `openKind`, not `kind`: see where it is kept.
  }, [uid, openKind]);

  // A video streams from the thumbnail server; one that will not play goes to a converted copy, a small one last to a whole-file Blob.
  //
  // Behind the same settle, and this is where it matters most: a video crosses the one
  // channel as a whole file in a single call, so one stepped past would hold the
  // viewer up for every photo after it. The poster is the preview and it is already
  // showing, so what the wait actually delays is the first frame becoming playable.
  //
  // Only when the caller told us this was a video, which is the case that fires on open.
  // Reaching here off the details instead means the photo has already sat still long
  // enough to have asked for them, and charging it a second wait would be paying twice.
  useEffect(() => {
    if (!isVideo) return;
    let url: string | null = null;
    let cancelled = false;
    setVideoState("loading");
    const streamed = streamFailed === uid ? null : videoStreamUrl(uid);
    const settle = setTimeout(() => {
      if (streamed) {
        setVideoUrl(streamed);
        setVideoState("ready");
        return;
      }
      void (async () => {
        try {
          const v = await rpc<{ base64: string; mime: string }>("getVideo", { uid });
          if (cancelled) return;
          url = URL.createObjectURL(b64ToBlob(v.base64, v.mime));
          setVideoUrl(url);
          setVideoState("ready");
        } catch (e) {
          if (!cancelled) {
            setVideoState(String(e).includes("VIDEO_TOO_LARGE") ? "toolarge" : "error");
          }
        }
      })();
      // Waited for when it opened as a video, or when it is known as one before its details:
      // either way it may be one being stepped past. Only off the details has it sat still.
    }, openKind === "video" || details === null ? SETTLE_MS : 0);
    return () => {
      cancelled = true;
      clearTimeout(settle);
      if (url) URL.revokeObjectURL(url);
    };
    // `details` is read, not followed: its arrival must not restart a video already starting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, isVideo, openKind, streamFailed]);

  // A chosen sound track or drawn-in subtitle plays from a copy, on Linux too.
  const trackCopy = useTrackCopy(uid);
  const copiesTracks = needsCopy(trackCopy.tracks);
  const convertBase = (isWindows || copiesTracks) && isVideo ? videoConvertUrl(uid) : null;
  const playNow = play.uid === uid ? play : { uid, ...NATIVE };
  const converting = !!convertBase && isConverted(playNow.step);
  const convertingRef = useRef(converting);
  convertingRef.current = converting;

  // A type the webview says it cannot play goes to the copy as soon as the details name it.
  const mediaType = details?.mediaType ?? "";
  const videoName = details?.uid === uid ? (details?.name ?? "") : "";
  const tracksSource = useMemo(
    () => (isVideo ? driveTracksSource(uid, videoName, mediaType, () => !convertingRef.current) : null),
    [isVideo, uid, videoName, mediaType],
  );

  /** Plays from `atS` with the tracks asked for: a copy for a chosen sound or drawn-in subtitle, else the video as it is. */
  function playTracks(next: CopyTracks, atS: number) {
    const was = trackCopy.tracks;
    if (sameCopy(was, next)) return;
    trackCopy.set(next);
    afterTracks(needsCopy(next), atS);
  }

  function afterTracks(copied: boolean, atS: number) {
    if (copied || (isWindows && !nativeMayPlay(mediaType, canPlayType))) {
      setPlay({ uid, step: playNow.step === "encoded" ? "encoded" : "converted", startS: atS, playedS: null });
    } else {
      setPlay({ uid, ...NATIVE });
      setResumeAt({ uid, at: atS });
    }
  }
  useEffect(() => {
    if (!convertBase || !mediaType.startsWith("video/") || nativeMayPlay(mediaType, canPlayType)) return;
    setPlay((p) => (p.uid === uid && p.step === "native" ? { uid, step: "converted", startS: 0, playedS: null } : p));
  }, [uid, convertBase, mediaType]);

  useEffect(() => {
    if (!converting || lengthS?.uid === uid) return;
    const known = cachedDuration(uid);
    if (typeof known === "number") {
      setLengthS({ uid, s: known / 1000 });
      return;
    }
    let cancelled = false;
    void rpc<{ uid: string; durationMs: number }[]>("getDurations", { uids: [uid] })
      .then((found) => {
        if (!cancelled) setLengthS({ uid, s: (found.find((d) => d.uid === uid)?.durationMs ?? 0) / 1000 });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [uid, converting, lengthS?.uid]);
  const timelineS = useVideoLength(uid, lengthS?.uid === uid ? lengthS.s : 0, converting && lengthS?.uid === uid);

  const wholeFits = details?.uid === uid && fitsWhole(details.size);

  /** A stream that will not play goes to a converted copy, or is fetched whole when small enough. */
  function streamGaveUp(failed: string, atS: number) {
    if (convertBase && !converting) return playDown(atS);
    if (!wholeFits) return setPlay({ uid: failed, ...NATIVE, step: "failed" });
    setVideoUrl(null);
    setVideoState("loading");
    setStreamFailed(failed);
  }

  /** The next step down the ladder for the video on screen; the message once none is left. */
  function playDown(atS = 0) {
    const next = afterTrouble(playNow, atS, !!convertBase);
    if (next.step === "failed" && copiesTracks) {
      trackCopy.fail();
      setError(t("viewer.trackFailed"));
      afterTracks(false, playNow.startS + (Number.isFinite(atS) && atS > 0 ? atS : 0));
      return;
    }
    // A type the webview plays whose copies failed too is fetched whole once, as a stream that
    // would not play always was, before the message: the trouble may have been the download.
    if (next.step === "failed" && streamFailed !== uid && nativeMayPlay(mediaType, canPlayType) && wholeFits) {
      setPlay({ uid, ...NATIVE });
      setVideoUrl(null);
      setVideoState("loading");
      setStreamFailed(uid);
      return;
    }
    setPlay({ uid, ...next });
  }

  async function trash() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const results = await rpc<{ uid: string; ok: boolean; error?: string }[]>("trashPhotos", {
        uids: [uid],
      });
      const failure = results.find((r) => !r.ok);
      if (failure) {
        setError(failure.error ?? t("viewer.trashFailed"));
      } else {
        dropPreview(uid);
        onTrashed(uid);
      }
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }

  async function removeFromAlbum() {
    if (busy || !album || !onRemovedFromAlbum) return;
    setBusy(true);
    setError("");
    try {
      const results = await rpc<{ uid: string; ok: boolean; error?: string }[]>(
        "removePhotosFromAlbum",
        { albumUid: album, uids: [uid] },
      );
      const failure = results.find((r) => !r.ok);
      if (failure) setError(failure.error ?? t("albums.removePartial", { ok: 0, failed: 1 }));
      else onRemovedFromAlbum(uid);
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }

  /** Takes the photo out of one of its albums from the details, without a confirm, as the phone does. */
  async function leaveAlbum(albumUid: string) {
    if (albumUid === album && onRemovedFromAlbum) return removeFromAlbum();
    if (busy) return;
    const at = uid;
    setBusy(true);
    setError("");
    try {
      const results = await rpc<{ uid: string; ok: boolean; error?: string }[]>(
        "removePhotosFromAlbum",
        { albumUid, uids: [at] },
      );
      const failure = results.find((r) => !r.ok);
      if (failure) setError(failure.error ?? t("albums.removePartial", { ok: 0, failed: 1 }));
      else if (shownUid.current === at)
        setDetails((d) => (d?.albumUids ? { ...d, albumUids: d.albumUids.filter((u) => u !== albumUid) } : d));
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }

  async function toggleFavorite() {
    if (busy || fav === null) return;
    const next = !fav;
    setBusy(true);
    setError("");
    setFavOverride(next); // flip now; the server call only has to confirm it
    try {
      const results = await rpc<{ uid: string; ok: boolean; error?: string }[]>("setFavorite", {
        uids: [uid],
        favorite: next,
      });
      const failure = results.find((r) => !r.ok);
      if (failure) {
        setFavOverride(null);
        setError(failure.error ?? t("viewer.favoriteFailed"));
      } else {
        onFavoriteChanged?.(uid, next);
        setDetails((d) => (d ? { ...d, tags: withFavorite(d.tags, next) } : d));
      }
    } catch (e) {
      setFavOverride(null);
      setError(String(e));
    }
    setBusy(false);
  }

  /** Rethrows so the shell keeps the editor open on a name the server refused. */
  async function rename(name: string) {
    setBusy(true);
    setError("");
    try {
      const res = await rpc<{ uid: string; name: string }>("renamePhoto", { uid, name });
      rememberName(uid, res.name);
      setDetails((d) => (d ? { ...d, name: res.name } : d));
      onRenamed(uid, res.name);
    } catch (e) {
      setError(String(e));
      throw e;
    } finally {
      setBusy(false);
    }
  }

  // Which mode Download is in, so the button says where the file will actually land
  // rather than naming the Proton Photos folder and then writing somewhere else.
  const [explorer, setExplorer] = useState(false);
  useEffect(() => {
    void explorerMode().then(setExplorer);
  }, []);

  // Download the photo in whichever mode is active: into the Proton Photos folder
  // (hydrate its placeholder, and the grid's poll refreshes the badge and this
  // button), or into a folder the user picks. Both wait for the real transfer, so
  // they hold `busy`, because a second click would otherwise start the photo over.
  // Only a failure is worth a banner: the badge and the file itself confirm the rest.
  async function download() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await downloadPhotos([uid]);
      if (result.mode === "explorer" && result.kept === 0) setError(t("download.doneNone"));
      if (result.mode === "saved" && result.failed > 0) setError(t("viewer.downloadFailed"));
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }
  // Free the photo up (dehydrate every copy back to cloud-only).
  async function freeUp() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if ((await invoke<number>("free_up_selected", { uids: [uid] })) === 0) {
        setError(t("download.freedUpNone"));
      }
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }

  // Keep the app's own encrypted copy, or drop it. Separate from Download above: this
  // one never touches the Proton Photos folder. The grid's watcher refreshes the badge
  // and this button, so neither needs its own reply.
  async function toggleOffline() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (isOffline) await unpinOffline([uid]);
      else await pinOffline([uid]);
    } catch {
      setError(t("offline.failed"));
    }
    setBusy(false);
  }

  // Add this photo to an album, from the right-click menu's picker.
  async function addToAlbum(albumUid: string) {
    const at = uid;
    if (details?.uid === at && details.albumUids?.includes(albumUid)) {
      setPickingAlbum(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const results = await rpc<{ uid: string; ok: boolean; already?: boolean; error?: string }[]>("addPhotosToAlbum", {
        albumUid,
        uids: [at],
      });
      const failure = results.find((r) => !r.ok && !r.already);
      if (failure) setError(failure.error ?? t("albums.addPartial", { ok: 0, failed: 1 }));
      else if (shownUid.current === at)
        setDetails((d) =>
          d?.albumUids && !d.albumUids.includes(albumUid) ? { ...d, albumUids: [...d.albumUids, albumUid] } : d,
        );
      setPickingAlbum(false);
    } catch (e) {
      setError(String(e));
      setPickingAlbum(false);
    } finally {
      setBusy(false);
    }
  }

  const albumUids =
    onOpenAlbum && details?.uid === uid && Array.isArray(details.albumUids) ? details.albumUids : null;
  const albumList = useAlbumList(albumUids);

  const dims = dimensionsOf(details?.extra ?? null);
  const claimedPlace = details?.uid === uid ? nodePlace(details.extra) : null;
  const filePlace = useFilePlace(uid, details?.uid === uid && !claimedPlace);
  const motionKind = isVideo ? null : motionKindOf(details?.tags);

  // The photo, at the best quality that has arrived: the grid thumbnail the caller
  // already had, then the preview, then the full-resolution file. Each step waits until
  // it can be painted, so the picture only ever gets sharper and never blinks. Anything
  // still tagged with the previous photo counts as not yet arrived.
  const stillSrc = useProgressiveImage(
    uid,
    [fallbackUrl, preview?.uid === uid ? preview.url : null, original?.uid === uid ? original.url : null],
    (rank) => {
      if (rank === ORIGINAL_RANK) setUndrawable(uid);
    },
  );

  const fullSizeUnavailable = !isVideo && originalUnavailable(uid, original, undrawable);

  const stage: ViewerStage = isVideo
    ? {
        kind: "video",
        // The editor shows the video itself, so the viewer's copy stops playing under it.
        url: editingVideo
          ? null
          : converting && convertBase
            ? convertedUrl(convertBase, playNow.step, playNow.startS, playsHevc(canPlayType), copyQuery(trackCopy.tracks))
            : playNow.step !== "failed" && videoState === "ready"
              ? videoUrl
              : null,
        poster: stillSrc,
        tracks: editingVideo ? undefined : stageTracks(tracksSource, trackCopy.failures, playTracks),
        startAt: !converting && resumeAt?.uid === uid ? resumeAt.at : undefined,
        timeline: converting
          ? {
              offsetS: playNow.startS,
              durationS: timelineS,
              seek: (s: number) => setPlay((p) => (p.uid === uid ? seekTo(p, s, timelineS) : p)),
            }
          : undefined,
        note: editingVideo
          ? null
          : videoState === "toolarge"
            ? t("viewer.videoTooLarge")
            : videoState === "error" || playNow.step === "failed"
              ? t("viewer.videoError")
              : t("viewer.videoLoading"),
      }
    : { kind: "image", src: stillSrc, loading: loadingPreview };

  // The right-click menu on the stage: the same actions the toolbar carries, plus
  // "add to album", since the stage is where the reader spends most time.
  const menuActions: MenuAction[] = [
    {
      key: "favorite",
      label: t(fav ? "selection.unfavorite" : "selection.favorite"),
      icon: <HeartIcon filled={!!fav} />,
      disabled: fav === null || busy,
      onSelect: () => void toggleFavorite(),
    },
    ...(canEdit
      ? [
          {
            key: "edit",
            label: t("editor.edit"),
            icon: <PencilIcon />,
            disabled: busy,
            onSelect: startEdit,
          },
        ]
      : []),
    ...(canAddToAlbum
      ? [
          {
            key: "album",
            label: t("selection.addToAlbum"),
            icon: <LibraryAddIcon />,
            onSelect: () => setPickingAlbum(true),
          },
        ]
      : []),
    {
      key: "offline",
      label: t(isOffline ? "selection.offlineRemove" : "selection.offlineAdd"),
      icon: <OfflinePinIcon />,
      disabled: busy,
      onSelect: () => void toggleOffline(),
    },
    {
      key: "download",
      label: isLocal
        ? t("viewer.freeUp")
        : explorer
          ? t("viewer.download")
          : t("viewer.saveToFolder"),
      icon: isLocal ? <CloudIcon /> : <DownloadIcon />,
      disabled: busy,
      onSelect: () => void (isLocal ? freeUp() : download()),
    },
    ...(isLocal
      ? [
          {
            key: "reveal",
            label: t("selection.showInFolder"),
            icon: <FolderOpenIcon />,
            onSelect: () => void invoke("reveal_photo", { uid }).catch(() => {}),
          },
        ]
      : []),
    ...(canShare
      ? [
          {
            key: "share",
            label: t("selection.share"),
            icon: <ShareIcon />,
            onSelect: () => setSharing(true),
          },
        ]
      : []),
    ...(hiding
      ? [
          {
            key: "hide",
            label: t(hiding.hidden ? "selection.unhide" : "selection.hide"),
            icon: hiding.hidden ? <VisibilityIcon /> : <VisibilityOffIcon />,
            onSelect: hiding.toggle,
          },
        ]
      : []),
    {
      key: "trash",
      label: t("selection.trash"),
      icon: <TrashIcon />,
      separator: true,
      danger: true,
      onSelect: () => setConfirming(true),
    },
  ];

  const downloadLabel = isLocal
    ? t("viewer.freeUp")
    : explorer
      ? t("viewer.download")
      : t("viewer.saveToFolder");

  return (
    <ViewerShell
      itemKey={uid}
      textSource={{ uid }}
      initialSide={openWith}
      aside={
        metaFor?.uid === uid && onDateEditStarted ? (
          <MetaEditPanel
            embedded
            kind={metaFor.kind}
            uids={[uid]}
            status={null}
            onStarted={() => {
              setMetaFor(null);
              onDateEditStarted("meta");
              onClose();
            }}
            onClose={() => setMetaFor(null)}
          />
        ) : placeFor === uid && onDateEditStarted ? (
          <PlaceEditPanel
            embedded
            uids={[uid]}
            status={null}
            onStarted={() => {
              setPlaceFor(null);
              onDateEditStarted("place");
              onClose();
            }}
            onClose={() => setPlaceFor(null)}
          />
        ) : dateFor === uid && onDateEditStarted ? (
          <DateEditPanel
            embedded
            uids={[uid]}
            status={null}
            onStarted={() => {
              setDateFor(null);
              onDateEditStarted("date");
              onClose();
            }}
            onClose={() => setDateFor(null)}
          />
        ) : undefined
      }
      name={details?.name ?? knownName(uid) ?? (items?.[index]?.uid === uid ? items[index].name : undefined) ?? ""}
      stage={stage}
      error={error || saveWarn}
      busy={busy}
      hasPrev={hasPrev}
      hasNext={hasNext}
      onPrev={onPrev}
      onNext={onNext}
      list={neighbours.list}
      onRange={neighbours.onRange}
      onClose={() => {
        if (Date.now() < suppressCloseUntil.current) return;
        onClose();
      }}
      onRename={rename}
      onVideoError={(at, code) => {
        // A copy that would not play goes on down the ladder, never to the stream's retries.
        if (converting) return playDown(at);
        const stream = videoStreamUrl(uid);
        const streaming = !!videoUrl && !!stream && videoUrl.startsWith(stream) && streamFailed !== uid;
        if (convertBase && streaming && isFormatError(code)) {
          const failed = uid;
          // One the sidecar can never stream cannot be converted either: it goes the older way.
          void rpc<boolean>("videoNotStreamable", { uid })
            .catch(() => false)
            .then((refused) => {
              if (shownUid.current !== failed) return;
              if (refused !== true) return playDown(at);
              streamGaveUp(failed, at);
            });
          return;
        }
        if (!streaming) {
          setVideoState("error");
          return;
        }
        const failed = uid;
        const tries = streamRetries.current.uid === uid ? streamRetries.current.n : 0;
        if (tries < STREAM_RETRIES) streamRetries.current = { uid, n: tries + 1 };
        void afterStreamFailed(uid, tries, STREAM_RETRIES).then((next) => {
          // Stepped on while the sidecar was asked: the answer is for a video no longer shown.
          if (shownUid.current !== failed) return;
          if (next === "again") {
            // A retry that failed before it loaded says 0: the place from before stands.
            setResumeAt((r) => (at > 0 || r?.uid !== failed ? { uid: failed, at } : r));
            // A new address is a new element (keyed by it), and the sidecar opens the video
            // afresh if its download broke.
            setVideoUrl(`${stream}?again=${tries + 1}`);
            return;
          }
          streamGaveUp(failed, at);
        });
      }}
      onVideoNoPicture={convertBase ? () => playDown() : undefined}
      onVideoPlaying={() => {
        setPlay((p) => (p.uid === uid ? afterPlaying(p) : p));
        // Retries count failures in a row: a long video may break now and then and play on.
        if (streamRetries.current.uid === uid) streamRetries.current = { uid, n: 0 };
        // Playing again from the place kept: it is used up, so nothing later seeks back to it.
        setResumeAt(null);
      }}
      onContextMenu={(e) => setMenuAt({ x: e.clientX, y: e.clientY })}
      onKey={(e) => {
        if (e.key === "Delete") setConfirming(true);
        else if (e.key.toLowerCase() === "f") void toggleFavorite();
        else if (e.key.toLowerCase() === "s" && canShare) setSharing(true);
        else if (e.key === "F5" && canSlideshow) {
          e.preventDefault();
          setSlideshowAt(Math.max(index, 0));
        }
      }}
      fileSize={details?.size ?? null}
      toolbar={
        <>
          {/* Edit first and named, as in Windows Photos; the rest are icons named in their
              tooltips. Favourite colours in when held, as a state. */}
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
          <button
            className={`lbx-ibtn ${fav ? "sel" : ""}`}
            disabled={busy || fav === null}
            onClick={() => void toggleFavorite()}
            title={`${fav ? t("selection.unfavorite") : t("selection.favorite")} (F)`}
            aria-label={fav ? t("selection.unfavorite") : t("selection.favorite")}
          >
            <HeartIcon size={17} filled={!!fav} />
          </button>
          {canAddToAlbum && (
            <button
              className="lbx-ibtn"
              onClick={() => setPickingAlbum(true)}
              title={t("selection.addToAlbum")}
              aria-label={t("selection.addToAlbum")}
            >
              <LibraryAddIcon size={17} />
            </button>
          )}
          <button
            className="lbx-ibtn"
            disabled={busy}
            onClick={() => void (isLocal ? freeUp() : download())}
            title={downloadLabel}
            aria-label={downloadLabel}
          >
            {isLocal ? <CloudIcon size={17} /> : <DownloadIcon size={17} />}
          </button>
          {canShare && (
            <button
              className="lbx-ibtn"
              onClick={() => setSharing(true)}
              title={`${t("selection.share")} (S)`}
              aria-label={t("selection.share")}
            >
              <ShareIcon size={17} />
            </button>
          )}
          {canSlideshow && (
            <button
              className="lbx-ibtn"
              onClick={() => setSlideshowAt(Math.max(index, 0))}
              title={t("slideshow.start")}
              aria-label={t("slideshow.start")}
            >
              <SlideshowIcon size={17} />
            </button>
          )}
          <button
            className="lbx-ibtn danger"
            disabled={busy}
            onClick={() => setConfirming(true)}
            title={`${t("selection.trash")} (Del)`}
            aria-label={t("selection.trash")}
          >
            <TrashIcon size={17} />
          </button>
        </>
      }
      menuItems={[
        ...(onDateEditStarted
          ? [
              {
                key: "editDate",
                label: t("selection.editDate"),
                icon: <CalendarIcon />,
                disabled: busy,
                onSelect: () => {
                  setPlaceFor(null);
                  setMetaFor(null);
                  setDateFor(uid);
                },
              },
              {
                key: "editPlace",
                label: t("selection.editPlace"),
                icon: <PlaceIcon />,
                disabled: busy,
                onSelect: () => {
                  setDateFor(null);
                  setMetaFor(null);
                  setPlaceFor(uid);
                },
              },
              ...(["text", "strip"] as const).map((kind) => ({
                key: kind === "text" ? "editText" : "stripMeta",
                label: t(kind === "text" ? "metaEdit.menuText" : "metaEdit.menuStrip"),
                icon: kind === "text" ? <TextIcon /> : <PrivacyTipIcon />,
                disabled: busy,
                onSelect: () => {
                  setDateFor(null);
                  setPlaceFor(null);
                  setMetaFor({ uid, kind });
                },
              })),
            ]
          : []),
        ...(makeGif && isVideo
          ? [
              {
                key: "makeGif",
                label: t("selection.makeGif"),
                icon: <GifIcon />,
                disabled: busy,
                onSelect: () => makeGif(uid),
              },
            ]
          : []),
        ...(compress
          ? [
              {
                key: "compress",
                label: t("selection.compress"),
                icon: <CompressIcon />,
                disabled: busy,
                onSelect: () => compress(uid),
              },
            ]
          : []),
        {
          key: "offline",
          label: isOffline ? t("selection.offlineRemove") : t("selection.offlineAdd"),
          icon: <OfflinePinIcon />,
          disabled: busy,
          onSelect: () => void toggleOffline(),
        },
        ...(album && onRemovedFromAlbum && offeredFor(inHidden, "removeFromAlbum")
          ? [
              {
                key: "removeFromAlbum",
                label: t("selection.removeFromAlbum"),
                icon: <LibraryRemoveIcon />,
                disabled: busy,
                onSelect: () => setConfirmingRemove(true),
              },
            ]
          : []),
      ]}
      details={
        !details ? (
          <p className="lbx-dim">{t("common.loading")}</p>
        ) : (
          <>
            <SignatureBanner t={t} state={signatureState(details, false)} folder={false} />
            <DetailsSection id="file" title={t("details.file")}>
            <dl>
              <dt>{t("viewer.name")}</dt>
              <dd>{details.name || "\u2014"}</dd>
              <PhotoDescription uid={uid} mediaType={isVideo ? null : details.mediaType} size={details.size} />
              <dt>{t("viewer.type")}</dt>
              <dd>
              {fileTypeLabel({ name: details.name, mediaType: details.mediaType, isVideo }, t)}
              {motionKind && `, ${t(motionKind === "live" ? "details.typeLive" : "details.typeMotion")}`}
            </dd>
              <dt>{t("nodeDetails.mediaType")}</dt>
              <dd>{mediaTypeShown({ name: details.name, mediaType: details.mediaType, isVideo }) ?? t("nodeDetails.mediaTypeUnknown")}</dd>
              {dims && (
                <>
                  <dt>{t("viewer.dimensions")}</dt>
                  <dd>{dims}</dd>
                </>
              )}
              <dt>{t("viewer.taken")}</dt>
              <dd>{formatDate(details.captureTime)}</dd>
              <dt>{t("viewer.added")}</dt>
              <dd>{formatDate(details.creationTime)}</dd>
              <dt>{t("viewer.modified")}</dt>
              <dd>{formatDate(details.modificationTime)}</dd>
              <dt>{t("viewer.size")}</dt>
              <dd>{formatBytes(details.size)}</dd>
              <dt>{t("viewer.onServer")}</dt>
              <dd>{formatBytes(details.storageSize)}</dd>
              {details.keyAuthor && authorShown(details.keyAuthor) && (
                <>
                  <dt>{t("nodeDetails.createdBy")}</dt>
                  <dd>{authorShown(details.keyAuthor)}</dd>
                </>
              )}
              {!albumUids && (
                <>
                  <dt>{t("viewer.albums")}</dt>
                  <dd>{details.albumCount}</dd>
                </>
              )}
              <dt>{t("viewer.shared")}</dt>
              <dd>
                {details.isSharedPublicly
                  ? t("viewer.sharedPublic")
                  : details.isShared
                    ? t("viewer.sharedPeople")
                    : t("viewer.sharedNo")}
              </dd>
              {details.sha1 && !details.keyAuthor && (
                <>
                  <dt>SHA-1</dt>
                  <dd className="lbx-mono">{details.sha1}</dd>
                </>
              )}
            </dl>
            </DetailsSection>
            {details.keyAuthor && (
              <DetailsSection id="advanced" title={t("nodeDetails.advanced")} folds>
                <dl>
                  <AdvancedRows
                    t={t}
                    item={{ name: details.name, folder: false }}
                    facts={details}
                    save={(path, sensitive) => rpc("photoDetailsSave", { uid: details.uid, path, sensitive })}
                  />
                </dl>
              </DetailsSection>
            )}
            <CameraSection
              uid={uid}
              nodeDevice={nodeDevice(details.extra)}
              ready={!isVideo && original?.uid === uid}
            />
            <PlaceSection
              place={claimedPlace ?? filePlace}
              onChange={
                onDateEditStarted
                  ? () => {
                      setDateFor(null);
                      setPlaceFor(uid);
                    }
                  : undefined
              }
            />
            {albumUids && onOpenAlbum && (
              <PhotoAlbums
                albumUids={albumUids}
                albums={albumList}
                busy={busy}
                onOpen={onOpenAlbum}
                onRemove={(a) => void leaveAlbum(a.uid)}
                onAdd={() => setPickingAlbum(true)}
              />
            )}
          </>
        )
      }
      detailsExtra={detailsExtra}
      stageExtra={
        motionKind ? (
          <MotionClip
            itemKey={uid}
            kind={motionKind}
            load={() => rpc<ClipPayload | null>("getMotionClip", { uid })}
          />
        ) : undefined
      }
    >
      {slideshowAt !== null && items && (
        <Slideshow
          items={items}
          start={slideshowAt}
          onExit={(stoppedAt) => {
            setSlideshowAt(null);
            if (stoppedAt !== index) onJump?.(stoppedAt);
          }}
        />
      )}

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

      {pickingAlbum && (
        <AlbumPicker
          count={1}
          busy={busy}
          onPick={(albumUid) => void addToAlbum(albumUid)}
          onCancel={() => setPickingAlbum(false)}
        />
      )}

      {sharing && (
        <ShareDialog
          nodeUid={uid}
          name={details?.name ?? ""}
          kind="photo"
          onClose={() => setSharing(false)}
          // The toolbar's share button lights up once something is shared, and the
          // details panel says so in words, so both follow the dialog.
          onChanged={() =>
            void rpc<Details>("getNodeDetails", { uid })
              .then(setDetails)
              .catch(() => {})
          }
        />
      )}

      {confirming && (
        <Confirm
          title={t("confirm.trashTitle")}
          message={t("confirm.trashName", { name: details?.name ?? t("confirm.thisPhoto") })}
          confirmLabel={t("confirm.trashConfirm")}
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void trash();
          }}
        />
      )}

      {confirmingRemove && (
        <Confirm
          title={t("confirm.removeTitle")}
          message={tn("confirm.removeCount", 1)}
          confirmLabel={t("confirm.removeConfirm")}
          onCancel={() => setConfirmingRemove(false)}
          onConfirm={() => {
            setConfirmingRemove(false);
            void removeFromAlbum();
          }}
        />
      )}

      {/* Saving writes a NEW timeline photo that takes over this one's albums, favourite, labels,
          date and place, as a copy or in this one's place. The caller reloads so it appears. */}
      {editingVideo && details && (
        <VideoEditor
          source={{ kind: "drive", uid, name: details.name, album }}
          onClose={() => setEditingVideo(false)}
          onSaved={(saved, outcome) => {
            setEditingVideo(false);
            warnAfterSave(outcome, "video");
            onEdited?.(saved[0]);
          }}
        />
      )}

      {editing && details && (
        <PhotoEditor
          sourceKey={uid}
          loadSource={() => cloudEditorSource(uid, {}, true)}
          choices={saveChoices(true)}
          saveEdit={(jpeg, src, _options, mode) =>
            saveCloudEdit(
              jpeg,
              {
                name: details.name,
                captureTime: src.captureTime,
                camera: src.camera,
                latitude: src.latitude,
                longitude: src.longitude,
              },
              album,
              { uid, mode },
            ).then((r) => ({
              result: r.uid,
              outcome: { mode: r.mode ?? "copy", ...(r.kept ? { kept: r.kept } : {}), ...(r.albumFailed ? { albumFailed: true } : {}) },
            }))
          }
          onClose={() => setEditing(false)}
          onSaved={(copy, outcome) => {
            setEditing(false);
            warnAfterSave(outcome, "photo");
            onEdited?.(copy ?? undefined);
          }}
        />
      )}

      {fullSizeUnavailable && !error && (
        <div className="lbx-fullsize" role="status" onClick={(e) => e.stopPropagation()}>
          <span className="lbx-fullsize-icon"><InfoIcon size={16} /></span>
          <span className="lbx-fullsize-text">{t("viewer.fullSizeUnavailable")}</span>
        </div>
      )}
    </ViewerShell>
  );
}
