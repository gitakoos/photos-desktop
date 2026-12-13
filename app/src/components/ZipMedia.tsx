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

import { useEffect, useMemo, useRef, useState } from "react";
import { StageVideoControls } from "./VideoTracks";
import { isWindows } from "../lib/platform";
import { videoConvertUrl, videoStreamUrl, useThumbServerBase } from "../lib/thumbStore";
import {
  NATIVE,
  afterPlaying,
  afterTrouble,
  convertedUrl,
  firstStep,
  isConverted,
  nativeMayPlay,
  playsHevc,
  playsWithoutPicture,
  releaseMedia,
  seekTo,
  type Playing,
} from "../lib/videoPlayback";
import { copyQuery, needsCopy, sameCopy, type CopyTracks } from "../lib/videoTracks";
import { driveTracksSource, stageTracks, useTrackCopy, useVideoLength } from "../lib/videoTrackSources";

const canPlayType = (type: string) => document.createElement("video").canPlayType(type);

/** A photo, video or sound of a zip, read in ranges from the thumbnail server under the id it was let in by. */
export function ZipMediaShown({
  id,
  show,
  mediaType,
  name,
  durationMs,
  zoom,
  onFailed,
}: {
  id: string;
  show: "image" | "video" | "audio";
  mediaType: string;
  name: string;
  durationMs: number | null;
  zoom: number;
  onFailed: () => void;
}) {
  const base = useThumbServerBase();
  const url = base ? videoStreamUrl(id) : null;
  if (!url) return null;
  if (show === "image") {
    return (
      <div className="dv-scroll dv-zip-media">
        <img src={url} alt={name} style={{ zoom }} decoding="async" onError={onFailed} />
      </div>
    );
  }
  if (show === "audio") {
    return (
      <div className="dv-zip-media">
        <audio src={url} controls preload="metadata" onError={onFailed} />
      </div>
    );
  }
  return <ZipVideo id={id} mediaType={mediaType} name={name} durationS={(durationMs ?? 0) / 1000} onFailed={onFailed} />;
}

/** A video of a zip on the viewer's ladder: as it is, then a copy made while it plays on Windows or for a chosen track. */
function ZipVideo({ id, mediaType, name, durationS: knownS, onFailed }: { id: string; mediaType: string; name: string; durationS: number; onFailed: () => void }) {
  const [play, setPlay] = useState<Playing>(() => ({ ...NATIVE, step: firstStep(nativeMayPlay(mediaType, canPlayType), isWindows) }));
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  useEffect(() => () => releaseMedia(video), [video]);
  const trackCopy = useTrackCopy(id);
  const copiesTracks = needsCopy(trackCopy.tracks);
  const convertible = isWindows || copiesTracks;
  const converting = convertible && isConverted(play.step);
  const durationS = useVideoLength(id, knownS, converting);
  const convertingRef = useRef(converting);
  convertingRef.current = converting;
  const tracksSource = useMemo(() => driveTracksSource(id, name, mediaType, () => !convertingRef.current), [id, name, mediaType]);

  const convertBase = videoConvertUrl(id);
  const url =
    play.step === "failed"
      ? null
      : converting && convertBase
        ? convertedUrl(convertBase, play.step, play.startS, playsHevc(canPlayType), copyQuery(trackCopy.tracks))
        : videoStreamUrl(id);

  function afterTracks(copied: boolean, atS: number) {
    if (copied || (isWindows && !nativeMayPlay(mediaType, canPlayType))) {
      setPlay({ step: play.step === "encoded" ? "encoded" : "converted", startS: atS, playedS: null });
    } else {
      setPlay(NATIVE);
      setResumeAt(atS);
    }
  }

  function playTracks(next: CopyTracks, atS: number) {
    const was = trackCopy.tracks;
    if (sameCopy(was, next)) return;
    trackCopy.set(next);
    afterTracks(needsCopy(next), atS);
  }

  function playDown(atS = 0) {
    const next = afterTrouble(play, atS, convertible);
    if (next.step === "failed" && copiesTracks) {
      trackCopy.fail();
      afterTracks(false, play.startS + (Number.isFinite(atS) && atS > 0 ? atS : 0));
      return;
    }
    setPlay(next);
    if (next.step === "failed") onFailed();
  }

  return (
    <div className="dv-zip-media dv-zip-video">
      {url && (
        <video
          key={url}
          ref={setVideo}
          src={url}
          preload="metadata"
          disablePictureInPicture
          onContextMenu={(e) => e.preventDefault()}
          onLoadedMetadata={(e) => {
            if (resumeAt) e.currentTarget.currentTime = resumeAt;
            void e.currentTarget.play().catch(() => {});
          }}
          onError={(e) => playDown(e.currentTarget.currentTime || 0)}
          onPlaying={(e) => {
            if (convertible && playsWithoutPicture(e.currentTarget)) return playDown();
            setPlay((p) => afterPlaying(p));
            setResumeAt(null);
          }}
        />
      )}
      <StageVideoControls
        video={video}
        timeline={converting ? { offsetS: play.startS, durationS, seek: (s) => setPlay((p) => seekTo(p, s, durationS)) } : undefined}
        tracks={stageTracks(tracksSource, trackCopy.failures, playTracks)}
      />
    </div>
  );
}
