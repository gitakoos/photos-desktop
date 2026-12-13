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

import { describe, expect, it } from "vitest";
import {
  assCues,
  channelLayout,
  copyQuery,
  copyTracks,
  needsCopy,
  sameCopy,
  webviewPlaysSound,
  cuesAt,
  cuesFromFile,
  cuesIn,
  decodeSubtitle,
  DEFAULT_PREFS,
  fileLanguage,
  firstChoice,
  languageName,
  normLang,
  readTrackPrefs,
  showsTracksButton,
  subtitleNamesBeside,
  trackName,
  tracksFrom,
  writeTrackPrefs,
  type NamedFile,
  type VideoTracks,
} from "./videoTracks";

const STREAMS = [
  { codec_type: "audio", codec_name: "aac", channels: 2, tags: { language: "eng", title: "English" }, disposition: { default: 1, forced: 0 } },
  { codec_type: "audio", codec_name: "ac3", channels: 6, tags: { language: "hun" }, disposition: { default: 0, forced: 0 } },
  { codec_type: "subtitle", codec_name: "subrip", tags: { language: "eng" }, disposition: { default: 0, forced: 0 } },
  { codec_type: "subtitle", codec_name: "dvb_subtitle", tags: { language: "ger" } },
  { codec_type: "subtitle", codec_name: "hdmv_pgs_subtitle", tags: { LANGUAGE: "ger" }, disposition: { forced: 1 } },
  { codec_type: "subtitle", codec_name: "ass", tags: { language: "hun" } },
];

const tracks: VideoTracks = tracksFrom(STREAMS);

describe("the tracks ffprobe lists", () => {
  it("number the sound tracks in file order", () => {
    expect(tracks.audio.map((a) => [a.n, a.codec, a.language, a.channels])).toEqual([
      [0, "aac", "en", 2],
      [1, "ac3", "hu", 6],
    ]);
  });

  it("keep the stream number of each subtitle shown, passing over one that cannot be shown", () => {
    expect(tracks.subtitles.map((s) => [s.n, s.codec, s.language, s.forced, s.picture])).toEqual([
      [0, "subrip", "en", false, false],
      [2, "hdmv_pgs_subtitle", "de", true, true],
      [3, "ass", "hu", false, false],
    ]);
  });

  it("are none for an answer that is no list", () => {
    expect(tracksFrom(null)).toEqual({ audio: [], subtitles: [] });
  });
});

describe("a track's language", () => {
  it("reads two- and three-letter codes, the bibliographic ones too", () => {
    expect(normLang("hun")).toBe("hu");
    expect(normLang("ger")).toBe("de");
    expect(normLang("pt-BR")).toBe("pt");
  });

  it("is none when it is unknown or not a code", () => {
    expect(normLang("und")).toBe("");
    expect(normLang("")).toBe("");
    expect(normLang("English")).toBe("");
  });

  it("is named in its own language", () => {
    expect(languageName("hu")).toBe("Magyar");
    expect(languageName("de")).toBe("Deutsch");
    expect(languageName("")).toBe("");
  });
});

describe("a track's name", () => {
  it("puts the language before the track's own title", () => {
    expect(trackName("Full", "hu", "Track 5")).toBe("Magyar · Full");
  });

  it("tells two tracks with the same title apart by language", () => {
    expect(trackName("Full", "en", "Track 6")).toBe("English · Full");
  });

  it("is the language alone when the title only repeats it", () => {
    expect(trackName("Magyar", "hu", "Track 2")).toBe("Magyar");
    expect(trackName("hu", "hu", "Track 2")).toBe("Magyar");
  });

  it("is the title alone when the track has no language", () => {
    expect(trackName("Commentary", "", "Track 3")).toBe("Commentary");
  });

  it("is numbered when it has neither title nor language", () => {
    expect(trackName("", "", "Track 4")).toBe("Track 4");
  });
});

describe("a sound track's channels", () => {
  it("name mono and stereo and count surround", () => {
    expect(channelLayout(1)).toEqual({ key: "viewer.tracksMono" });
    expect(channelLayout(2)).toEqual({ key: "viewer.tracksStereo" });
    expect(channelLayout(6)).toEqual({ text: "5.1" });
    expect(channelLayout(0)).toBeNull();
  });
});

describe("the subtitle files beside a video", () => {
  it("are those named after it, with anything after a dot", () => {
    expect(subtitleNamesBeside("Movie.mkv", ["Movie.srt", "Movie.hu.srt", "movie.EN.forced.ass", "Movie.mkv", "Movie2.srt", "Movie.txt"])).toEqual([
      "Movie.hu.srt",
      "Movie.srt",
      "movie.EN.forced.ass",
    ]);
  });

  it("say their language and whether they are forced in their names", () => {
    expect(fileLanguage("Movie.mkv", "Movie.hu.srt")).toEqual({ language: "hu", forced: false });
    expect(fileLanguage("Movie.mkv", "Movie.eng.forced.srt")).toEqual({ language: "en", forced: true });
    expect(fileLanguage("Movie.mkv", "Movie.srt")).toEqual({ language: "", forced: false });
  });
});

