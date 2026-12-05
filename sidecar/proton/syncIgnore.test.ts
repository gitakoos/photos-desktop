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

import { builtInSkip, SyncIgnore } from "./syncIgnore.ts";

const rules = (files: Record<string, string>, ignoreCase = true): SyncIgnore => {
  const ig = new SyncIgnore(ignoreCase);
  for (const [base, text] of Object.entries(files)) ig.setFile(base, text);
  return ig;
};

describe("builtInSkip", () => {
  it("skips Windows and macOS system files whatever their case", () => {
    expect(builtInSkip("desktop.ini", "file")).toBe(true);
    expect(builtInSkip("Thumbs.db", "file")).toBe(true);
    expect(builtInSkip(".DS_Store", "file")).toBe(true);
    expect(builtInSkip("$RECYCLE.BIN", "dir")).toBe(true);
    expect(builtInSkip("System Volume Information", "dir")).toBe(true);
    expect(builtInSkip("._photo.jpg", "file")).toBe(true);
  });

  it("skips Office and LibreOffice lock files", () => {
    expect(builtInSkip("~$report.docx", "file")).toBe(true);
    expect(builtInSkip(".~lock.budget.ods#", "file")).toBe(true);
  });

  it("skips temporary and half-downloaded files", () => {
    expect(builtInSkip("save.tmp", "file")).toBe(true);
    expect(builtInSkip("~WRL0001.TMP", "file")).toBe(true);
    expect(builtInSkip("cache.temp", "file")).toBe(true);
    expect(builtInSkip("movie.mkv.crdownload", "file")).toBe(true);
    expect(builtInSkip("setup.exe.part", "file")).toBe(true);
    expect(builtInSkip(".notes.txt.swp", "file")).toBe(true);
  });

  it("skips every link", () => {
    expect(builtInSkip("photos", "link")).toBe(true);
  });

  it("keeps ordinary files, dot files and the rules file itself", () => {
    expect(builtInSkip("report.docx", "file")).toBe(false);
    expect(builtInSkip(".gitignore", "file")).toBe(false);
    expect(builtInSkip(".protonignore", "file")).toBe(false);
    expect(builtInSkip("template.tmpl", "file")).toBe(false);
    expect(builtInSkip("parts", "dir")).toBe(false);
  });
});

