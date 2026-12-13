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
  MAX_DESKEW_DEGREES,
  MERGE_OVERLAP_RATIO,
  cleanTextBlocks,
  deskewAllowanceDegrees,
  deskewed,
  fusedRuns,
  looksReadable,
  quadOverlapRatio,
  quadTiltDegrees,
  type TextBlock,
} from "./ocrCleanup.ts";
import { boundsOf, uprightQuad, type Quad } from "./ocrGeometry.ts";

const block = (text: string, confidence: number, quad: Quad): TextBlock => ({ text, confidence, quad });
/** A run of `width` by `height` about a centre, turned by `degrees`. */
function run(cx: number, cy: number, width: number, height: number, degrees: number): Quad {
  const r = (degrees * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const corner = (dx: number, dy: number) => ({ x: cx + dx * c - dy * s, y: cy + dx * s + dy * c });
  return [corner(-width / 2, -height / 2), corner(width / 2, -height / 2), corner(width / 2, height / 2), corner(-width / 2, height / 2)];
}
const chain = () => [
  block("one", 0.9, uprightQuad(100, 100, 300, 160)),
  block("two", 0.8, uprightQuad(190, 100, 400, 160)),
  block("three", 0.7, uprightQuad(290, 100, 500, 160)),
];

describe("laying flat what only looks tilted", () => {
  it("measures the tilt whichever way a run leans", () => {
    expect(quadTiltDegrees(uprightQuad(100, 100, 500, 140))).toBeCloseTo(0);
    expect(quadTiltDegrees(run(300, 200, 400, 40, 7))).toBeCloseTo(7);
    expect(quadTiltDegrees(run(300, 200, 400, 40, -7))).toBeCloseTo(7);
  });

  it("allows a shorter run more tilt, up to the ceiling", () => {
    expect(deskewAllowanceDegrees(10)).toBeCloseTo(3.43, 2);
    expect(deskewAllowanceDegrees(6)).toBeCloseTo(5.71, 2);
    expect(deskewAllowanceDegrees(4)).toBeGreaterThan(deskewAllowanceDegrees(8));
    expect(deskewAllowanceDegrees(2)).toBe(MAX_DESKEW_DEGREES);
    expect(deskewAllowanceDegrees(0.5)).toBe(MAX_DESKEW_DEGREES);
  });

  it("lays a slightly tilted run flat at its own size and centre", () => {
    const flat = deskewed(run(300, 200, 400, 40, 2.5));
    expect(flat[0].y).toBeCloseTo(flat[1].y);
    expect(flat[1].x - flat[0].x).toBeCloseTo(400);
    expect(flat[3].y - flat[0].y).toBeCloseTo(40);
    expect((flat[0].x + flat[1].x) / 2).toBeCloseTo(300);
    expect((flat[0].y + flat[3].y) / 2).toBeCloseTo(200);
  });

  it("keeps the photo's own angles: a long line at 7, any run at 12, a sign at 25, a vertical caption", () => {
    for (const q of [run(300, 200, 400, 40, 12), run(300, 200, 400, 40, 7), run(200, 100, 60, 30, 25), run(300, 200, 400, 40, 90)]) {
      expect(deskewed(q)).toBe(q);
    }
    expect(quadTiltDegrees(deskewed(run(200, 100, 60, 30, 7)))).toBeCloseTo(0);
    const square = uprightQuad(100, 100, 500, 140);
    expect(deskewed(square)).toEqual(square);
  });
});

describe("one run, one reading", () => {
  it("fuses two readings of one heading into the surer one", () => {
    const kept = fusedRuns([block("Heading", 0.71, uprightQuad(100, 100, 500, 160)), block("Heading", 0.94, run(302, 132, 402, 62, 2))]);
    expect(kept).toHaveLength(1);
    expect(kept[0].text).toBe("Heading");
    expect(kept[0].confidence).toBeCloseTo(0.94);
  });

  it("folds a reading inside another into it, and joins two pieces of one line", () => {
    const folded = fusedRuns([block("HEADING", 0.8, uprightQuad(100, 100, 500, 160)), block("HEAD", 0.9, uprightQuad(150, 110, 300, 150))]);
    expect(folded).toMatchObject([{ text: "HEADING" }]);
    expect(folded[0].confidence).toBeCloseTo(0.9);
    const joined = fusedRuns([block("Frozen", 0.9, uprightQuad(100, 100, 400, 160)), block("No More", 0.8, uprightQuad(260, 100, 520, 160))]);
    expect(joined[0].text).toBe("Frozen No More");
    expect(joined[0].confidence).toBeCloseTo(0.846, 2);
  });

  it("fuses a sliver standing across a run, covering every piece", () => {
    const heading = block("Frozen No More", 0.88, uprightQuad(100, 100, 500, 160));
    const sliver = block("No", 0.92, uprightQuad(280, 80, 330, 200));
    expect(quadOverlapRatio(heading.quad, sliver.quad)).toBeLessThan(MERGE_OVERLAP_RATIO);
    const fused = fusedRuns([heading, sliver]);
    expect(fused).toHaveLength(1);
    expect(fused[0].text).toBe("Frozen No More");
    expect(fused[0].confidence).toBeCloseTo(0.92);
    const b = boundsOf(fused[0].quad);
    expect([b.left, b.top, b.right, b.bottom].map((v) => Math.round(v))).toEqual([100, 80, 500, 200]);
  });

  it("joins a chain into one run whatever order the page arrived in", () => {
    const pieces = chain();
    const expected = fusedRuns(pieces)[0];
    expect(expected.text).toBe("one two three");
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const fused = fusedRuns(order.map((i) => pieces[i]));
      expect(fused).toHaveLength(1);
      expect(fused[0].text).toBe(expected.text);
      expect(fused[0].confidence).toBeCloseTo(expected.confidence);
    }
  });

  it("keeps lines that merely touch, columns that run into each other, and separate runs apart", () => {
    expect(fusedRuns([block("first line", 0.9, uprightQuad(100, 100, 500, 140)), block("second line", 0.6, uprightQuad(100, 135, 500, 175))])).toHaveLength(2);
    expect(fusedRuns([block("left column", 0.9, uprightQuad(100, 100, 310, 160)), block("right column", 0.9, uprightQuad(300, 100, 520, 160))])).toHaveLength(2);
    expect(fusedRuns([block("left", 0.9, uprightQuad(100, 100, 300, 160)), block("right", 0.9, uprightQuad(400, 100, 600, 160))])).toHaveLength(2);
    const longer = fusedRuns([block("Head", 0.9, uprightQuad(100, 100, 500, 160)), block("Heading", 0.9, uprightQuad(102, 101, 498, 159))]);
    expect(longer[0].text).toBe("Heading");
  });

  it("measures overlap against the smaller of the two", () => {
    const big = uprightQuad(0, 0, 100, 100);
    expect(quadOverlapRatio(big, big)).toBeCloseTo(1);
    expect(quadOverlapRatio(big, uprightQuad(20, 20, 60, 60))).toBeCloseTo(1);
    expect(quadOverlapRatio(big, uprightQuad(200, 200, 300, 300))).toBeCloseTo(0);
    expect(quadOverlapRatio(big, uprightQuad(50, 50, 150, 150))).toBeCloseTo(0.25);
  });
});

