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

import type { Lang } from "./i18n";

export type AudioTrack = { n: number; codec: string; language: string; title: string; channels: number; isDefault: boolean };
/** A subtitle stream; `n` counts every subtitle stream, so it is the one `0:s:<n>` names. */
export type SubtitleTrack = { n: number; codec: string; language: string; title: string; forced: boolean; isDefault: boolean; picture: boolean };
export type VideoTracks = { audio: AudioTrack[]; subtitles: SubtitleTrack[] };
/** A subtitle file found beside the video or picked: `key` is how it is read again. */
export type SubtitleFile = { key: string; name: string; picked?: boolean };

const TEXT_CODECS = new Set(["subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text"]);
const PICTURE_CODECS = new Set(["hdmv_pgs_subtitle", "dvd_subtitle"]);

type Stream = {
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
};

function tag(s: Stream, name: string): string {
  const tags = s.tags ?? {};
  const key = Object.keys(tags).find((k) => k.toLowerCase() === name);
  return key ? String(tags[key]).trim() : "";
}

/** The sound tracks and the subtitles that can be shown, from ffprobe's streams in file order. */
export function tracksFrom(streams: unknown): VideoTracks {
  const list = (Array.isArray(streams) ? streams : []) as Stream[];
  const audio: AudioTrack[] = [];
  const subtitles: SubtitleTrack[] = [];
  let subtitleAt = 0;
  for (const s of list) {
    if (!s || typeof s !== "object") continue;
    const codec = String(s.codec_name ?? "");
    const isDefault = s.disposition?.default === 1;
    if (s.codec_type === "audio") {
      audio.push({ n: audio.length, codec, language: normLang(tag(s, "language")), title: tag(s, "title"), channels: Number(s.channels) || 0, isDefault });
    } else if (s.codec_type === "subtitle") {
      const n = subtitleAt++;
      if (!TEXT_CODECS.has(codec) && !PICTURE_CODECS.has(codec)) continue;
      const forced = s.disposition?.forced === 1;
      subtitles.push({ n, codec, language: normLang(tag(s, "language")), title: tag(s, "title"), forced, isDefault, picture: PICTURE_CODECS.has(codec) });
    }
  }
  return { audio, subtitles };
}

/** ISO 639-2 bibliographic codes, which Matroska files often carry, to the ones the web knows. */
const BIBLIOGRAPHIC: Record<string, string> = {
  alb: "sq", arm: "hy", baq: "eu", bur: "my", chi: "zh", cze: "cs", dut: "nl", fre: "fr", geo: "ka", ger: "de",
  gre: "el", ice: "is", mac: "mk", mao: "mi", may: "ms", per: "fa", rum: "ro", slo: "sk", tib: "bo", wel: "cy",
};

/** A track's language as a lower-case language code, "" when it has none or says it is unknown. */
export function normLang(code: string): string {
  const raw = code.trim().toLowerCase().split(/[-_]/)[0];
  if (!raw || raw === "und" || raw === "mul" || raw === "zxx" || !/^[a-z]{2,3}$/.test(raw)) return "";
  const known = BIBLIOGRAPHIC[raw] ?? raw;
  try {
    return Intl.getCanonicalLocales(known)[0].toLowerCase();
  } catch {
    return known;
  }
}

/** A language's name in that language, capitalised: "Magyar", "Deutsch". */
export function languageName(code: string): string {
  if (!code) return "";
  try {
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? "";
    return name && name.toLowerCase() !== code ? name.charAt(0).toLocaleUpperCase(code) + name.slice(1) : code;
  } catch {
    return code;
  }
}

/** A track's language followed by its own title ("Magyar · Full"), so two tracks with the same title tell apart. */
export function trackName(title: string, language: string, numbered: string): string {
  const lang = languageName(language);
  const own = title.trim();
  const sameAsLang = own.toLowerCase() === lang.toLowerCase() || own.toLowerCase() === language.toLowerCase();
  return [lang, sameAsLang ? "" : own].filter(Boolean).join(" · ") || numbered;
}

const AUDIO_CODECS: Record<string, string> = {
  aac: "AAC", ac3: "AC-3", eac3: "E-AC-3", dts: "DTS", mp3: "MP3", mp2: "MP2", opus: "Opus", vorbis: "Vorbis",
  flac: "FLAC", truehd: "TrueHD", alac: "ALAC", wmav2: "WMA", wmapro: "WMA Pro",
};

export function audioCodecName(codec: string): string {
  if (codec.startsWith("pcm_")) return "PCM";
  return AUDIO_CODECS[codec] ?? codec.toUpperCase();
}

/** The channel layout of a sound track: a key to translate for mono and stereo, the count for surround. */
export function channelLayout(channels: number): { key: string } | { text: string } | null {
  if (channels === 1) return { key: "viewer.tracksMono" };
  if (channels === 2) return { key: "viewer.tracksStereo" };
  if (channels === 6) return { text: "5.1" };
  if (channels === 8) return { text: "7.1" };
  return channels > 2 ? { text: String(channels) } : null;
}

// ---- Subtitle files ----