describe("cues", () => {
  it("are read from WebVTT, the last block held back until the text is complete", () => {
    const first = cuesIn("WEBVTT\n\n00:01.000 --> 00:02.500 align:start\nOne\n\n00:03.000 --> 00:04", false);
    expect(first).toEqual({ cues: [{ start: 1, end: 2.5, text: "One" }], rest: "00:03.000 --> 00:04" });
    expect(cuesIn(first.rest + ".000\nTwo\n", true).cues).toEqual([{ start: 3, end: 4, text: "Two" }]);
  });

  it("drop their styling and keep their lines", () => {
    expect(cuesIn("1\r\n01:00:01,250 --> 01:00:02,000\r\n<i>Hello</i> &amp; {\\an8}bye\r\nnext\r\n", true).cues).toEqual([
      { start: 3601.25, end: 3602, text: "Hello & bye\nnext" },
    ]);
  });

  it("pass over a block with no time or no text", () => {
    expect(cuesIn("NOTE hi\n\n00:01.000 --> 00:02.000\n\n", true).cues).toEqual([]);
  });

  it("are read from an ASS script's dialogue, in time order, without drawings", () => {
    const script = [
      "[Script Info]",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:10.00,0:00:12.50,Default,,0,0,0,,Later, with a comma",
      "Dialogue: 0,0:00:02.00,0:00:06.00,Default,,0,0,0,,{\\b1}Szia{\\b0}\\Nvilág\\hok",
      "Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\p1}m 0 0 l 10 10",
    ].join("\n");
    expect(assCues(script)).toEqual([
      { start: 2, end: 6, text: "Szia\nvilág ok" },
      { start: 10, end: 12.5, text: "Later, with a comma" },
    ]);
  });

  it("on screen are those whose time holds the moment", () => {
    const cues = [
      { start: 1, end: 3, text: "a" },
      { start: 2, end: 4, text: "b" },
    ];
    expect(cuesAt(cues, 2.5).map((c) => c.text)).toEqual(["a", "b"]);
    expect(cuesAt(cues, 3).map((c) => c.text)).toEqual(["b"]);
    expect(cuesAt(cues, 4)).toEqual([]);
  });
});

describe("a subtitle file's text", () => {
  it("is read as UTF-8 with or without its mark", () => {
    expect(decodeSubtitle(new Uint8Array([0xef, 0xbb, 0xbf, 0xc3, 0xa1]), "en")).toBe("á");
  });

  it("is read as UTF-16 by its mark", () => {
    expect(decodeSubtitle(new Uint8Array([0xff, 0xfe, 0x51, 0x01]), "en")).toBe("ő");
  });

  it("falls back to the Central European code page for a Hungarian reader", () => {
    expect(decodeSubtitle(new Uint8Array([0xf5, 0xfb]), "hu")).toBe("őű");
  });

  it("falls back to the Western code page otherwise", () => {
    expect(decodeSubtitle(new Uint8Array([0xe9]), "fr")).toBe("é");
  });

  it("gives cues by what it holds, SubRip or ASS", () => {
    const srt = new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHi\n");
    expect(cuesFromFile("a.srt", srt, "en")).toEqual([{ start: 1, end: 2, text: "Hi" }]);
    const ass = new TextEncoder().encode("[Script Info]\n[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,Hi\n");
    expect(cuesFromFile("a.srt", ass, "en")).toEqual([{ start: 1, end: 2, text: "Hi" }]);
  });
});

function memory(): Storage {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } as Storage;
}

describe("the track preferences kept on this computer", () => {
  it("come back as they were written", () => {
    const store = memory();
    writeTrackPrefs({ audioLang: "hu", subtitlesOn: true, subtitleLang: "en", size: "l" }, store);
    expect(readTrackPrefs(store)).toEqual({ audioLang: "hu", subtitlesOn: true, subtitleLang: "en", size: "l" });
  });

  it("are the defaults when none or broken ones are kept", () => {
    const store = memory();
    expect(readTrackPrefs(store)).toEqual(DEFAULT_PREFS);
    store.setItem("pfp-video-tracks", "{oops");
    expect(readTrackPrefs(store)).toEqual(DEFAULT_PREFS);
  });
});

