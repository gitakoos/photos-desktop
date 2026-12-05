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
import { RTF_MAX_CHARS, RTF_MAX_DEPTH, parseRtf } from "./rtf";

const textOf = (rtf: string | Uint8Array): string[] => parseRtf(rtf).paragraphs.map((p) => p.runs.map((r) => r.text).join(""));

describe("the RTF reader", () => {
  it("reads paragraphs and bold, italic and underlined runs", () => {
    const doc = parseRtf(String.raw`{\rtf1\ansi Plain \b bold\b0  and {\i italic} \ul under\ulnone .\par Second\par}`);
    expect(doc.paragraphs).toEqual([
      {
        runs: [
          { text: "Plain " },
          { text: "bold", bold: true },
          { text: " and " },
          { text: "italic", italic: true },
          { text: " " },
          { text: "under", underline: true },
          { text: "." },
        ],
      },
      { runs: [{ text: "Second" }] },
    ]);
  });

  it("leaves out the font, colour and style tables, the info block and pictures", () => {
    const rtf = String.raw`{\rtf1{\fonttbl{\f0 Arial;}}{\colortbl;\red255\green0\blue0;}{\stylesheet{\s0 Normal;}}{\info{\title Secret}}{\pict\pngblip 89504e47}Body\par}`;
    expect(textOf(rtf)).toEqual(["Body"]);
  });

  it("skips an unknown ignorable destination", () => {
    expect(textOf(String.raw`{\rtf1 a{\*\unknowndest hidden}b}`)).toEqual(["ab"]);
  });

  it("keeps a field's shown result and drops its instruction", () => {
    expect(textOf(String.raw`{\rtf1 See {\field{\*\fldinst HYPERLINK "http://x"}{\fldrslt the site}}.}`)).toEqual(["See the site."]);
  });

  it("decodes \\u characters and skips their fallback", () => {
    expect(textOf(String.raw`{\rtf1 caf\u233?{\uc2\u8364\'80\'80} x\u-10179?\u-8704?}`)).toEqual(["caf\u00E9\u20AC x\uD83D\uDE00"]);
  });

  it("decodes \\'hh bytes as Windows-1252 by default", () => {
    expect(textOf(String.raw`{\rtf1 \'93quoted\'94 na\'efve}`)).toEqual(["“quoted” naïve"]);
  });

  it("follows \\ansicpg for single-byte pages", () => {
    expect(textOf(String.raw`{\rtf1\ansi\ansicpg1250 \'f5r\'fcl}`)).toEqual(["őrül"]);
  });

  it("decodes double-byte text by the font's character set", () => {
    const rtf = String.raw`{\rtf1{\fonttbl{\f1\fcharset128 MS Gothic;}}\f1 \'93\'fa\'96\'7b}`;
    expect(textOf(rtf)).toEqual(["日本"]);
  });

  it("reads escaped braces, backslashes and special characters", () => {
    expect(textOf(String.raw`{\rtf1 \{a\}\\b\~c\emdash d\tab e}`)).toEqual(["{a}\\b\u00A0c\u2014d\te"]);
  });

  it("takes the text from bytes", () => {
    const bytes = new TextEncoder().encode(String.raw`{\rtf1 Hello\par}`);
    expect(textOf(bytes)).toEqual(["Hello"]);
  });

  it("keeps empty paragraphs between text", () => {
    expect(textOf(String.raw`{\rtf1 a\par\par b}`)).toEqual(["a", "", "b"]);
  });

  it("skips binary data so its bytes are never read as text", () => {
    expect(textOf(String.raw`{\rtf1 a{\pict\bin4 }{\}x}b}`)).toEqual(["ab"]);
  });

  it("returns nothing for empty input", () => {
    expect(parseRtf("")).toEqual({ paragraphs: [] });
  });

  it("returns the text of garbage without throwing", () => {
    expect(textOf("not rtf at all")).toEqual(["not rtf at all"]);
    expect(() => parseRtf(String.raw`}}}{\'zz\u\'`)).not.toThrow();
  });

  it("returns what it read from a file cut short", () => {
    expect(textOf(String.raw`{\rtf1 kept \b bold`)).toEqual(["kept bold"]);
  });

  it("drops text nested deeper than the group cap", () => {
    const deep = "{".repeat(RTF_MAX_DEPTH + 5) + "deep" + "}".repeat(RTF_MAX_DEPTH + 5);
    expect(textOf(`{\\rtf1 top${deep} end}`)).toEqual(["top end"]);
  });

  it("stops at the output cap", () => {
    const doc = parseRtf(`{\\rtf1 ${"x".repeat(RTF_MAX_CHARS + 100)}}`);
    expect(doc.paragraphs[0].runs[0].text).toHaveLength(RTF_MAX_CHARS);
  });

  it("reads a large hostile file quickly", () => {
    const hostile = "{\\b\\'ff\\u65?".repeat(200_000) + "}".repeat(10);
    const start = performance.now();
    parseRtf(hostile);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