export const SUBTITLE_EXTENSIONS = ["srt", "vtt", "ass", "ssa"];

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function stemOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return (dot <= 0 ? name : name.slice(0, dot)).toLowerCase();
}

export const isSubtitleName = (name: string) => SUBTITLE_EXTENSIONS.includes(extensionOf(name));

/** The subtitle files among `names` that belong to the video `videoName`: `Movie.srt`, `Movie.hu.srt`, `Movie.en.forced.ass`. */
export function subtitleNamesBeside(videoName: string, names: string[]): string[] {
  const stem = stemOf(videoName);
  if (!stem) return [];
  return names.filter((n) => isSubtitleName(n) && n.toLowerCase().startsWith(stem + ".")).sort();
}

/** What a subtitle file's name says between the video's name and its type: its language, and whether it is forced. */
export function fileLanguage(videoName: string, fileName: string): { language: string; forced: boolean } {
  const stem = stemOf(videoName);
  const inner = stemOf(fileName).slice(stem.length).split(".").filter(Boolean);
  const forced = inner.includes("forced");
  const language = inner.map(normLang).find((l) => l !== "") ?? "";
  return { language, forced };
}

// ---- Cues ----

export type Cue = { start: number; end: number; text: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: " ", lrm: "‎", rlm: "‏", quot: '"', apos: "'" };

function plainText(text: string): string {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/&(amp|lt|gt|nbsp|lrm|rlm|quot|apos);/g, (_, e: string) => ENTITIES[e])
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
}

/** A cue time, `hh:mm:ss.mmm`, `mm:ss.mmm` or SubRip's `hh:mm:ss,mmm`, in seconds; NaN when it is not one. */
export function cueTime(text: string): number {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(text.trim());
  if (!m) return Number.NaN;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, "0")) / 1000;
}

function cueFromBlock(block: string): Cue | null {
  const lines = block.split("\n");
  const at = lines.findIndex((l) => l.includes("-->"));
  if (at < 0) return null;
  const [from, rest] = lines[at].split("-->");
  const start = cueTime(from);
  const end = cueTime((rest ?? "").trim().split(/\s+/)[0] ?? "");
  const text = plainText(lines.slice(at + 1).join("\n"));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !text) return null;
  return { start, end, text };
}

/** The whole cues in WebVTT or SubRip `text`, and the last block held back as `rest` unless `final`. */
export function cuesIn(text: string, final: boolean): { cues: Cue[]; rest: string } {
  const lines = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const blocks = lines.split(/\n{2,}/);
  const rest = final ? "" : (blocks.pop() ?? "");
  const cues = blocks.map((b) => cueFromBlock(b.trim())).filter((c): c is Cue => c !== null);
  return { cues, rest };
}

function assTime(text: string): number {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})[.](\d{1,2})$/.exec(text.trim());
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(2, "0")) / 100 : Number.NaN;
}

/** The dialogue of an ASS or SSA script, its styling and drawings left out. */
export function assCues(text: string): Cue[] {
  let format: string[] = [];
  let inEvents = false;
  const cues: Cue[] = [];
  for (const raw of text.replace(/^﻿/, "").split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inEvents = line.toLowerCase() === "[events]";
      continue;
    }
    if (!inEvents) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const kind = line.slice(0, colon).trim().toLowerCase();
    const body = line.slice(colon + 1);
    if (kind === "format") format = body.split(",").map((f) => f.trim().toLowerCase());
    if (kind !== "dialogue" || format.length === 0) continue;
    const fields = body.split(",");
    const values = [...fields.slice(0, format.length - 1), fields.slice(format.length - 1).join(",")].map((f) => f.trim());
    const field = (name: string) => values[format.indexOf(name)] ?? "";
    const dialogue = field("text");
    if (/\{[^}]*\\p[1-9]/.test(dialogue)) continue;
    const start = assTime(field("start"));
    const end = assTime(field("end"));
    const shown = plainText(dialogue.replace(/\\[Nn]/g, "\n").replace(/\\h/g, " "));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && shown) cues.push({ start, end, text: shown });
  }
  return cues.sort((a, b) => a.start - b.start);
}

const LEGACY_1250: ReadonlySet<Lang> = new Set(["hu", "cs", "sk", "pl", "sl"]);

/** A subtitle file's bytes as text: by its byte order mark, as UTF-8, else in the older code page of the app's language. */
export function decodeSubtitle(bytes: Uint8Array, lang: Lang): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder(LEGACY_1250.has(lang) ? "windows-1250" : "windows-1252").decode(bytes);
  }
}

/** The cues of a subtitle file named `name`, by what its text turns out to be. */
export function cuesFromFile(name: string, bytes: Uint8Array, lang: Lang): Cue[] {
  const text = decodeSubtitle(bytes, lang);
  if (/^\s*\[script info\]/i.test(text) || ["ass", "ssa"].includes(extensionOf(name))) return assCues(text);
  return cuesIn(text, true).cues.sort((a, b) => a.start - b.start);
}

/** The cues on screen at `atS` seconds. */
export function cuesAt(cues: Cue[], atS: number): Cue[] {
  return cues.filter((c) => c.start <= atS && atS < c.end);
}

// ---- What is chosen ----

