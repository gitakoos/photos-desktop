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
import { isPickedOut, parsePickedLine, pickedLine, rulesToSave, splitRules, togglePicked, togglePickedText } from "./syncRules";

describe("a picked item as a rule", () => {
  it("anchors a folder at the synced folder's top, with a trailing slash", () => {
    expect(pickedLine({ rel: "Videos/raw", dir: true })).toBe("/Videos/raw/");
  });

  it("anchors a file without a trailing slash", () => {
    expect(pickedLine({ rel: "notes/draft.txt", dir: false })).toBe("/notes/draft.txt");
  });

  it("escapes the characters gitignore reads as patterns", () => {
    expect(pickedLine({ rel: "a*b/[x]?.txt", dir: false })).toBe("/a\\*b/\\[x\\]\\?.txt");
  });

  it("keeps a trailing space of a name", () => {
    expect(pickedLine({ rel: "odd ", dir: true })).toBe("/odd\\ /");
  });

  it("keeps a name starting with ! or #, which the leading slash already makes plain", () => {
    expect(pickedLine({ rel: "!important", dir: false })).toBe("/!important");
    expect(pickedLine({ rel: "#tag", dir: false })).toBe("/#tag");
  });
});

describe("a rule as a picked item", () => {
  it("reads back every line it writes", () => {
    const items = [
      { rel: "Videos/raw", dir: true },
      { rel: "a*b/[x]?.txt", dir: false },
      { rel: "odd ", dir: true },
      { rel: "!important", dir: false },
    ];

    expect(items.map((i) => parsePickedLine(pickedLine(i)))).toEqual(items);
  });

  it("takes a pattern for a written rule, not a pick", () => {
    expect(parsePickedLine("/build/*.o")).toBeNull();
    expect(parsePickedLine("/photos/**/raw")).toBeNull();
    expect(parsePickedLine("/[Bb]in/")).toBeNull();
  });

  it("takes an unanchored, negated or commented line for a written rule", () => {
    expect(parsePickedLine("cache/")).toBeNull();
    expect(parsePickedLine("!/keep.txt")).toBeNull();
    expect(parsePickedLine("# /notes")).toBeNull();
    expect(parsePickedLine("")).toBeNull();
    expect(parsePickedLine("/")).toBeNull();
  });

  it("refuses a path stepping outside the folder", () => {
    expect(parsePickedLine("/a/../b")).toBeNull();
    expect(parsePickedLine("/a//b")).toBeNull();
  });

  it("drops trailing spaces gitignore drops", () => {
    expect(parsePickedLine("/notes.txt   ")).toEqual({ rel: "notes.txt", dir: false });
  });
});

describe("splitRules", () => {
  it("splits picks from written rules", () => {
    const text = "/Videos/raw/\n*.log\n\n# keep this\n!keep.log\n/old.txt\n";

    expect(splitRules(text)).toEqual({
      picked: [
        { rel: "Videos/raw", dir: true },
        { rel: "old.txt", dir: false },
      ],
      other: "*.log\n\n# keep this\n!keep.log",
    });
  });

  it("reads no file as nothing picked and nothing written", () => {
    expect(splitRules(null)).toEqual({ picked: [], other: "" });
  });

  it("reads a file saved with Windows line ends and a byte order mark", () => {
    expect(splitRules("﻿/a/\r\n*.bak\r\n")).toEqual({ picked: [{ rel: "a", dir: true }], other: "*.bak" });
  });
});

