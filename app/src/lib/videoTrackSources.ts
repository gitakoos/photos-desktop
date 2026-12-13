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
import { invoke } from "@tauri-apps/api/core";
import { rpc } from "./rpc";
import { fromBase64 } from "./filePreview";
import { myFilesApi } from "./myFilesApi";
import { translateNow } from "./i18n";
import { NO_COPY_TRACKS, subtitleNamesBeside, type CopyTracks, type SubtitleFile } from "./videoTracks";
import type { StageTracks, TextRead, TracksSource } from "../components/VideoTracks";

const isMatroska = (name: string, mime: string) => /\.(mkv|mka|webm)$/i.test(name) || /matroska/i.test(mime);

const pickFile = () => invoke<SubtitleFile | null>("pick_subtitle_file", { filterName: translateNow("viewer.tracksSubtitles") }).then((f) => (f ? { ...f, picked: true } : null));
const readPicked = (file: SubtitleFile) => invoke<string>("read_subtitle_file", { path: file.key }).then(fromBase64);

type Hosted = { path: string; name: string };
const fileOf = (f: Hosted): SubtitleFile => ({ key: f.path, name: f.name });

const PROBE_POLL_MS = 700;

/** The sidecar reads a video's tracks in the background: asked again until it stops answering "pending". */
export function probedTracks(uid: string, fromPlayer: () => boolean, signal: AbortSignal, ask = rpc): Promise<unknown[] | null> {
  return untilRead<unknown[] | null>("videoTracks", () => ({ uid, shared: fromPlayer() }), signal, ask);
}

/** How long a Drive video plays, read by the sidecar from the file when Drive keeps no length; null when it cannot say. */
export function probedLength(uid: string, signal: AbortSignal, ask = rpc): Promise<number | null> {
  return untilRead<number | null>("videoLength", () => ({ uid, shared: false }), signal, ask);
}

/** The length the converted stream's bar seeks by: `knownS` when Drive gave one, else the file's own once `ask` turns on. */
export function useVideoLength(uid: string, knownS: number, ask: boolean): number {
  const [read, setRead] = useState<{ uid: string; s: number } | null>(null);
  const known = knownS > 0;
  useEffect(() => {
    if (!ask || known) return;
    const stop = new AbortController();
    void probedLength(uid, stop.signal)
      .then((s) => setRead({ uid, s: s ?? 0 }))
      .catch(() => {});
    return () => stop.abort();
  }, [uid, ask, known]);
  return known ? knownS : read?.uid === uid ? read.s : 0;
}

async function untilRead<T>(method: string, params: () => Record<string, unknown>, signal: AbortSignal, ask: typeof rpc): Promise<T> {
  for (;;) {
    const answer = await ask<T | "pending">(method, params(), { signal });
    if (answer !== "pending") return answer;
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, PROBE_POLL_MS);
      signal.addEventListener("abort", stop, { once: true });
    });
  }
}

/** The tracks of a video in Drive, read by the sidecar; while `fromPlayer` says so, from the download the player already has. */
export function driveTracksSource(uid: string, name: string, mime: string, fromPlayer: () => boolean, beside: { uid: string; name: string }[] = []): TracksSource {
  const besideNames = new Set(subtitleNamesBeside(name, beside.map((b) => b.name)));
  const files: SubtitleFile[] = beside.filter((b) => besideNames.has(b.name)).map((b) => ({ key: `drive:${b.uid}`, name: b.name }));
  return {
    key: `drive:${uid}`,
    videoName: name,
    eager: isMatroska(name, mime) || files.length > 0,
    load: async (signal) => ({ streams: (await probedTracks(uid, fromPlayer, signal)) ?? [], files }),
    startSubtitle: (n) => rpc<string | null>("videoSubtitleStart", { uid, n, shared: fromPlayer() }),
    readSubtitle: (id, from) => rpc<TextRead | null>("videoSubtitleRead", { id, from }),
    stopSubtitle: (id) => void rpc("videoSubtitleStop", { id }).catch(() => {}),
    readFile: async (file) => {
      if (!file.key.startsWith("drive:")) return readPicked(file);
      const content = await myFilesApi.content(file.key.slice("drive:".length), "text");
      return fromBase64(content.base64);
    },
    pickFile,
  };
}

/** The tracks of a video on this computer, read by the host, with the subtitle files beside it. */
export function localTracksSource(path: string, name: string): TracksSource {
  return {
    key: `local:${path}`,
    videoName: name,
    eager: true,
    load: async () => {
      const read = await invoke<{ streams: unknown[]; files: Hosted[] }>("local_video_tracks", { path });
      return { streams: read.streams, files: read.files.map(fileOf) };
    },
    startSubtitle: (n) => invoke<string>("local_subtitle_start", { path, n }).catch(() => null),
    readSubtitle: (id, from) => invoke<TextRead | null>("local_subtitle_read", { id, from }),
    stopSubtitle: (id) => void invoke("local_subtitle_stop", { id }).catch(() => {}),
    readFile: readPicked,
    pickFile,
  };
}

/** The tracks a converted copy of the video `key` carries; `fail` goes back to the first sound and no drawn-in subtitle. */
export function useTrackCopy(key: string) {
  const [state, setState] = useState<{ key: string; tracks: CopyTracks; failures: number }>({ key, tracks: NO_COPY_TRACKS, failures: 0 });
  const tracks = state.key === key ? state.tracks : NO_COPY_TRACKS;
  const failures = state.key === key ? state.failures : 0;
  const set = useCallback((next: CopyTracks) => setState((s) => ({ key, tracks: next, failures: s.key === key ? s.failures : 0 })), [key]);
  const fail = useCallback(() => setState((s) => ({ key, tracks: NO_COPY_TRACKS, failures: (s.key === key ? s.failures : 0) + 1 })), [key]);
  return useMemo(() => ({ tracks, failures, set, fail }), [tracks, failures, set, fail]);
}

/** The stage's tracks part for a source, its copy state and what a change of copy does. */
export function stageTracks(source: TracksSource | null, failures: number, onCopy: StageTracks["onCopy"]): StageTracks | undefined {
  return source ? { source, failures, onCopy } : undefined;
}
