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

import { useEffect, useState, type ReactNode } from "react";
import { myFilesApi } from "../lib/myFilesApi";
import { videoStreamUrl } from "../lib/thumbStore";
import { useT } from "../lib/i18n";
import { VideoControls } from "./VideoControls";
import "../styles/Lightbox.css";

/** A sound of My files, streamed as its videos are, under the same control bar the videos have. */
export default function AudioPlayer({ uid, name, icon }: { uid: string; name: string; icon: ReactNode }) {
  const t = useT();
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(null);
    setFailed(false);
    const stop = new AbortController();
    myFilesApi
      .video(uid, stop.signal)
      .then(() => {
        if (stop.signal.aborted) return;
        const url = videoStreamUrl(uid);
        if (url) setSrc(url);
        else setFailed(true);
      })
      .catch(() => !stop.signal.aborted && setFailed(true));
    return () => stop.abort();
  }, [uid]);

  return (
    <div className="dv-audio" onClick={(e) => e.stopPropagation()}>
      <span className="dv-audio-ico">{icon}</span>
      <div className="dv-audio-name" title={name}>
        {name}
      </div>
      {failed ? (
        <div className="dv-audio-error">{t("myFilesView.audioError")}</div>
      ) : (
        <VideoControls video={audio} docked />
      )}
      {src && !failed && <audio ref={setAudio} src={src} preload="metadata" autoPlay onError={() => setFailed(true)} />}
    </div>
  );
}
