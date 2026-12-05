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

// An office file's zip opened as untrusted input: a cap on its entries, on each part read and on
// all of them together, counted on the bytes as they inflate rather than on what the zip claims.

import JSZip from "jszip";

export const ZIP_REFUSED = "ZIP_REFUSED";

export type ZipLimits = { entries: number; part: number; total: number };
export const ZIP_LIMITS: ZipLimits = { entries: 5000, part: 64 * 1024 * 1024, total: 160 * 1024 * 1024 };

export type SafeZip = {
  /** Every file entry by its normalised name, folders left out. */
  names: () => string[];
  has: (path: string) => boolean;
  bytes: (path: string, cap?: number) => Promise<Uint8Array>;
  text: (path: string, cap?: number) => Promise<string>;
};

/** JSZip's own stream of one part's inflated bytes, which its type file leaves out. */
type PartStream = {
  on(event: "data", cb: (chunk: Uint8Array) => void): PartStream;
  on(event: "error", cb: (e: Error) => void): PartStream;
  on(event: "end", cb: () => void): PartStream;
  resume(): PartStream;
  pause(): PartStream;
};

/** Reads one part, stopping as soon as it inflates past `cap` or the whole file past `total`. */
function inflate(file: JSZip.JSZipObject, cap: number, spent: { n: number }, total: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let settled = false;
    const stream = (file as unknown as { internalStream: (type: "uint8array") => PartStream }).internalStream("uint8array");
    stream
      .on("data", (chunk: Uint8Array) => {
        if (settled) return;
        size += chunk.length;
        spent.n += chunk.length;
        if (size > cap || spent.n > total) {
          settled = true;
          stream.pause();
          reject(new Error(ZIP_REFUSED));
          return;
        }
        chunks.push(chunk);
      })
      .on("error", () => {
        if (settled) return;
        settled = true;
        reject(new Error(ZIP_REFUSED));
      })
      .on("end", () => {
        if (settled) return;
        settled = true;
        const out = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.length;
        }
        resolve(out);
      })
      .resume();
  });
}

/** A part name as one form: forward slashes, no leading slash; null for one that climbs out, names a drive or holds a NUL. */
export function partName(name: string): string | null {
  const plain = name.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!plain || plain.includes("\0") || /^[a-z]:/i.test(plain)) return null;
  if (plain.split("/").some((piece) => piece === "..")) return null;
  return plain;
}

export async function openZip(data: Uint8Array, limits: ZipLimits = ZIP_LIMITS): Promise<SafeZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data, { checkCRC32: false });
  } catch {
    throw new Error(ZIP_REFUSED);
  }
  const all = Object.values(zip.files);
  if (all.length > limits.entries) throw new Error(ZIP_REFUSED);
  const parts = new Map<string, JSZip.JSZipObject>();
  for (const file of all) {
    if (file.dir) continue;
    const name = partName(file.name);
    if (name === null || parts.has(name)) throw new Error(ZIP_REFUSED);
    parts.set(name, file);
  }
  const find = (path: string) => {
    const name = partName(path);
    return name === null ? undefined : parts.get(name);
  };
  const spent = { n: 0 };
  const bytes = (path: string, cap = limits.part) => {
    const file = find(path);
    if (!file) return Promise.reject(new Error(ZIP_REFUSED));
    return inflate(file, Math.min(cap, limits.part), spent, limits.total);
  };
  return {
    names: () => [...parts.keys()],
    has: (path) => !!find(path),
    bytes,
    text: async (path, cap) => new TextDecoder("utf-8").decode(await bytes(path, cap)),
  };
}
