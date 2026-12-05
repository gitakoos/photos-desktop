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
import { HIGHLIGHT_MAX_CHARS, HIGHLIGHT_MAX_LINES, highlight, langOfName, type HighlightToken, type TokenKind } from "./highlight";

const kindsOf = (line: HighlightToken[]): [string, TokenKind][] => line.filter((t) => t.text.trim()).map((t) => [t.text.trim(), t.kind]);
const joined = (lines: HighlightToken[][]): string => lines.map((l) => l.map((t) => t.text).join("")).join("\n");

describe("the language of a file name", () => {
  it("maps known extensions, case ignored", () => {
    expect(langOfName("main.RS")).toBe("rust");
    expect(langOfName("a.b.tsx")).toBe("ts");
    expect(langOfName("index.mjs")).toBe("js");
    expect(langOfName("icon.svg")).toBe("xml");
    expect(langOfName("page.htm")).toBe("html");
    expect(langOfName("build.gradle.kts")).toBe("kotlin");
    expect(langOfName("fix.patch")).toBe("diff");
    expect(langOfName("run.ps1")).toBe("powershell");
    expect(langOfName("setup.CMD")).toBe("batch");
    expect(langOfName("app.properties")).toBe("ini");
    expect(langOfName("README.md")).toBe("markdown");
  });

  it("gives null for no extension, a trailing dot or an unknown one", () => {
    expect(langOfName("Makefile")).toBeNull();
    expect(langOfName("name.")).toBeNull();
    expect(langOfName("photo.jpg")).toBeNull();
  });
});