/** A detector region by its four corners, as the pipeline measured it. */
const at = (corners: [number, number][]): Quad => corners.map(([x, y]) => ({ x, y })) as Quad;

describe("a strip two readings of one line share", () => {
  it("keeps the end of a word the next reading also picked up once", () => {
    const cleaned = cleanTextBlocks([
      block("Market street", 0.995, at([[73, 736.6], [631.5, 739.1], [631, 831.1], [72.6, 828.6]])),
      block("t 1", 0.992, at([[586.9, 748.9], [670.1, 748.9], [670.1, 813.2], [586.9, 813.2]])),
    ]);
    expect(cleaned.map((b) => b.text)).toEqual(["Market street 1"]);
  });

  it("keeps the start of a word the reading before also picked up once", () => {
    const receipt = cleanTextBlocks([
      block("PFPTEST r", 0.91, at([[68.2, 125.2], [642.9, 129.7], [641.9, 254.5], [67.2, 250]])),
      block("receipt 1296", 0.997, at([[566.2, 123.5], [1229, 119.4], [1229.9, 266.7], [567.1, 270.7]])),
    ]);
    expect(receipt.map((b) => b.text)).toEqual(["PFPTEST receipt 1296"]);
    const number = cleanTextBlocks([
      block("receipt 2", 0.985, at([[590.4, 130.2], [1007.5, 136.4], [1005.6, 264], [588.5, 257.8]])),
      block("2295", 1, at([[936.3, 137.8], [1217.1, 131.2], [1219.9, 248.6], [939.1, 255.2]])),
    ]);
    expect(number.map((b) => b.text)).toEqual(["receipt 2295"]);
    const thanks = cleanTextBlocks([
      block("thank y", 0.976, at([[69.9, 985.3], [354.4, 989.3], [353, 1089.1], [68.5, 1085.1]])),
      block("you A17", 0.98, at([[295.1, 988.5], [656.8, 980.8], [659.1, 1085.9], [297.4, 1093.6]])),
    ]);
    expect(thanks.map((b) => b.text)).toEqual(["thank you A17"]);
  });

  it("puts back the space a reading swallowed before the shared start of the next word", () => {
    const cleaned = cleanTextBlocks([
      block("total5", 0.932, at([[69, 438.1], [356, 438.1], [356, 546.7], [69, 546.7]])),
      block("57.33", 1, at([[294.6, 433.9], [615.4, 433.9], [615.4, 546.1], [294.6, 546.1]])),
      block("EUR", 1, at([[585.1, 433.3], [861.9, 433.3], [861.9, 545.7], [585.1, 545.7]])),
    ]);
    expect(cleaned.map((b) => b.text)).toEqual(["total 57.33", "EUR"]);
  });

  it("joins words of one line whose regions overlap with a space when they share no characters", () => {
    const cleaned = cleanTextBlocks([
      block("total", 1, at([[70, 438.2], [356, 438.2], [356, 546.7], [70, 546.7]])),
      block("3.07", 0.977, at([[295.9, 437.7], [541.8, 434.5], [543.2, 542.8], [297.3, 545.9]])),
    ]);
    expect(cleaned.map((b) => b.text)).toEqual(["total 3.07"]);
    expect(cleaned[0].confidence).toBeCloseTo(0.9898, 3);
  });

  it("keeps two columns with a gap between them apart", () => {
    const cleaned = cleanTextBlocks([
      block("Market street", 0.997, at([[73.3, 736.8], [621.3, 739.6], [620.8, 830.8], [72.8, 828]])),
      block("17", 1, at([[623.5, 741.7], [730.5, 741.7], [730.5, 821.5], [623.5, 821.5]])),
    ]);
    expect(cleaned.map((b) => b.text)).toEqual(["Market street", "17"]);
  });

  it("does not read a letter that only matches in another case as shared", () => {
    const joined = fusedRuns([block("Frozen", 0.9, uprightQuad(100, 100, 400, 160)), block("No More", 0.8, uprightQuad(260, 100, 520, 160))]);
    expect(joined[0].text).toBe("Frozen No More");
  });
});

