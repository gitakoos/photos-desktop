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

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, ClosedCaptionIcon, ClosedCaptionOffIcon, CloseIcon, FileIcon } from "./icons";
import { VideoControls, type VideoTimeline } from "./VideoControls";
import { useLang, useT } from "../lib/i18n";
import {
  audioCodecName,
  channelLayout,
  copyTracks,
  needsCopy,
  cuesAt,
  cuesFromFile,
  cuesIn,
  fileLanguage,
  firstChoice,
  trackName,
  readTrackPrefs,
  showsTracksButton,
  tracksFrom,
  writeTrackPrefs,
  type CopyTracks,
  type Cue,
  type NamedFile,
  type SubtitleChoice,
  type SubtitleFile,
  type SubtitleSize,
  type TrackChoice,
  type TrackPrefs,
  type VideoTracks,
} from "../lib/videoTracks";
import "../styles/VideoTracks.css";

/** What a subtitle job has written past the place asked for. */
export type TextRead = { text: string; next: number; done: boolean; failed: boolean };

/** Where the tracks of one video are read from: the sidecar for a Drive video, the host for a file here. */
export type TracksSource = {
  key: string;
  videoName: string;
  /** Read at once, even for a short clip: a file here, or a Matroska one. */
  eager: boolean;
  load: (signal: AbortSignal) => Promise<{ streams: unknown[]; files: SubtitleFile[] }>;
  startSubtitle: (n: number) => Promise<string | null>;
  readSubtitle: (id: string, from: number) => Promise<TextRead | null>;
  stopSubtitle: (id: string) => void;
  readFile: (file: SubtitleFile) => Promise<Uint8Array>;
  pickFile: () => Promise<SubtitleFile | null>;
};

/** A video stage's tracks: where they come from, how often a copy with chosen tracks failed, and how to ask for one. */
export type StageTracks = { source: TracksSource; failures: number; onCopy: (tracks: CopyTracks, atS: number) => void };

type Page = "main" | "audio" | "subs" | "size";
const POLL_MS = 700;
const SHORT_WAIT_MS = 1200;

type NativeAudio = { length: number; [i: number]: { enabled: boolean } };
const nativeAudioOf = (video: HTMLMediaElement | null) => (video as unknown as { audioTracks?: NativeAudio } | null)?.audioTracks;

