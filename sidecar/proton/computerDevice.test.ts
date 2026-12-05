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

import { DeviceType } from "@protontech/drive-sdk";
import { describe, expect, it } from "vitest";

import { deviceNameFor, deviceTypeFor, parseDeviceUid, thisDevice } from "./computerDevice.ts";
import type { DeviceEntry } from "./myFilesDevices.ts";

const device = (uid: string, name: string): DeviceEntry => ({ uid, name, kind: "windows", rootFolderUid: `root-${uid}` });

describe("thisDevice", () => {
  const devices = [device("d1", "DESKTOP-1"), device("d2", "DESKTOP-1")];

  it("finds this computer by the uid it was added under", () => {
    expect(thisDevice(devices, "d2")).toEqual(devices[1]);
  });

  it("finds nothing before this computer was added, even with a computer of its name", () => {
    expect(thisDevice(devices, null)).toBeNull();
  });

  it("finds nothing once the computer was removed from Drive", () => {
    expect(thisDevice(devices, "d9")).toBeNull();
  });
});

describe("parseDeviceUid", () => {
  it("reads the uid with the line end around it", () => {
    expect(parseDeviceUid("abc~DEF==\r\n")).toBe("abc~DEF==");
  });

  it("answers null for no file, an empty one or one with something else in it", () => {
    expect(parseDeviceUid(null)).toBeNull();
    expect(parseDeviceUid("  ")).toBeNull();
    expect(parseDeviceUid("two words")).toBeNull();
  });
});

describe("deviceTypeFor", () => {
  it("names the system Drive knows the computer by", () => {
    expect(deviceTypeFor("win32")).toBe(DeviceType.Windows);
    expect(deviceTypeFor("darwin")).toBe(DeviceType.MacOS);
    expect(deviceTypeFor("linux")).toBe(DeviceType.Linux);
  });
});

describe("deviceNameFor", () => {
  it("keeps an ordinary host name", () => {
    expect(deviceNameFor("DESKTOP-AB12", "Computer")).toBe("DESKTOP-AB12");
  });

  it("takes out slashes and control characters Drive refuses", () => {
    expect(deviceNameFor("home/pc\\x\u0001", "Computer")).toBe("home pc x");
  });

  it("falls back when the host name is empty", () => {
    expect(deviceNameFor("  ", "Computer")).toBe("Computer");
  });

  it("keeps at most 255 characters", () => {
    expect(deviceNameFor("a".repeat(300), "Computer")).toHaveLength(255);
  });
});
