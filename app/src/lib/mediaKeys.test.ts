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
import { mediaKeyAction, seekedTime, steppedVolume } from "./mediaKeys";

const key = (key: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; code: string }> = {}) => ({
  key,
  code: mods.code ?? "",
  ctrlKey: mods.ctrlKey ?? false,
  altKey: mods.altKey ?? false,
  metaKey: mods.metaKey ?? false,
});

describe("mediaKeyAction", () => {
  it("plays or pauses on space and on k", () => {
    expect(mediaKeyAction(key(" ", { code: "Space" }))).toEqual({ kind: "toggle" });
    expect(mediaKeyAction(key("k"))).toEqual({ kind: "toggle" });
  });

  it("seeks five seconds with the left and right arrows", () => {
    expect(mediaKeyAction(key("ArrowLeft"))).toEqual({ kind: "seek", byS: -5 });
    expect(mediaKeyAction(key("ArrowRight"))).toEqual({ kind: "seek", byS: 5 });
  });

  it("changes the volume with the up and down arrows", () => {
    expect(mediaKeyAction(key("ArrowUp"))).toEqual({ kind: "volume", by: 0.1 });
    expect(mediaKeyAction(key("ArrowDown"))).toEqual({ kind: "volume", by: -0.1 });
  });

  it("mutes on m, jumps on Home and End, and steps a frame on comma and period", () => {
    expect(mediaKeyAction(key("M"))).toEqual({ kind: "mute" });
    expect(mediaKeyAction(key("Home"))).toEqual({ kind: "jump", to: "start" });
    expect(mediaKeyAction(key("End"))).toEqual({ kind: "jump", to: "end" });
    expect(mediaKeyAction(key(","))).toEqual({ kind: "frame", forward: false });
    expect(mediaKeyAction(key("."))).toEqual({ kind: "frame", forward: true });
  });

  it("leaves a key with Ctrl, Alt or Cmd to the shell", () => {
    expect(mediaKeyAction(key("ArrowRight", { ctrlKey: true }))).toBeNull();
    expect(mediaKeyAction(key("m", { altKey: true }))).toBeNull();
    expect(mediaKeyAction(key(" ", { code: "Space", metaKey: true }))).toBeNull();
  });

  it("ignores keys that are not media keys", () => {
    expect(mediaKeyAction(key("i"))).toBeNull();
    expect(mediaKeyAction(key("l"))).toBeNull();
    expect(mediaKeyAction(key("Delete"))).toBeNull();
  });
});

describe("steppedVolume", () => {
  it("stays between silent and full", () => {
    expect(steppedVolume(0.95, 0.1)).toBe(1);
    expect(steppedVolume(0.05, -0.1)).toBe(0);
  });

  it("lands on round tenths after repeated steps", () => {
    expect(steppedVolume(0.7, -0.1)).toBe(0.6);
  });
});

describe("seekedTime", () => {
  it("never goes before the start", () => {
    expect(seekedTime(3, -5, 60)).toBe(0);
  });

  it("never goes past the end of a known length", () => {
    expect(seekedTime(58, 5, 60)).toBe(60);
  });

  it("moves freely forward when the length is not known yet", () => {
    expect(seekedTime(58, 5, 0)).toBe(63);
  });
});