/** The viewer's video bar with the tracks button and menu, and the subtitles drawn over the picture. */
export function StageVideoControls({
  video,
  timeline,
  tracks,
  onSwitch,
}: {
  video: HTMLMediaElement | null;
  timeline?: VideoTimeline;
  tracks?: StageTracks;
  onSwitch?: (playing: boolean) => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const source = tracks?.source ?? null;
  const key = source?.key ?? "";
  const [found, setFound] = useState<{ key: string; tracks: VideoTracks; files: NamedFile[] } | null>(null);
  const [choice, setChoice] = useState<{ key: string; c: TrackChoice } | null>(null);
  const [prefs, setPrefs] = useState<TrackPrefs>(() => readTrackPrefs());
  const [page, setPage] = useState<Page | null>(null);
  const [turn, setTurn] = useState<"" | " vt-on" | " vt-back">("");
  const [cues, setCues] = useState<{ key: string; list: Cue[] } | null>(null);
  const [shown, setShown] = useState("");
  const [durationS, setDurationS] = useState(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const here = found?.key === key ? found : null;
  const chosen = choice?.key === key ? choice.c : null;
  const nowS = useCallback(() => (timelineRef.current?.offsetS ?? 0) + (video?.currentTime ?? 0), [video]);
  const nowRef = useRef(nowS);
  nowRef.current = nowS;
  const nativeAudio = (count: number) => (nativeAudioOf(video)?.length ?? 0) === count && count > 1;

  useEffect(() => {
    setPage(null);
    setShown("");
  }, [key]);

  // How long it runs: the copy's length when one plays, else the element's.
  useEffect(() => {
    if (!video) return;
    const read = () => {
      const tl = timelineRef.current?.durationS ?? 0;
      const own = Number.isFinite(video.duration) ? video.duration : 0;
      setDurationS(Math.max(tl, own));
    };
    read();
    video.addEventListener("loadedmetadata", read);
    video.addEventListener("durationchange", read);
    return () => {
      video.removeEventListener("loadedmetadata", read);
      video.removeEventListener("durationchange", read);
    };
  }, [video, timeline?.durationS]);

  const apply = useCallback(
    (next: TrackChoice, list: VideoTracks, startS: number) => {
      const native = nativeAudioOf(video);
      if (native && native.length === list.audio.length && list.audio.length > 1) {
        for (let i = 0; i < native.length; i++) native[i].enabled = i === next.audio;
      }
      tracks?.onCopy(copyTracks(next, list, nativeAudio(list.audio.length)), startS);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [video, tracks?.onCopy],
  );

  // Read once per video: at once when eager, else only once it is known to run a minute or more.
  const wanted = !!source && (source.eager || durationS >= 60);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    if (!source || !wanted || found?.key === source.key) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      source
        .load(stop.signal)
        .then(({ streams, files }) => {
          if (stop.signal.aborted) return;
          const list = tracksFrom(streams);
          const named = files.map((f) => ({ ...f, ...fileLanguage(source.videoName, f.name) }));
          setFound({ key: source.key, tracks: list, files: named });
          const first = firstChoice(list, named, readTrackPrefs());
          setChoice({ key: source.key, c: first });
          const copy = copyTracks(first, list, false);
          if (needsCopy(copy)) applyRef.current(first, list, nowRef.current());
        })
        .catch(() => {
          if (!stop.signal.aborted) setFound({ key: source.key, tracks: { audio: [], subtitles: [] }, files: [] });
        });
    }, source.eager ? 0 : SHORT_WAIT_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [source, wanted, found?.key]);

  // A copy with the chosen tracks that would not play: the first sound and no drawn-in subtitle again.
  const failures = tracks?.failures ?? 0;
  const seenFailures = useRef(failures);
  useEffect(() => {
    const grew = failures > seenFailures.current;
    seenFailures.current = failures;
    if (!grew) return;
    setChoice((c) => {
      if (!c || !here) return c;
      const sub = c.c.subtitle;
      const picture = sub.kind === "track" && here.tracks.subtitles.some((s) => s.n === sub.n && s.picture);
      return { key: c.key, c: { audio: 0, subtitle: picture ? { kind: "off" } : sub } };
    });
  }, [failures, here]);

  // The text subtitle chosen, read in as the video plays or from its file.
  const subtitle = chosen?.subtitle ?? null;
  const subKey = subtitle ? JSON.stringify(subtitle) : "";
  useEffect(() => {
    setCues(null);
    if (!source || !here || !subtitle || subtitle.kind === "off") return;
    const cueKey = `${source.key}|${subKey}`;
    let cancelled = false;
    if (subtitle.kind === "file") {
      const file = here.files.find((f) => f.key === subtitle.key);
      if (!file) return;
      void source
        .readFile(file)
        .then((bytes) => {
          if (!cancelled) setCues({ key: cueKey, list: cuesFromFile(file.name, bytes, lang) });
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    const track = here.tracks.subtitles.find((s) => s.n === subtitle.n);
    if (!track || track.picture) return;
    let id: string | null = null;
    let from = 0;
    let rest = "";
    let list: Cue[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (cancelled || !id) return;
      const read = await source.readSubtitle(id, from).catch(() => null);
      if (cancelled) return;
      if (!read) return;
      from = read.next;
      const parsed = cuesIn(rest + read.text, read.done);
      rest = parsed.rest;
      if (parsed.cues.length > 0) {
        list = [...list, ...parsed.cues];
        setCues({ key: cueKey, list });
      }
      if (!read.done) timer = setTimeout(() => void poll(), POLL_MS);
    };
    void source.startSubtitle(track.n).then((started) => {
      if (cancelled) {
        if (started) source.stopSubtitle(started);
        return;
      }
      id = started;
      void poll();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (id) source.stopSubtitle(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, here, subKey, lang]);

  // The cue on screen, followed while the video plays and at every seek.
  const cueList = cues && source && cues.key === `${source.key}|${subKey}` ? cues.list : null;
  useEffect(() => {
    if (!video || !cueList) {
      setShown("");
      return;
    }
    const show = () => setShown(cuesAt(cueList, nowS()).map((c) => c.text).join("\n"));
    show();
    const timer = setInterval(show, 200);
    video.addEventListener("seeked", show);
    return () => {
      clearInterval(timer);
      video.removeEventListener("seeked", show);
    };
  }, [video, cueList, nowS]);

  // Closed by a click outside it or Escape, which then does not close the viewer.
  useEffect(() => {
    if (!page) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current && !menuRef.current.contains(target) && !(target as HTMLElement).closest?.(".vt-btn")) setPage(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setPage(null);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [page]);

  const savePrefs = (next: TrackPrefs) => {
    setPrefs(next);
    writeTrackPrefs(next);
  };

  const choose = (next: TrackChoice) => {
    if (!here) return;
    const before = chosen ? copyTracks(chosen, here.tracks, nativeAudio(here.tracks.audio.length)) : null;
    const after = copyTracks(next, here.tracks, nativeAudio(here.tracks.audio.length));
    setChoice({ key, c: next });
    onSwitch?.(!!video && !video.paused);
    if (!before || before.audio !== after.audio || before.burn !== after.burn || before.soundConverted !== after.soundConverted || next.audio !== chosen?.audio) apply(next, here.tracks, nowS());
  };

  const pickAudio = (n: number) => {
    if (!here || !chosen) return;
    const language = here.tracks.audio.find((a) => a.n === n)?.language ?? "";
    if (language) savePrefs({ ...prefs, audioLang: language });
    choose({ ...chosen, audio: n });
  };

  const pickSubtitle = (subtitle: SubtitleChoice, language: string, forced: boolean) => {
    if (!here || !chosen) return;
    if (subtitle.kind === "off") savePrefs({ ...prefs, subtitlesOn: false });
    else if (!forced) savePrefs({ ...prefs, subtitlesOn: true, subtitleLang: language || prefs.subtitleLang });
    choose({ ...chosen, subtitle });
  };

  const loadFile = async () => {
    if (!source) return;
    const file = await source.pickFile().catch(() => null);
    if (!file || !here) return;
    const named: NamedFile = { ...file, picked: true, language: "", forced: false };
    setFound((f) => (f && f.key === key ? { ...f, files: [...f.files.filter((x) => x.key !== file.key), named] } : f));
    if (chosen) choose({ ...chosen, subtitle: { kind: "file", key: file.key } });
  };

  const open = (next: Page) => {
    setTurn(next === "main" ? (page && page !== "main" ? " vt-back" : "") : " vt-on");
    setPage(next);
  };

  const showsButton = !!source && !!here && !!chosen && showsTracksButton(here.tracks, here.files, durationS);
  const subtitlesOn = !!chosen && chosen.subtitle.kind !== "off";

  const audioLabel = (n: number) => {
    const a = here?.tracks.audio.find((x) => x.n === n);
    return a ? trackName(a.title, a.language, t("viewer.tracksNumbered", { n: n + 1 })) : "";
  };
  const audioDetail = (n: number) => {
    const a = here?.tracks.audio.find((x) => x.n === n);
    if (!a) return "";
    const layout = channelLayout(a.channels);
    const named = layout ? ("key" in layout ? t(layout.key) : layout.text) : "";
    return [audioCodecName(a.codec), named].filter(Boolean).join(", ");
  };
  const subtitleLabel = (sub: SubtitleChoice): string => {
    if (sub.kind === "off") return t("viewer.tracksOff");
    if (sub.kind === "file") return here?.files.find((f) => f.key === sub.key)?.name ?? "";
    const s = here?.tracks.subtitles.find((x) => x.n === sub.n);
    if (!s) return "";
    const name = trackName(s.title, s.language, t("viewer.tracksNumbered", { n: s.n + 1 }));
    return s.forced ? t("viewer.tracksForced", { name }) : name;
  };
  const sizeLabel = (s: SubtitleSize) => t(s === "s" ? "viewer.tracksSmall" : s === "l" ? "viewer.tracksLarge" : "viewer.tracksMedium");
  const same = (a: SubtitleChoice, b: SubtitleChoice) =>
    a.kind === b.kind && (a.kind !== "track" || a.n === (b as { n: number }).n) && (a.kind !== "file" || a.key === (b as { key: string }).key);

  const head = (title: string, back: boolean) => (
    <div className="vt-head">
      {back && (
        <button type="button" className="vt-x" onClick={() => open("main")} title={t("common.back")} aria-label={t("common.back")}>
          <ChevronLeftIcon size={16} />
        </button>
      )}
      <span className="vt-title">{title}</span>
      <button type="button" className="vt-x" onClick={() => setPage(null)} title={t("common.close")} aria-label={t("common.close")}>
        <CloseIcon size={14} />
      </button>
    </div>
  );
  const item = (key: string, label: string, detail: string, selected: boolean, onPick: () => void) => (
    <button type="button" key={key} className={`vt-it${selected ? " sel" : ""}`} onClick={onPick}>
      <span className="vt-ck">
        <CheckIcon size={16} />
      </span>
      <span className="vt-t">{label}</span>
      {detail && <span className="vt-d">{detail}</span>}
    </button>
  );
  const nav = (to: Page, label: string, value: string) => (
    <button type="button" className="vt-nav" onClick={() => open(to)}>
      <span className="vt-k">{label}</span>
      <span className="vt-v">{value}</span>
      <ChevronRightIcon size={16} />
    </button>
  );

  const menu = page;
  const extra =
    showsButton && here && chosen ? (
      <>
        <button
          type="button"
          className={`lbx-vbtn vt-btn${subtitlesOn ? " on" : ""}`}
          onClick={() => (page ? setPage(null) : open("main"))}
          title={t("viewer.tracks")}
          aria-label={t("viewer.tracks")}
          aria-expanded={!!page}
        >
          {subtitlesOn ? <ClosedCaptionIcon size={17} /> : <ClosedCaptionOffIcon size={17} />}
        </button>
        {menu && (
          <div className="vt-menu" ref={menuRef} role="dialog" aria-label={t("viewer.tracks")}>
            {menu === "main" && (
              <div key="main" className={`vt-page${turn}`}>
                {head(t("viewer.tracks"), false)}
                {nav("audio", t("viewer.tracksAudio"), audioLabel(chosen.audio))}
                {nav("subs", t("viewer.tracksSubtitles"), subtitleLabel(chosen.subtitle))}
                {nav("size", t("viewer.tracksSize"), sizeLabel(prefs.size))}
              </div>
            )}
            {menu === "audio" && (
              <div key="audio" className={`vt-page${turn}`}>
                {head(t("viewer.tracksAudio"), true)}
                {here.tracks.audio.map((a) => item(`a${a.n}`, audioLabel(a.n), audioDetail(a.n), a.n === chosen.audio, () => pickAudio(a.n)))}
              </div>
            )}
            {menu === "subs" && (
              <div key="subs" className={`vt-page${turn}`}>
                {head(t("viewer.tracksSubtitles"), true)}
                {item("off", t("viewer.tracksOff"), "", chosen.subtitle.kind === "off", () => pickSubtitle({ kind: "off" }, "", false))}
                {here.tracks.subtitles.map((s) => {
                  const sub: SubtitleChoice = { kind: "track", n: s.n };
                  return item(`s${s.n}`, subtitleLabel(sub), t("viewer.tracksInVideo"), same(sub, chosen.subtitle), () => pickSubtitle(sub, s.language, s.forced));
                })}
                {here.files.map((f) => {
                  const sub: SubtitleChoice = { kind: "file", key: f.key };
                  return item(`f${f.key}`, f.name, f.picked ? "" : t("viewer.tracksBeside"), same(sub, chosen.subtitle), () => pickSubtitle(sub, f.language, f.forced));
                })}
                <button type="button" className="vt-it vt-load" onClick={() => void loadFile()}>
                  <span className="vt-ck">
                    <FileIcon size={16} />
                  </span>
                  <span className="vt-t">{t("viewer.tracksLoad")}</span>
                </button>
              </div>
            )}
            {menu === "size" && (
              <div key="size" className={`vt-page${turn}`}>
                {head(t("viewer.tracksSize"), true)}
                {(["s", "m", "l"] as const).map((s) => item(s, sizeLabel(s), "", prefs.size === s, () => savePrefs({ ...prefs, size: s })))}
              </div>
            )}
          </div>
        )}
      </>
    ) : null;

  return (
    <>
      {shown && (
        <div className={`vt-cue vt-${prefs.size}`} aria-live="off">
          <span>{shown}</span>
        </div>
      )}
      <VideoControls video={video} timeline={timeline} extra={extra} hold={!!page} />
    </>
  );
}