describe("what a video starts with", () => {
  const none: NamedFile[] = [];

  it("plays the sound marked default with subtitles off", () => {
    const plain = tracksFrom(STREAMS.filter((s) => s.codec_type === "audio"));
    expect(firstChoice(plain, none, DEFAULT_PREFS)).toEqual({ audio: 0, subtitle: { kind: "off" } });
  });

  it("plays the sound in the language picked last time", () => {
    expect(firstChoice(tracks, none, { ...DEFAULT_PREFS, audioLang: "hu" }).audio).toBe(1);
  });

  it("shows a forced subtitle in the sound's language", () => {
    const german = tracksFrom([{ codec_type: "audio", codec_name: "aac", tags: { language: "ger" } }, ...STREAMS.slice(2)]);
    expect(firstChoice(german, none, DEFAULT_PREFS).subtitle).toEqual({ kind: "track", n: 2 });
  });

  it("does not show a forced subtitle in another language than the sound's", () => {
    expect(firstChoice(tracks, none, DEFAULT_PREFS).subtitle).toEqual({ kind: "off" });
  });

  it("shows the text subtitle in the language picked when they were on last time", () => {
    expect(firstChoice(tracks, none, { ...DEFAULT_PREFS, subtitlesOn: true, subtitleLang: "hu" }).subtitle).toEqual({ kind: "track", n: 3 });
  });

  it("falls back to a file beside the video in that language", () => {
    const files: NamedFile[] = [{ key: "k", name: "Movie.fr.srt", language: "fr", forced: false }];
    expect(firstChoice(tracks, files, { ...DEFAULT_PREFS, subtitlesOn: true, subtitleLang: "fr" }).subtitle).toEqual({ kind: "file", key: "k" });
  });
});

describe("what a converted copy carries", () => {
  it("is the chosen sound past the first and a picture subtitle to draw in", () => {
    expect(copyTracks({ audio: 1, subtitle: { kind: "track", n: 2 } }, tracks, false)).toEqual({ audio: 1, burn: 2, soundConverted: true });
  });

  it("leaves a text subtitle to the window and a sound it decodes to a player that switches it", () => {
    const aacTwice: VideoTracks = { ...tracks, audio: [tracks.audio[0], { ...tracks.audio[1], codec: "aac" }] };
    expect(copyTracks({ audio: 1, subtitle: { kind: "track", n: 0 } }, aacTwice, true)).toEqual({ audio: 0, burn: null });
  });

  it("converts a Dolby or DTS sound the webview cannot decode, even the first one", () => {
    const eac3: VideoTracks = { ...tracks, audio: [{ ...tracks.audio[0], codec: "eac3" }] };
    const copy = copyTracks({ audio: 0, subtitle: { kind: "off" } }, eac3, false);
    expect(copy).toEqual({ audio: 0, burn: null, soundConverted: true });
    expect(needsCopy(copy)).toBe(true);
  });

  it("does not switch a sound it must convert on the player, which would play it silent", () => {
    expect(copyTracks({ audio: 1, subtitle: { kind: "off" } }, tracks, true)).toEqual({ audio: 1, burn: null, soundConverted: true });
  });

  it("plays AAC, MP3, Opus, Vorbis and FLAC as they are", () => {
    expect(["aac", "mp3", "opus", "vorbis", "flac"].map(webviewPlaysSound)).toEqual([true, true, true, true, true]);
    expect(["ac3", "eac3", "dts", "truehd"].map(webviewPlaysSound)).toEqual([false, false, false, false]);
  });

  it("tells a copy whose sound is converted from one that is not", () => {
    expect(sameCopy({ audio: 0, burn: null }, { audio: 0, burn: null, soundConverted: true })).toBe(false);
    expect(sameCopy({ audio: 0, burn: null }, { audio: 0, burn: null })).toBe(true);
  });

  it("is said in the copy's address only when it differs from the video as it is", () => {
    expect(copyQuery({ audio: 0, burn: null })).toBe("");
    expect(copyQuery({ audio: 2, burn: 0 })).toBe("a=2&sub=0");
  });
});

describe("the tracks button", () => {
  it("shows for a second sound track, a subtitle, a file beside or a minute of video", () => {
    expect(showsTracksButton(tracks, [], 10)).toBe(true);
    expect(showsTracksButton({ audio: tracks.audio.slice(0, 1), subtitles: [] }, [{ key: "k", name: "a.srt" }], 10)).toBe(true);
    expect(showsTracksButton({ audio: tracks.audio.slice(0, 1), subtitles: [] }, [], 60)).toBe(true);
  });

  it("does not show for a short clip with one sound track", () => {
    expect(showsTracksButton({ audio: tracks.audio.slice(0, 1), subtitles: [] }, [], 59)).toBe(false);
    expect(showsTracksButton(null, [], 30)).toBe(false);
  });
});