describe("the highlighter", () => {
  it("colours TypeScript keywords, strings, numbers, comments and literals", () => {
    const [line] = highlight(`const x = "a\\"b" + 0x1F; // note`, "ts");
    expect(kindsOf(line)).toEqual([
      ["const", "keyword"],
      ["x", "plain"],
      ["=", "punct"],
      [`"a\\"b"`, "string"],
      ["+", "punct"],
      ["0x1F", "number"],
      [";", "punct"],
      ["// note", "comment"],
    ]);
  });

  it("keeps the text exactly and splits multi-line comments into lines", () => {
    const text = "a /* one\ntwo */ b\n\n`t\nu`";
    const lines = highlight(text, "js");
    expect(lines).toHaveLength(5);
    expect(joined(lines)).toBe(text);
    expect(lines[1][0]).toEqual({ text: "two */", kind: "comment" });
    expect(lines[2]).toEqual([]);
    expect(lines[4]).toEqual([{ text: "u`", kind: "string" }]);
  });

  it("turns CRLF into plain line breaks", () => {
    expect(highlight("a\r\nb", "js")).toEqual([[{ text: "a", kind: "plain" }], [{ text: "b", kind: "plain" }]]);
  });

  it("tells JSON keys from values", () => {
    const [line] = highlight(`{"name": "x", "n": -1.5e3, "ok": true, "v": null}`, "json");
    expect(kindsOf(line)).toEqual([
      ["{", "punct"],
      [`"name"`, "attr"],
      [":", "punct"],
      [`"x"`, "string"],
      [",", "punct"],
      [`"n"`, "attr"],
      [":", "punct"],
      ["-1.5e3", "number"],
      [",", "punct"],
      [`"ok"`, "attr"],
      [":", "punct"],
      ["true", "literal"],
      [",", "punct"],
      [`"v"`, "attr"],
      [":", "punct"],
      ["null", "literal"],
      ["}", "punct"],
    ]);
  });

  it("reads XML tags, attributes, comments and entities", () => {
    const [line] = highlight(`<a href="x">t &amp; u<!-- c --></a>`, "xml");
    expect(kindsOf(line)).toEqual([
      ["<", "punct"],
      ["a", "tag"],
      ["href", "attr"],
      ["=", "punct"],
      [`"x"`, "string"],
      [">", "punct"],
      ["t", "plain"],
      ["&amp;", "literal"],
      ["u", "plain"],
      ["<!-- c -->", "comment"],
      ["</", "punct"],
      ["a", "tag"],
      [">", "punct"],
    ]);
  });

  it("colours the script inside an HTML page as JavaScript", () => {
    const [line] = highlight(`<script>let a = 1</script>`, "html");
    expect(kindsOf(line)).toContainEqual(["let", "keyword"]);
    expect(kindsOf(line)).toContainEqual(["1", "number"]);
    expect(kindsOf(line).slice(-3)).toEqual([
      ["</", "punct"],
      ["script", "tag"],
      [">", "punct"],
    ]);
  });

  it("treats a stray < in markup as text", () => {
    expect(joined(highlight("a < b <", "xml"))).toBe("a < b <");
  });

  it("tells CSS selectors from properties", () => {
    const [line] = highlight(`.btn:hover { color: #fff; margin: 0 2px !important }`, "css");
    const kinds = kindsOf(line);
    expect(kinds[0]).toEqual([".btn", "tag"]);
    expect(kinds).toContainEqual(["color", "attr"]);
    expect(kinds).toContainEqual(["#fff", "number"]);
    expect(kinds).toContainEqual(["2px", "number"]);
    expect(kinds).toContainEqual(["!important", "keyword"]);
  });

  it("reads Python triple-quoted and prefixed strings and decorators", () => {
    const lines = highlight(`@app.route\ndef f():\n    return f"x" + """a\nb"""  # c`, "python");
    expect(lines[0]).toEqual([{ text: "@app.route", kind: "meta" }]);
    expect(kindsOf(lines[1])[0]).toEqual(["def", "keyword"]);
    expect(kindsOf(lines[2])).toContainEqual([`f"x"`, "string"]);
    expect(kindsOf(lines[3])).toEqual([
      [`b"""`, "string"],
      ["# c", "comment"],
    ]);
  });

  it("reads Rust chars, lifetimes, macros and attributes", () => {
    const [line] = highlight(`#[derive(Debug)] fn f<'a>(c: char) { println!("{}", '\\n'); }`, "rust");
    const kinds = kindsOf(line);
    expect(kinds[0]).toEqual(["#[derive(Debug)]", "meta"]);
    expect(kinds).toContainEqual(["'a", "meta"]);
    expect(kinds).toContainEqual(["println!", "meta"]);
    expect(kinds).toContainEqual(["'\\n'", "string"]);
  });

  it("reads C preprocessor lines only at a line start", () => {
    const lines = highlight(`#include <stdio.h>\nint a = b # c;`, "c");
    expect(lines[0]).toEqual([{ text: "#include <stdio.h>", kind: "meta" }]);
    expect(kindsOf(lines[1])).toContainEqual(["#", "punct"]);
  });

  it("reads shell variables, options and comments", () => {
    const [line] = highlight(`ls --all "$HOME" ${"$"}{x} a#b # c`, "shell");
    const kinds = kindsOf(line);
    expect(kinds).toContainEqual(["--all", "attr"]);
    expect(kinds).toContainEqual([`"$HOME"`, "string"]);
    expect(kinds).toContainEqual(["${x}", "variable"]);
    expect(kinds).toContainEqual(["# c", "comment"]);
    expect(kinds).not.toContainEqual(["#b # c", "comment"]);
  });

  it("reads PowerShell case-insensitively", () => {
    const [line] = highlight(`IF ($x -eq 1) { Get-ChildItem -Path 'a' } # c`, "powershell");
    const kinds = kindsOf(line);
    expect(kinds[0]).toEqual(["IF", "keyword"]);
    expect(kinds).toContainEqual(["$x", "variable"]);
    expect(kinds).toContainEqual(["-eq", "attr"]);
    expect(kinds).toContainEqual(["Get-ChildItem", "meta"]);
    expect(kinds).toContainEqual(["# c", "comment"]);
  });

  it("reads batch comments, labels and variables", () => {
    const lines = highlight(`REM note\n:loop\necho %PATH% %%i`, "batch");
    expect(lines[0]).toEqual([{ text: "REM note", kind: "comment" }]);
    expect(lines[1]).toEqual([{ text: ":loop", kind: "meta" }]);
    expect(kindsOf(lines[2])).toEqual([
      ["echo", "keyword"],
      ["%PATH%", "variable"],
      ["%%i", "variable"],
    ]);
  });

  it("reads SQL keywords in any case and doubled quotes", () => {
    const [line] = highlight(`select * FROM t WHERE n = 'it''s' -- c`, "sql");
    const kinds = kindsOf(line);
    expect(kinds[0]).toEqual(["select", "keyword"]);
    expect(kinds).toContainEqual(["FROM", "keyword"]);
    expect(kinds).toContainEqual(["'it''s'", "string"]);
    expect(kinds).toContainEqual(["-- c", "comment"]);
  });

  it("reads YAML keys, list items, values and comments", () => {
    const lines = highlight(`key: value\n  - name: "x" # c\nurl: http://a:b\nn: 3`, "yaml");
    expect(kindsOf(lines[0])[0]).toEqual(["key", "attr"]);
    expect(kindsOf(lines[1])).toEqual([
      ["-", "punct"],
      ["name", "attr"],
      [":", "punct"],
      [`"x"`, "string"],
      ["# c", "comment"],
    ]);
    expect(kindsOf(lines[2])[0]).toEqual(["url", "attr"]);
    expect(kindsOf(lines[3])).toContainEqual(["3", "number"]);
  });

  it("reads TOML tables, keys, dates and arrays", () => {
    const lines = highlight(`[server]\nport = 8080\nwhen = 2024-01-02T03:04:05Z\nlist = [1, 2]`, "toml");
    expect(lines[0]).toEqual([{ text: "[server]", kind: "tag" }]);
    expect(kindsOf(lines[1])).toEqual([
      ["port", "attr"],
      ["=", "punct"],
      ["8080", "number"],
    ]);
    expect(kindsOf(lines[2])).toContainEqual(["2024-01-02T03:04:05Z", "number"]);
    expect(kindsOf(lines[3])).toContainEqual(["[", "punct"]);
  });

  it("reads INI sections, keys and comments", () => {
    const lines = highlight(`; c\n[main]\nname = On`, "ini");
    expect(lines[0]).toEqual([{ text: "; c", kind: "comment" }]);
    expect(lines[1]).toEqual([{ text: "[main]", kind: "tag" }]);
    expect(kindsOf(lines[2])).toEqual([
      ["name", "attr"],
      ["=", "punct"],
      ["On", "literal"],
    ]);
  });

  it("marks diff lines by their first character", () => {
    const lines = highlight(`--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same`, "diff");
    expect(lines.map((l) => l[0].kind)).toEqual(["meta", "meta", "heading", "deleted", "inserted", "plain"]);
  });

  it("colours code fences in Markdown by their language", () => {
    const lines = highlight("# Title\ntext `code`\n```py\nimport os\n```\nafter", "markdown");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toEqual([{ text: "# Title", kind: "heading" }]);
    expect(kindsOf(lines[1])).toContainEqual(["`code`", "string"]);
    expect(lines[2]).toEqual([{ text: "```py", kind: "meta" }]);
    expect(kindsOf(lines[3])[0]).toEqual(["import", "keyword"]);
    expect(lines[4]).toEqual([{ text: "```", kind: "meta" }]);
    expect(lines[5]).toEqual([{ text: "after", kind: "plain" }]);
  });

  it("keeps an unclosed Markdown fence to the end of the text", () => {
    const text = "a\n~~~\nx\ny";
    const lines = highlight(text, "markdown");
    expect(joined(lines)).toBe(text);
    expect(lines[3]).toEqual([{ text: "y", kind: "plain" }]);
  });

  it("returns plain lines for an unknown language", () => {
    expect(highlight("if x\n", "cobol")).toEqual([[{ text: "if x", kind: "plain" }], []]);
  });

  it("returns one empty line for empty text", () => {
    expect(highlight("", "ts")).toEqual([[]]);
  });

  it("returns plain lines above the character cap", () => {
    const text = "x".repeat(HIGHLIGHT_MAX_CHARS + 1);
    expect(highlight(text, "ts")).toEqual([[{ text, kind: "plain" }]]);
  });

  it("returns plain lines above the line cap", () => {
    const lines = highlight("if\n".repeat(HIGHLIGHT_MAX_LINES), "ts");
    expect(lines).toHaveLength(HIGHLIGHT_MAX_LINES + 1);
    expect(lines[0]).toEqual([{ text: "if", kind: "plain" }]);
  });

  it("never reads the text as markup", () => {
    const [line] = highlight(`<img src=x onerror="alert(1)">`, "html");
    expect(line.every((t) => typeof t.text === "string")).toBe(true);
    expect(joined([line])).toBe(`<img src=x onerror="alert(1)">`);
  });
});