describe("what counts as text", () => {
  it("drops the empty, the unsure and marks with no letter or digit", () => {
    expect(looksReadable("", 0.99)).toBe(false);
    expect(looksReadable("   ", 0.99)).toBe(false);
    expect(looksReadable("uncertain", 0.42)).toBe(false);
    for (const marks of ["|", ".-.", "«»"]) expect(looksReadable(marks, 0.95)).toBe(false);
  });

  it("holds one or two characters to the higher bar and a word to the ordinary one", () => {
    expect(looksReadable("O", 0.62)).toBe(false);
    expect(looksReadable("l1", 0.7)).toBe(false);
    expect(looksReadable("7", 0.95)).toBe(true);
    expect(looksReadable("OK", 0.86)).toBe(true);
    expect(looksReadable("Fahrenheit", 0.55)).toBe(true);
    expect(looksReadable("őrző", 0.55)).toBe(true);
  });

  it("levels and fuses a page in one pass", () => {
    const cleaned = cleanTextBlocks([
      block("Heading", 0.7, run(300, 130, 400, 60, 1)),
      block("Heading", 0.92, uprightQuad(100, 100, 500, 160)),
      block("on a sign", 0.88, run(300, 400, 300, 50, 22)),
    ]);
    expect(cleaned).toHaveLength(2);
    expect(cleaned[0].text).toBe("Heading");
    expect(cleaned[0].confidence).toBeCloseTo(0.92);
    expect(quadTiltDegrees(cleaned[0].quad)).toBeCloseTo(0);
    expect(quadTiltDegrees(cleaned[1].quad)).toBeCloseTo(22);
    expect(cleanTextBlocks([])).toEqual([]);
  });
});
