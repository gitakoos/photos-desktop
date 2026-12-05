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

// Which of the account's computers on Drive is this one: only the uid this app was given when it
// added this computer, never one found by its name, which Proton's own app gives its device too.

import { DeviceType } from "@protontech/drive-sdk";

import type { DeviceEntry } from "./myFilesDevices.ts";

/** One line, the device uid; kept beside the host's per-account files, so it goes aside at a sign-out and comes back for the same account. */
export const COMPUTER_DEVICE_FILE = "computer_device.txt";

/** One line per folder of this computer ever synced: a digest of its Drive folder and its path here, kept beside the device uid. */
export const COMPUTER_FOLDERS_FILE = "computer_folders.txt";

const UID = /^[A-Za-z0-9~_=+/-]{1,512}$/;

export function parseDeviceUid(text: string | null): string | null {
  const uid = (text ?? "").trim();
  return UID.test(uid) ? uid : null;
}

/** This computer among the account's computers, by the uid it was added under. */
export function thisDevice(devices: readonly DeviceEntry[], storedUid: string | null): DeviceEntry | null {
  if (!storedUid) return null;
  return devices.find((d) => d.uid === storedUid) ?? null;
}

export function deviceKindFor(platform: NodeJS.Platform): DeviceEntry["kind"] {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  return "linux";
}

export function deviceTypeFor(platform: NodeJS.Platform): DeviceType {
  if (platform === "win32") return DeviceType.Windows;
  if (platform === "darwin") return DeviceType.MacOS;
  return DeviceType.Linux;
}

/** The host name as a device name Drive takes: no slash, no control characters, at most 255 characters. */
export function deviceNameFor(hostName: string, fallback: string): string {
  const name = hostName.replace(/[/\\\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 255).trim();
  return name || fallback;
}
