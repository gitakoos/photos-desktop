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

import { extOfName } from "./documentTypes.ts";

/**
 * Extensions other files share, taken only when the first bytes match: `.ts` and `.mts` are also
 * TypeScript source, and `.raw` is also the raw dump of many devices besides Panasonic cameras.
 */
export const SNIFFED_EXTENSIONS: ReadonlySet<string> = new Set(["ts", "mts", "raw"]);

/** Whether the type a file is taken as needs its first bytes to tell. */
export const needsHead = (name: string): boolean => SNIFFED_EXTENSIONS.has(extOfName(name));

/**
 * Whether `head` starts an MPEG transport stream: the 0x47 sync byte on every packet the head holds
 * whole, at least two, 188 bytes apart, or 192 apart behind the 4-byte timestamp an M2TS packet carries.
 */
export function isMpegTsHead(head: Uint8Array): boolean {
  const synced = (from: number, step: number) => {
    const packets = Math.floor((head.length - from) / step);
    if (packets < 2) return false;
    for (let i = 0; i < packets; i++) if (head[from + i * step] !== 0x47) return false;
    return true;
  };
  return synced(0, 188) || synced(4, 192);
}

/** Whether `head` starts a Panasonic RAW: the TIFF header variant `IIU\0`. */
export function isPanasonicRawHead(head: Uint8Array): boolean {
  return head.length >= 4 && head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x55 && head[3] === 0x00;
}

/** Whether `head`, the first bytes of the file named `name`, are what its extension stands for. */
export function headMatches(name: string, head: Uint8Array): boolean {
  const ext = extOfName(name);
  if (ext === "raw") return isPanasonicRawHead(head);
  if (ext === "ts" || ext === "mts") return isMpegTsHead(head);
  return true;
}