describe("picking in the tree", () => {
  it("leaves out an item picked and everything under a folder picked", () => {
    const picked = [{ rel: "Videos", dir: true }];

    expect(isPickedOut(picked, "Videos")).toBe(true);
    expect(isPickedOut(picked, "Videos/a.mp4")).toBe(true);
    expect(isPickedOut(picked, "Videos2")).toBe(false);
  });

  it("does not treat a picked file as a folder", () => {
    expect(isPickedOut([{ rel: "a", dir: false }], "a/b")).toBe(false);
  });

  it("picks an item, and brings it back on a second toggle", () => {
    const once = togglePicked([], { rel: "a.txt", dir: false });

    expect(once).toEqual([{ rel: "a.txt", dir: false }]);
    expect(togglePicked(once, { rel: "a.txt", dir: false })).toEqual([]);
  });

  it("drops the picks under a folder when the folder itself is picked", () => {
    const picked = [{ rel: "Videos/raw", dir: true }, { rel: "b.txt", dir: false }];

    expect(togglePicked(picked, { rel: "Videos", dir: true })).toEqual([
      { rel: "b.txt", dir: false },
      { rel: "Videos", dir: true },
    ]);
  });
});

describe("the tree and the rules text kept as one", () => {
  it("writes the line of an item unticked in the tree, first when nothing else is picked", () => {
    expect(togglePickedText("*.log\n", { rel: "Videos/raw", dir: true })).toBe("/Videos/raw/\n\n*.log\n");
  });

  it("writes it after the other picks, leaving every written line where it was", () => {
    const text = "/a.txt\n# mine\n*.log\n";

    expect(togglePickedText(text, { rel: "b.txt", dir: false })).toBe("/a.txt\n/b.txt\n# mine\n*.log\n");
  });

  it("writes the line of an unticked file into an empty text", () => {
    expect(togglePickedText("", { rel: "x [1].txt", dir: false })).toBe("/x \\[1\\].txt\n");
  });

  it("takes the line out when the item is ticked again", () => {
    expect(togglePickedText("/a.txt\n/b.txt\n\n*.log\n", { rel: "a.txt", dir: false })).toBe("/b.txt\n\n*.log\n");
  });

  it("takes out the picks under a folder that is unticked whole", () => {
    expect(togglePickedText("/Videos/raw/\n/Videos/a.mp4\n*.log\n", { rel: "Videos", dir: true })).toBe("/Videos/\n\n*.log\n");
  });

  it("brings back a pick typed with other letter case where names ignore case", () => {
    expect(togglePickedText("/documents/\n", { rel: "Documents", dir: true }, true)).toBe("");
  });

  it("shows a pick typed by hand as unticked in the tree", () => {
    const { picked } = splitRules("*.log\n/Videos/\n/notes.txt\n");

    expect(isPickedOut(picked, "Videos/a.mp4")).toBe(true);
    expect(isPickedOut(picked, "notes.txt")).toBe(true);
    expect(isPickedOut(picked, "other.txt")).toBe(false);
  });

  it("keeps the written rules out of the tree's picks", () => {
    expect(splitRules("*.log\n/Videos/\n").other).toBe("*.log");
  });

  it("reads a typed pick with other letter case as the tree's item where names ignore case", () => {
    expect(isPickedOut([{ rel: "documents", dir: true }], "Documents/a.txt", true)).toBe(true);
    expect(isPickedOut([{ rel: "documents", dir: true }], "Documents/a.txt")).toBe(false);
  });
});

describe("what the dialog saves", () => {
  it("saves the text as written when files are left out, without blank lines at the ends", () => {
    expect(rulesToSave(true, "\n/raw/\n\n*.log\n\n", false)).toBe("/raw/\n\n*.log\n");
  });

  it("saves a text written with Windows line ends with plain ones", () => {
    expect(rulesToSave(true, "/raw/\r\n*.log", false)).toBe("/raw/\n*.log\n");
  });

  it("makes no rules file when nothing is left out and there was none", () => {
    expect(rulesToSave(false, "/raw/\n", false)).toBeNull();
    expect(rulesToSave(true, "  \n", false)).toBeNull();
  });

  it("empties a rules file that was there when leaving out is turned off", () => {
    expect(rulesToSave(false, "/raw/\n", true)).toBe("");
  });
});