export type SubtitleChoice = { kind: "off" } | { kind: "track"; n: number } | { kind: "file"; key: string };
export type TrackChoice = { audio: number; subtitle: SubtitleChoice };
export type SubtitleSize = "s" | "m" | "l";
export type TrackPrefs = { audioLang: string; subtitlesOn: boolean; subtitleLang: string; size: SubtitleSize };
/** A subtitle file with what its name says, for choosing one. */
export type NamedFile = SubtitleFile & { language: string; forced: boolean };

export const DEFAULT_PREFS: TrackPrefs = { audioLang: "", subtitlesOn: false, subtitleLang: "", size: "m" };
const PREFS_KEY = "pfp-video-tracks";

export function readTrackPrefs(store: Pick<Storage, "getItem"> = localStorage): TrackPrefs {
  try {
    const read = JSON.parse(store.getItem(PREFS_KEY) ?? "{}") as Partial<TrackPrefs>;
    return {
      audioLang: typeof read.audioLang === "string" ? read.audioLang : "",
      subtitlesOn: read.subtitlesOn === true,
      subtitleLang: typeof read.subtitleLang === "string" ? read.subtitleLang : "",
      size: read.size === "s" || read.size === "l" ? read.size : "m",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeTrackPrefs(prefs: TrackPrefs, store: Pick<Storage, "setItem"> = localStorage): void {
  try {
    store.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* a preference that cannot be kept is no reason to stop playing */
  }
}

/** Whether the video gets the tracks button: more than one sound track, any subtitle, or a minute or more. */
export function showsTracksButton(tracks: VideoTracks | null, files: SubtitleFile[], durationS: number): boolean {
  return (tracks !== null && (tracks.audio.length > 1 || tracks.subtitles.length > 0)) || files.length > 0 || durationS >= 60;
}

/** The sound in the language last picked (else default, else first), and a forced or last-picked subtitle. */
export function firstChoice(tracks: VideoTracks, files: NamedFile[], prefs: TrackPrefs): TrackChoice {
  const audio =
    tracks.audio.find((a) => prefs.audioLang !== "" && a.language === prefs.audioLang) ??
    tracks.audio.find((a) => a.isDefault) ??
    tracks.audio[0];
  const heard = audio?.language ?? "";
  const fits = (language: string) => language === "" || heard === "" || language === heard;
  const forced = tracks.subtitles.find((s) => s.forced && fits(s.language));
  const forcedFile = files.find((f) => f.forced && fits(f.language));
  const chosen = (): SubtitleChoice => {
    if (prefs.subtitlesOn && prefs.subtitleLang !== "") {
      const wanted = tracks.subtitles.filter((s) => !s.forced && s.language === prefs.subtitleLang);
      const track = wanted.find((s) => !s.picture) ?? wanted[0];
      if (track) return { kind: "track", n: track.n };
      const file = files.find((f) => !f.forced && f.language === prefs.subtitleLang);
      if (file) return { kind: "file", key: file.key };
    }
    if (forced) return { kind: "track", n: forced.n };
    if (forcedFile) return { kind: "file", key: forcedFile.key };
    return { kind: "off" };
  };
  return { audio: audio?.n ?? 0, subtitle: chosen() };
}

/** What the converted copy has to carry for a choice: the sound track past the first, a picture subtitle drawn in, and whether the sound must be converted. */
export type CopyTracks = { audio: number; burn: number | null; soundConverted?: boolean };
export const NO_COPY_TRACKS: CopyTracks = { audio: 0, burn: null };

/** Sound codecs the webview decodes; Dolby (AC-3, E-AC-3, TrueHD), DTS and the rest play only converted. */
const WEBVIEW_SOUND = new Set(["aac", "mp3", "opus", "vorbis", "flac"]);
export const webviewPlaysSound = (codec: string) => WEBVIEW_SOUND.has(codec.toLowerCase());

export function copyTracks(choice: TrackChoice, tracks: VideoTracks, nativeAudio: boolean): CopyTracks {
  const sub = choice.subtitle;
  const picture = sub.kind === "track" ? tracks.subtitles.find((s) => s.n === sub.n && s.picture) : undefined;
  const heard = tracks.audio.find((a) => a.n === choice.audio);
  const soundConverted = !!heard && !webviewPlaysSound(heard.codec);
  return { audio: nativeAudio && !soundConverted ? 0 : choice.audio, burn: picture ? picture.n : null, ...(soundConverted ? { soundConverted } : {}) };
}

export const sameCopy = (a: CopyTracks, b: CopyTracks) => a.audio === b.audio && a.burn === b.burn && !!a.soundConverted === !!b.soundConverted;

export const needsCopy = (c: CopyTracks | null | undefined) => !!c && (c.audio > 0 || c.burn !== null || !!c.soundConverted);

/** The query a converted copy's address carries for its tracks, "" for the first sound and no subtitle. */
export function copyQuery(c: CopyTracks | null | undefined): string {
  if (!c) return "";
  return [c.audio > 0 ? `a=${c.audio}` : "", c.burn !== null ? `sub=${c.burn}` : ""].filter(Boolean).join("&");
}