describe("the highlighter on hostile input", () => {
  const LONG = HIGHLIGHT_MAX_CHARS - 16;
  const cases: [string, string, string][] = [
    ["unclosed strings", "js", `"\\`.repeat(LONG / 2)],
    ["open brackets in Markdown", "markdown", "[".repeat(LONG)],
    ["link starts in Markdown", "markdown", "[a](".repeat(LONG / 4)],
    ["emphasis starts in Markdown", "markdown", "**a ".repeat(LONG / 4)],
    ["a YAML key with no colon", "yaml", `a${" ".repeat(LONG)}`],
    ["YAML key starts", "yaml", "a: ".repeat(LONG / 3)],
    ["an INI key with no equals sign", "ini", "k".repeat(LONG)],
    ["JSON quotes", "json", `"`.repeat(LONG)],
    ["CSS words before spaces", "css", "a ".repeat(LONG / 2)],
    ["markup tag starts", "html", "<a ".repeat(LONG / 3)],
    ["unclosed markup comments", "xml", "<!--".repeat(LONG / 4)],
    ["shell variables", "shell", "${".repeat(LONG / 2)],
    ["batch percent signs", "batch", "%a ".repeat(LONG / 3)],
    ["Rust raw strings", "rust", `r#"`.repeat(LONG / 3)],
    ["Python prefixes", "python", "rb".repeat(LONG / 2)],
    ["TOML key starts", "toml", "a.".repeat(LONG / 2)],
    ["SQL brackets", "sql", "[".repeat(LONG)],
    ["Rust attribute starts", "rust", "#[".repeat(LONG / 2)],
    ["CSS bang marks", "css", "! ".repeat(LONG / 2)],
    ["PowerShell type starts", "powershell", "[a".repeat(LONG / 2)],
    ["an INI key with trailing spaces", "ini", `k${" k".repeat(LONG / 2)}`],
  ];

  it.each(cases)("handles %s in linear time", (_name, lang, text) => {
    const start = performance.now();
    const lines = highlight(text, lang);
    const spent = performance.now() - start;
    expect(joined(lines)).toBe(text);
    expect(spent).toBeLessThan(200);
  });

  it("returns a 1 MB line at once", () => {
    const text = `"${"\\".repeat(1024 * 1024)}`;
    const start = performance.now();
    highlight(text, "js");
    expect(performance.now() - start).toBeLessThan(200);
  });
});
