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

// A Word file checked before the previewer, which opens the zip itself, is given it: every part
// must inflate within the caps and none may carry a DTD, so no entity can expand when it is read.

import { openZip, type ZipLimits } from "./zip";

export const DOCX_REFUSED = "DOCX_REFUSED";

export const DOCX_LIMITS: ZipLimits = { entries: 3000, part: 32 * 1024 * 1024, total: 96 * 1024 * 1024 };
/** The largest XML part the previewer is given; it builds the whole page from them at once. */
export const DOCX_XML_PART_MAX = 16 * 1024 * 1024;

const lower = (b: number) => (b >= 0x41 && b <= 0x5a ? b + 0x20 : b);
const DOCTYPE = [..."doctype"].map((c) => c.charCodeAt(0));
const ENTITY = [..."entity"].map((c) => c.charCodeAt(0));

const follows = (bytes: Uint8Array, at: number, word: number[]) => word.every((c, i) => lower(bytes[at + i]) === c);

/** Whether the bytes hold a `<!DOCTYPE` or `<!ENTITY` declaration, in any letter case. */
export function declaresDtd(bytes: Uint8Array): boolean {
  for (let at = bytes.indexOf(0x3c); at >= 0; at = bytes.indexOf(0x3c, at + 1)) {
    if (bytes[at + 1] !== 0x21) continue;
    if (follows(bytes, at + 2, DOCTYPE) || follows(bytes, at + 2, ENTITY)) return true;
  }
  return false;
}

const isXmlPart = (name: string) => /\.(xml|rels|vml)$/i.test(name);

/** Reads every part of the Word file within `limits`; throws `DOCX_REFUSED` or `ZIP_REFUSED` for one that may not be previewed. */
export async function checkDocx(bytes: Uint8Array, limits: ZipLimits = DOCX_LIMITS, xmlPartMax = DOCX_XML_PART_MAX): Promise<void> {
  const zip = await openZip(bytes, limits);
  for (const name of zip.names()) {
    const part = await zip.bytes(name, isXmlPart(name) ? xmlPartMax : limits.part);
    if (declaresDtd(part)) throw new Error(DOCX_REFUSED);
  }
}
