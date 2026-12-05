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
  NATIVE,
  afterPlaying,
  afterTrouble,
  convertedUrl,
  firstStep,
  isFormatError,
  nativeMayPlay,
  nextStep,
  playsHevc,
  playsWithoutPicture,
  seekTo,
} from "./videoPlayback";

const chromium = (type: string) => (/^video\/(mp4|webm)/.test(type) ? "maybe" : "");

describe("the playback ladder", () => {
  it("starts on the video itself for a type the webview plays", () => {
    expect(firstStep(true, true)).toBe("native");
  });

  it("starts on a converted copy for a type the webview says it cannot play", () => {
    expect(firstStep(false, true)).toBe("converted");
  });

  it("never converts where conversion is not offered", () => {
    expect(firstStep(false, false)).toBe("native");
    expect(nextStep("native", false)).toBe("failed");
  });

  it("goes from the video to a copy, to an encode, to the message", () => {
    expect(nextStep("native", true)).toBe("converted");
    expect(nextStep("converted", true)).toBe("encoded");
    expect(nextStep("encoded", true)).toBe("failed");
    expect(nextStep("failed", true)).toBe("failed");
  });
});

describe("trouble on the ladder", () => {
  it("moves a video that failed as it is to a copy from where it had got to", () => {
    expect(afterTrouble({ step: "native", startS: 0, playedS: null }, 12.5, true)).toEqual({ step: "converted", startS: 12.5, playedS: null });
  });

  it("moves a copy that failed to an encode from where the copy had got to", () => {
    expect(afterTrouble({ step: "converted", startS: 30, playedS: 30 }, 4, true)).toEqual({ step: "encoded", startS: 34, playedS: null });
  });

  it("sends a copy that played and fails at a new start back to the start that played", () => {
    expect(afterTrouble({ step: "encoded", startS: 95, playedS: 20 }, 0, true)).toEqual({ step: "encoded", startS: 20, playedS: 20 });
  });

  it("ends at the message when an encode fails where it last played", () => {
    expect(afterTrouble({ step: "encoded", startS: 20, playedS: 20 }, 0, true).step).toBe("failed");
  });

  it("takes a position the player could not give as the start", () => {
    expect(afterTrouble(NATIVE, Number.NaN, true)).toEqual({ step: "converted", startS: 0, playedS: null });
  });

  it("remembers the start a copy played from, and leaves the video as it is alone", () => {
    expect(afterPlaying({ step: "converted", startS: 8, playedS: null })).toEqual({ step: "converted", startS: 8, playedS: 8 });
    expect(afterPlaying(NATIVE)).toBe(NATIVE);
  });
});

describe("a seek on a copy", () => {
  it("starts the copy where the slider was let go", () => {
    expect(seekTo({ step: "converted", startS: 0, playedS: 0 }, 42, 120)).toEqual({ step: "converted", startS: 42, playedS: 0 });
  });

  it("stays a second short of the end and never before the beginning", () => {
    expect(seekTo(NATIVE, 120, 120).startS).toBe(119);
    expect(seekTo(NATIVE, -5, 120).startS).toBe(0);
    expect(seekTo(NATIVE, 0.5, 0.8).startS).toBe(0);
  });

  it("is not held back when the length is not known", () => {
    expect(seekTo(NATIVE, 500, 0).startS).toBe(500);
  });
});

describe("what the webview is asked", () => {
  it("asks for an MP4 for a QuickTime or 3GP video, which hold the same streams", () => {
    expect(nativeMayPlay("video/quicktime", chromium)).toBe(true);
    expect(nativeMayPlay("video/3gpp", chromium)).toBe(true);
    expect(nativeMayPlay("video/3gpp2", chromium)).toBe(true);
  });

  it("knows a Windows Media, MPEG or transport stream video is not played as it is", () => {
    expect(nativeMayPlay("video/x-ms-wmv", chromium)).toBe(false);
    expect(nativeMayPlay("video/mpeg", chromium)).toBe(false);
    expect(nativeMayPlay("video/mp2t", chromium)).toBe(false);
  });

  it("tries a video whose type is not known", () => {
    expect(nativeMayPlay("", chromium)).toBe(true);
  });

  it("copies HEVC only where the webview says it plays it", () => {
    expect(playsHevc((t) => (t.includes("hvc1") ? "probably" : ""))).toBe(true);
    expect(playsHevc(() => "")).toBe(false);
  });
});

describe("the converted copy's address", () => {
  it("asks for the start, HEVC playback and an encode", () => {
    expect(convertedUrl("http://127.0.0.1:5/t/k/u/c", "converted", 0, false)).toBe("http://127.0.0.1:5/t/k/u/c?ss=0.000");
    expect(convertedUrl("http://127.0.0.1:5/c/k/id", "encoded", 61.5, true)).toBe("http://127.0.0.1:5/c/k/id?ss=61.500&hevc=1&enc=1");
  });

  it("never asks for a start before the beginning", () => {
    expect(convertedUrl("b", "converted", -3, false)).toBe("b?ss=0.000");
  });
});

describe("what sends a video down the ladder", () => {
  it("is a decode failure or an unsupported source, not a broken download", () => {
    expect(isFormatError(3)).toBe(true);
    expect(isFormatError(4)).toBe(true);
    expect(isFormatError(2)).toBe(false);
    expect(isFormatError(0)).toBe(false);
  });

  it("or a video playing with no picture", () => {
    expect(playsWithoutPicture({ videoWidth: 0, videoHeight: 0 })).toBe(true);
    expect(playsWithoutPicture({ videoWidth: 1920, videoHeight: 1080 })).toBe(false);
  });
});