describe("SyncIgnore", () => {
  it("keeps everything when there are no rules", () => {
    const ig = rules({});

    expect(ig.ignores("a/b/c.txt", "file")).toBe(false);
  });

  it("matches a name without a slash at any depth", () => {
    const ig = rules({ "": "*.log\n" });

    expect(ig.ignores("run.log", "file")).toBe(true);
    expect(ig.ignores("deep/inside/run.log", "file")).toBe(true);
    expect(ig.ignores("run.txt", "file")).toBe(false);
  });

  it("anchors a pattern with a leading slash to the rules file's folder", () => {
    const ig = rules({ "": "/build\n" });

    expect(ig.ignores("build", "dir")).toBe(true);
    expect(ig.ignores("src/build", "dir")).toBe(false);
  });

  it("anchors a pattern with a slash in the middle", () => {
    const ig = rules({ "": "docs/*.pdf\n" });

    expect(ig.ignores("docs/a.pdf", "file")).toBe(true);
    expect(ig.ignores("other/docs/a.pdf", "file")).toBe(false);
  });

  it("applies a trailing-slash rule to folders only", () => {
    const ig = rules({ "": "cache/\n" });

    expect(ig.ignores("cache", "dir")).toBe(true);
    expect(ig.ignores("cache", "file")).toBe(false);
  });

  it("leaves out everything under an ignored folder", () => {
    const ig = rules({ "": "node_modules/\n" });

    expect(ig.ignores("app/node_modules/pkg/index.js", "file")).toBe(true);
  });

  it("brings a file back with a negation", () => {
    const ig = rules({ "": "*.log\n!keep.log\n" });

    expect(ig.ignores("keep.log", "file")).toBe(false);
    expect(ig.ignores("other.log", "file")).toBe(true);
  });

  it("never brings a file back from under an ignored folder", () => {
    const ig = rules({ "": "secret/\n!secret/open.txt\n" });

    expect(ig.ignores("secret/open.txt", "file")).toBe(true);
  });

  it("lets the last matching rule of a file win", () => {
    const ig = rules({ "": "!a.txt\na.txt\n" });

    expect(ig.ignores("a.txt", "file")).toBe(true);
  });

  it("matches a double star across folders", () => {
    const ig = rules({ "": "photos/**/raw\n" });

    expect(ig.ignores("photos/raw", "dir")).toBe(true);
    expect(ig.ignores("photos/2026/12/raw", "dir")).toBe(true);
    expect(ig.ignores("other/raw", "dir")).toBe(false);
  });

  it("skips comments and blank lines", () => {
    const ig = rules({ "": "# a comment\n\n#a.txt\n" });

    expect(ig.ignores("a.txt", "file")).toBe(false);
    expect(ig.ignores("# a comment", "file")).toBe(false);
  });

  it("reads a rules file saved with a byte order mark and Windows line ends", () => {
    const ig = rules({ "": "\uFEFF*.bak\r\nold/\r\n" });

    expect(ig.ignores("a.bak", "file")).toBe(true);
    expect(ig.ignores("old", "dir")).toBe(true);
  });

  it("applies a nested rules file only under its own folder", () => {
    const ig = rules({ projects: "*.o\n" });

    expect(ig.ignores("projects/main.o", "file")).toBe(true);
    expect(ig.ignores("projects/sub/main.o", "file")).toBe(true);
    expect(ig.ignores("main.o", "file")).toBe(false);
  });

  it("lets a deeper rules file bring back what a higher one leaves out", () => {
    const ig = rules({ "": "*.pdf\n", keep: "!*.pdf\n" });

    expect(ig.ignores("keep/a.pdf", "file")).toBe(false);
    expect(ig.ignores("other/a.pdf", "file")).toBe(true);
  });

  it("lets a deeper rules file leave out what a higher one brings back", () => {
    const ig = rules({ "": "*.pdf\n!important.pdf\n", drafts: "important.pdf\n" });

    expect(ig.ignores("important.pdf", "file")).toBe(false);
    expect(ig.ignores("drafts/important.pdf", "file")).toBe(true);
  });

  it("does not let a rules file inside an ignored folder bring anything back", () => {
    const ig = rules({ "": "private/\n", private: "!*\n" });

    expect(ig.ignores("private/a.txt", "file")).toBe(true);
  });

  it("does not apply a folder's own rules file to the folder itself", () => {
    const ig = rules({ inner: "inner\n" });

    expect(ig.ignores("inner", "dir")).toBe(false);
  });

  it("keeps built-in skips even when a rule negates them", () => {
    const ig = rules({ "": "!desktop.ini\n!~$*\n!*.tmp\n" });

    expect(ig.ignores("desktop.ini", "file")).toBe(true);
    expect(ig.ignores("~$lock.docx", "file")).toBe(true);
    expect(ig.ignores("sub/a.tmp", "file")).toBe(true);
  });

  it("leaves out everything under a built-in skipped folder", () => {
    const ig = rules({});

    expect(ig.ignores("$RECYCLE.BIN/x/file.txt", "file")).toBe(true);
  });

  it("matches names whatever their case when the disk ignores case", () => {
    const ig = rules({ "": "*.LOG\n" }, true);

    expect(ig.ignores("run.log", "file")).toBe(true);
  });

  it("matches names by exact case when the disk keeps case", () => {
    const ig = rules({ "": "*.LOG\n" }, false);

    expect(ig.ignores("run.log", "file")).toBe(false);
    expect(ig.ignores("run.LOG", "file")).toBe(true);
  });

  it("forgets a rules file taken out", () => {
    const ig = rules({ "": "a.txt\n" });
    ig.setFile("", null);

    expect(ig.ignores("a.txt", "file")).toBe(false);
    expect(ig.hasFile("")).toBe(false);
  });

  it("answers again after a rules file changes", () => {
    const ig = rules({ "": "old/\n" });
    expect(ig.ignores("old/a.txt", "file")).toBe(true);
    ig.setFile("", "new/\n");

    expect(ig.ignores("old/a.txt", "file")).toBe(false);
  });

  it("reads the folder dialog's escaped picks as the exact names", () => {
    const ig = rules({ "": "/a\\*b/\\[x\\]\\?.txt\n/odd\\ /\n" }, false);

    expect(ig.ignores("a*b/[x]?.txt", "file")).toBe(true);
    expect(ig.ignores("aXb/[x]?.txt", "file")).toBe(false);
    expect(ig.ignores("odd ", "dir")).toBe(true);
    expect(ig.ignores("odd", "dir")).toBe(false);
  });

  it("syncs the rules file itself unless a rule names it", () => {
    expect(rules({ "": "*.log\n" }).ignores(".protonignore", "file")).toBe(false);
    expect(rules({ "": ".protonignore\n" }).ignores(".protonignore", "file")).toBe(true);
  });
});
