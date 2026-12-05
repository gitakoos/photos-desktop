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

type RuntimeProblem = (version: string, platform: string) => string | null;
const { runtimeProblem } = (await import(new URL("./build.mjs", import.meta.url).href)) as { runtimeProblem: RuntimeProblem };

describe("the sidecar runtime a build may ship", () => {
  it("refuses Node 24.15.0 on Windows, whose connect can overrun the stack", () => {
    expect(runtimeProblem("v24.15.0", "win32")).toContain("24.16.0");
  });

  it("takes Node 24.16.0 on Windows, the first 24.x with the fix", () => {
    expect(runtimeProblem("v24.16.0", "win32")).toBeNull();
  });

  it("takes a later 24.x on Windows", () => {
    expect(runtimeProblem("v24.22.3", "win32")).toBeNull();
  });

  it("refuses every 25.x on Windows, a line with no fixed release", () => {
    expect(runtimeProblem("v25.9.0", "win32")).toContain("0xC0000409");
  });

  it("refuses Node 26.0.0 on Windows and takes 26.1.0, the first 26.x with the fix", () => {
    expect(runtimeProblem("v26.0.0", "win32")).toContain("0xC0000409");
    expect(runtimeProblem("v26.1.0", "win32")).toBeNull();
  });

  it("refuses Node 22 on Windows, a line with no fixed release", () => {
    expect(runtimeProblem("v22.23.5", "win32")).toContain("0xC0000409");
  });

  it("takes a line newer than the last one listed on Windows", () => {
    expect(runtimeProblem("v27.0.0", "win32")).toBeNull();
  });

  it("reads a version printed without the leading v", () => {
    expect(runtimeProblem("24.16.0\n", "win32")).toBeNull();
  });

  it("refuses a runtime whose version it cannot read on Windows", () => {
    expect(runtimeProblem("not a version", "win32")).toContain("cannot read");
  });

  it("takes Node 24.15.0 on Linux and macOS, where the faulty code is not built", () => {
    expect(runtimeProblem("v24.15.0", "linux")).toBeNull();
    expect(runtimeProblem("v24.15.0", "darwin")).toBeNull();
  });
});
