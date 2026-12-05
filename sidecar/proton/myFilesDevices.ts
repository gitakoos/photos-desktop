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

// The computers that sync folders to Drive with Proton's own apps: their folders lie outside My files.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { nodeName } from "./nodes.ts";
import { SDK_STALL_MS, withStallGuard } from "./stallGuard.ts";

export type DeviceKind = "windows" | "macos" | "linux" | "other";

/** A computer as the Computers page lists it; `name` is "" when Drive's name could not be read. */
export type DeviceEntry = {
  uid: string;
  name: string;
  kind: DeviceKind;
  rootFolderUid: string;
  createdMs?: number;
  lastSyncMs?: number;
};

const KINDS: Record<string, DeviceKind> = { Windows: "windows", MacOS: "macos", Linux: "linux" };

const millisOf = (value: unknown): number | undefined => {
  if (!value) return undefined;
  const ms = new Date(value as string).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
};

/** Drive's name, its placeholder for a name that is not valid, or "" when it could not be decrypted. */
function shownName(node: any): string {
  const result = node?.name;
  if (!result || result.error instanceof Error) return "";
  return nodeName(node).trim();
}

export function deviceEntryOf(device: any): DeviceEntry | null {
  if (!device || typeof device.uid !== "string" || !device.uid) return null;
  const name = shownName(device);
  const createdMs = millisOf(device.creationTime);
  const lastSyncMs = millisOf(device.lastSyncTime);
  return {
    uid: device.uid,
    name,
    kind: KINDS[String(device.type)] ?? "other",
    rootFolderUid: typeof device.rootFolderUid === "string" ? device.rootFolderUid : "",
    ...(createdMs !== undefined ? { createdMs } : {}),
    ...(lastSyncMs !== undefined ? { lastSyncMs } : {}),
  };
}

const byName = (a: { name: string; uid: string }, b: { name: string; uid: string }) =>
  Number(!a.name) - Number(!b.name) ||
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) ||
  a.uid.localeCompare(b.uid);

/** The account's computers by name, unnamed ones last. */
export async function listDevices(client: any, signal?: AbortSignal): Promise<DeviceEntry[]> {
  const out: DeviceEntry[] = [];
  for await (const device of withStallGuard(client.iterateDevices(signal), SDK_STALL_MS, "iterateDevices")) {
    const entry = deviceEntryOf(device);
    if (entry) out.push(entry);
  }
  return out.sort(byName);
}
