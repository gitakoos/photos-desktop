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
import { addBlock, caretFor, definitions, enterEndsBlock, joinBlock, openBlock, splitBlocks } from "./markdownBlocks";

const SOURCE = "# Title\n\nPara one\nline two\n\n- a\n- b\n\n```js\ncode\n\tx\n```\n\n> quote\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[x]: https://e.com\n\n\n\nend\n";

describe("a Markdown source cut into blocks", () => {
  it("gives the source back exactly when the pieces are joined", () => {
    expect(splitBlocks(SOURCE).map((p) => p.raw).join("")).toBe(SOURCE);
  });

  it("finds each block a reader sees, of its kind", () => {
    const kinds = splitBlocks(SOURCE)
      .filter((p) => p.block)
      .map((p) => p.kind);
    expect(kinds).toEqual(["heading", "paragraph", "list", "code", "blockquote", "table", "def", "paragraph"]);
  });

  it("gives an empty source no pieces", () => {
    expect(splitBlocks("")).toEqual([]);
  });

  it("covers a source of blank lines only, with no block in it", () => {
    const pieces = splitBlocks("\n\n\n");
    expect(pieces.map((p) => p.raw).join("")).toBe("\n\n\n");
    expect(pieces.some((p) => p.block)).toBe(false);
  });
});

describe("editing one block", () => {
  it("leaves the source as it was when the block is opened and closed unchanged", () => {
    const list = splitBlocks(SOURCE).find((p) => p.kind === "list")!;

    expect(joinBlock(openBlock(SOURCE, list))).toBe(SOURCE);
  });

  it("changes only that block's range", () => {
    const para = splitBlocks(SOURCE).find((p) => p.kind === "paragraph")!;
    const edit = openBlock(SOURCE, para);

    const changed = joinBlock({ ...edit, text: "Changed" });

    expect(changed).toBe(SOURCE.replace("Para one\nline two", "Changed"));
  });

  it("shows the block without the line ends it closes with", () => {
    const heading = splitBlocks(SOURCE)[0];

    expect(openBlock(SOURCE, heading).text).toBe("# Title");
  });

  it("adds a new block set apart by blank lines from the ones around it", () => {
    const heading = splitBlocks(SOURCE)[0];
    const edit = addBlock(SOURCE, heading.end);

    expect(joinBlock({ ...edit, text: "New" }).startsWith("# Title\n\nNew\n\nPara one")).toBe(true);
  });

  it("adds a block at the end of the file after one blank line", () => {
    expect(joinBlock({ ...addBlock("end\n", 4), text: "more" })).toBe("end\n\nmore");
  });

  it("adds the first block of an empty file with nothing around it", () => {
    expect(joinBlock({ ...addBlock("", 0), text: "first" })).toBe("first");
  });
});

describe("Enter at the end of a block", () => {
  it("starts a new block after a paragraph or a heading", () => {
    expect(enterEndsBlock("paragraph", "text")).toBe(true);
    expect(enterEndsBlock("heading", "# Title")).toBe(true);
  });

  it("adds a line to a list, a quote or an open code block", () => {
    expect(enterEndsBlock("list", "- a")).toBe(false);
    expect(enterEndsBlock("blockquote", "> a")).toBe(false);
    expect(enterEndsBlock("code", "```js\ncode")).toBe(false);
  });

  it("starts a new block after a closed code block or on an empty last line", () => {
    expect(enterEndsBlock("code", "```js\ncode\n```")).toBe(true);
    expect(enterEndsBlock("list", "- a\n")).toBe(true);
  });
});

describe("where the caret goes for a click", () => {
  it("lands after the same characters in the source", () => {
    expect(caretFor("Some **bold** text", "Some bold text", 9)).toBe(11);
  });

  it("goes as far in when the drawn text is not found", () => {
    expect(caretFor("abcdef", "zz", 1)).toBe(3);
  });
});

describe("link definitions", () => {
  it("are gathered for a block drawn alone", () => {
    expect(definitions(splitBlocks(SOURCE))).toBe("[x]: https://e.com\n");
  });
});
