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

// How a video the Windows webview cannot play is played after all: the video as it is, then a
// copy the app's ffmpeg makes while it plays with what can be copied copied, then one with
// everything encoded, then the viewer's message. Linux plays through GStreamer and never converts.

/** Where a video is on that ladder. */
export type PlayStep = "native" | "converted" | "encoded" | "failed";

/** The step a video starts on: a copy at once for a type the webview says it cannot play. */
export function firstStep(nativeMayPlay: boolean, convertible: boolean): PlayStep {
  return convertible && !nativeMayPlay ? "converted" : "native";
}

/** The step after one that errored, or played with no picture. */
export function nextStep(step: PlayStep, convertible: boolean): PlayStep {
  if (step === "native") return convertible ? "converted" : "failed";
  if (step === "converted") return "encoded";
  return "failed";
}

export const isConverted = (step: PlayStep) => step === "converted" || step === "encoded";

/** A video on the ladder: its step, where its copy starts, and the start that last played on this step. */
export type Playing = { step: PlayStep; startS: number; playedS: number | null };

export const NATIVE: Playing = { step: "native", startS: 0, playedS: null };

/**
 * Where a video goes when it errors `atS` seconds into what the player was given, or plays with
 * no picture (`atS` 0). A copy that played before and fails at a new start goes back to the start
 * that played, which is a seek past what the file holds, not a copy that cannot play. Otherwise
 * the next step picks up where this one stopped.
 */
export function afterTrouble(p: Playing, atS: number, convertible: boolean): Playing {
  if (isConverted(p.step) && p.playedS !== null && p.playedS !== p.startS) return { ...p, startS: p.playedS };
  const at = Number.isFinite(atS) && atS > 0 ? atS : 0;
  return { step: nextStep(p.step, convertible), startS: p.step === "native" ? at : p.startS + at, playedS: null };
}

/** The video plays: on a copy, its start is one that plays. */
export function afterPlaying<T extends Playing>(p: T): T {
  return isConverted(p.step) && p.playedS !== p.startS ? { ...p, playedS: p.startS } : p;
}

/** A seek on a copy, kept a second short of the end, where a copy would hold nothing. */
export function seekTo<T extends Playing>(p: T, s: number, durationS: number): T {
  const end = durationS > 0 ? Math.max(0, durationS - 1) : Number.POSITIVE_INFINITY;
  return { ...p, startS: Math.min(Math.max(0, s), end) };
}

/** The media type the webview is asked about: a QuickTime or 3GP holds what an MP4 does, and the engine answers for MP4 only. */
function askedType(mime: string): string {
  return /^video\/(quicktime|3gpp2?|x-m4v)$/i.test(mime) ? "video/mp4" : mime;
}

/** Whether the webview may play a video of `mime` as it is; a type it does not know is tried. */
export function nativeMayPlay(mime: string, canPlayType: (type: string) => string): boolean {
  return !mime || canPlayType(askedType(mime)) !== "";
}

/** Whether the webview plays HEVC in an MP4, which then is copied rather than encoded. */
export function playsHevc(canPlayType: (type: string) => string): boolean {
  return canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') !== "";
}

/** The address of the converted copy at `base`, from `startS` seconds in, carrying `tracks` (see `copyQuery`). */
export function convertedUrl(base: string, step: PlayStep, startS: number, hevc: boolean, tracks = ""): string {
  const query = [`ss=${Math.max(0, startS).toFixed(3)}`, hevc ? "hevc=1" : "", step === "encoded" ? "enc=1" : "", tracks].filter(Boolean);
  return `${base}?${query.join("&")}`;
}

/**
 * Whether the player gave up on the video's own format rather than on getting it: a decode
 * failure or a source it does not support (MediaError 3 and 4), which a converted copy can mend.
 */
export const isFormatError = (code: number) => code === 3 || code === 4;

/** A video that plays with no picture: the sound of a picture the webview cannot decode. */
/** A track switch in flight: the address played when it was asked for, and whether it was playing then. */
export type TrackSwitch = { from: string; playing: boolean };

/** Whether a freshly loaded video starts: always, unless it is the copy a switch asked for while paused. */
export function startsOnLoad(pending: TrackSwitch | null, url: string): boolean {
  return !pending || pending.from === url || pending.playing;
}

export const playsWithoutPicture = (video: { videoWidth: number; videoHeight: number }) =>
  video.videoWidth === 0 || video.videoHeight === 0;

/** The largest video fetched whole into memory when its stream and copies would not play; the sidecar refuses more. */
export const WHOLE_VIDEO_MAX = 150 * 1024 * 1024;

/** Whether a video of `size` bytes may be fetched whole; an unknown size is not. */
export function fitsWhole(size: number | null | undefined): boolean {
  return typeof size === "number" && size > 0 && size <= WHOLE_VIDEO_MAX;
}

/** Ends the download of a `<video>` let go of: a removed element otherwise keeps its connection, and the sidecar its converter, until it is collected. */
export function releaseMedia(video: HTMLMediaElement | null): void {
  if (!video) return;
  video.pause();
  video.removeAttribute("src");
  video.load();
}
