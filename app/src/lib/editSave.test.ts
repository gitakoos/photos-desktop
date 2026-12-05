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
  localReplaceable,
  myFilesChoices,
  localPhotoFormat,
  localPhotoPlan,
  localVideoPlan,
  replaceLocalFile,
  saveChoices,
  saveLocal,
  savedMessage,
  videoSaveMode,
  type LocalReplaceSteps,
} from "./editSave";

/** A folder in memory with the host's rename and trash over it, writing down each step. */
function folder(files: string[], fail: { recycle?: boolean; rename?: boolean } = {}) {
  const here = new Set(files);
  const bin: string[] = [];
  const log: string[] = [];
  const steps: LocalReplaceSteps = {
    recycle: async (path) => {
      log.push(`recycle ${path}`);
      if (fail.recycle) throw new Error("that file could not be moved to the recycle bin");
      here.delete(path);
      bin.push(path);
    },
    rename: async (path, name) => {
      log.push(`rename ${path} ${name}`);
      const to = `${path.slice(0, path.lastIndexOf("\\") + 1)}${name}`;
      if (fail.rename || here.has(to)) throw new Error("a file with that name is already here");
      here.delete(path);
      here.add(to);
      return to;
    },
  };
  return { steps, here, bin, log };
}

describe("the save choices", () => {
  it("are Save as copy, and Replace the original where the source allows it", () => {
    expect(saveChoices(true)).toEqual(["copy", "replace"]);
    expect(saveChoices(false)).toEqual(["copy"]);
  });

  it("let a file on this computer be replaced only where it can be renamed and trashed and its copy goes beside it", () => {
    expect(localReplaceable({ canRename: true, canTrash: true, savesBeside: true })).toBe(true);
    expect(localReplaceable({})).toBe(true);
    expect(localReplaceable({ canRename: false })).toBe(false);
    expect(localReplaceable({ canTrash: false })).toBe(false);
    expect(localReplaceable({ savesBeside: false })).toBe(false);
    expect(localReplaceable(null)).toBe(false);
  });

  it("in My files are a copy with the folder and the network, and a replacement with the file", () => {
    expect(myFilesChoices({ content: true, place: true }, false)).toEqual(["copy", "replace"]);
    expect(myFilesChoices({ content: true, place: true }, true)).toEqual(["replace"]);
    expect(myFilesChoices({ content: true, place: false }, false)).toEqual(["replace"]);
    expect(myFilesChoices({ content: false, place: true }, false)).toEqual(["copy"]);
    expect(myFilesChoices({ content: true, place: true }, false, false)).toEqual(["copy"]);
  });
});

describe("a video edit's save", () => {
  it("replaces the original with one whole video", () => {
    expect(videoSaveMode("replace", "video", 1)).toBe("replace");
  });

  it("keeps the original for split parts, frames and GIFs", () => {
    expect(videoSaveMode("replace", "video", 2)).toBe("copy");
    expect(videoSaveMode("replace", "frame", 1)).toBe("copy");
    expect(videoSaveMode("replace", "gif", 1)).toBe("copy");
  });

  it("stays a copy when a copy was asked for", () => {
    expect(videoSaveMode("copy", "video", 1)).toBe("copy");
  });
});

describe("what a finished save says", () => {
  it("names the copy and the replacement", () => {
    expect(savedMessage({ mode: "copy" })).toEqual({ key: "editor.saved", warn: false });
    expect(savedMessage({ mode: "replace" })).toEqual({ key: "editor.replaced", warn: false });
  });

  it("says why the original was kept", () => {
    expect(savedMessage({ mode: "copy", kept: "album", albumFailed: true })).toEqual({ key: "editor.replaceKeptAlbum", warn: true });
    expect(savedMessage({ mode: "copy", kept: "other" })).toEqual({ key: "editor.replaceKept", warn: true });
    expect(savedMessage({ mode: "copy", kept: "motion" })).toEqual({ key: "editor.replaceKeptMotion", warn: true });
    expect(savedMessage({ mode: "copy", albumFailed: true })).toEqual({ key: "editor.albumAddFailed", warn: true });
  });

  it("names the format that could not be replaced, a photo's or a video's", () => {
    expect(savedMessage({ mode: "copy", kept: "format" })).toEqual({ key: "editor.replaceKeptFormat", warn: true });
    expect(savedMessage({ mode: "copy", kept: "format" }, "video")).toEqual({ key: "editor.replaceKeptVideoFormat", warn: true });
  });
});

describe("how an edit is saved on this computer", () => {
  it("writes a photo's replacement in the original's own format, whatever was picked for a copy", () => {
    expect(localPhotoPlan("C:\\p\\a.JPEG", "replace", "png", false)).toEqual({ mode: "replace", format: "jpeg" });
    expect(localPhotoPlan("C:\\p\\a.png", "replace", "jpeg", false)).toEqual({ mode: "replace", format: "png" });
    expect(localPhotoPlan("C:\\p\\a.webp", "replace", "jpeg", false)).toEqual({ mode: "replace", format: "webp" });
  });

  it("writes a copy in the format picked", () => {
    expect(localPhotoPlan("C:\\p\\a.jpg", "copy", "webp", false)).toEqual({ mode: "copy", format: "webp" });
  });

  it("keeps an original it cannot write and saves a JPEG copy", () => {
    expect(localPhotoPlan("C:\\p\\a.HEIC", "replace", "png", false)).toEqual({ mode: "copy", format: "jpeg", kept: "format" });
    expect(localPhotoPlan("C:\\p\\a.tif", "replace", "jpeg", false)).toEqual({ mode: "copy", format: "jpeg", kept: "format" });
  });

  it("keeps a motion photo and saves a JPEG copy", () => {
    expect(localPhotoPlan("C:\\p\\a.jpg", "replace", "jpeg", true)).toEqual({ mode: "copy", format: "jpeg", kept: "motion" });
  });

  it("replaces only an MP4 with an edited video", () => {
    expect(localVideoPlan("C:\\p\\clip.MP4", "replace")).toEqual({ mode: "replace" });
    expect(localVideoPlan("C:\\p\\clip.mov", "replace")).toEqual({ mode: "copy", kept: "format" });
    expect(localVideoPlan("C:\\p\\clip.mov", "copy")).toEqual({ mode: "copy" });
  });

  it("reads the formats an edit can be written in", () => {
    expect(localPhotoFormat("/home/u/a.jfif")).toBe("jpeg");
    expect(localPhotoFormat("/home/u/a.gif")).toBeNull();
    expect(localPhotoFormat("/home/u/noext")).toBeNull();
  });
});

describe("replacing a file on this computer", () => {
  const ORIGINAL = "C:\\p\\IMG_1.jpg";
  const WRITTEN = "C:\\p\\IMG_1_edit_1.jpg";

  it("trashes the original after the edit is written, then gives the edit its name", async () => {
    const { steps, here, bin, log } = folder([ORIGINAL, WRITTEN]);

    const done = await replaceLocalFile(steps, ORIGINAL, WRITTEN);

    expect(done).toEqual({ path: ORIGINAL, replaced: true });
    expect(log).toEqual([`recycle ${ORIGINAL}`, `rename ${WRITTEN} IMG_1.jpg`]);
    expect([...here]).toEqual([ORIGINAL]);
    expect(bin).toEqual([ORIGINAL]);
  });

  it("keeps both when the original will not go to the trash", async () => {
    const { steps, here } = folder([ORIGINAL, WRITTEN], { recycle: true });

    expect(await replaceLocalFile(steps, ORIGINAL, WRITTEN)).toEqual({ path: WRITTEN, replaced: false });
    expect([...here].sort()).toEqual([ORIGINAL, WRITTEN].sort());
  });

  it("leaves the edit under its own name when the rename fails after the original went", async () => {
    const { steps, here, bin } = folder([ORIGINAL, WRITTEN], { rename: true });

    expect(await replaceLocalFile(steps, ORIGINAL, WRITTEN)).toEqual({ path: WRITTEN, replaced: true });
    expect([...here]).toEqual([WRITTEN]);
    expect(bin).toEqual([ORIGINAL]);
  });
});

describe("a save on this computer", () => {
  const ORIGINAL = "C:\\p\\IMG_1.jpg";
  const WRITTEN = "C:\\p\\IMG_1_edit_1.jpg";

  it("as a copy writes it and touches nothing else", async () => {
    const { steps, log } = folder([ORIGINAL]);

    expect(await saveLocal(steps, ORIGINAL, { mode: "copy" }, async () => WRITTEN)).toEqual({ result: WRITTEN, outcome: { mode: "copy" } });
    expect(log).toEqual([]);
  });

  it("in the original's place reports a replacement, or the copy kept when the original stayed", async () => {
    const ok = folder([ORIGINAL, WRITTEN]);
    expect(await saveLocal(ok.steps, ORIGINAL, { mode: "replace" }, async () => WRITTEN)).toEqual({ result: ORIGINAL, outcome: { mode: "replace" } });

    const stuck = folder([ORIGINAL, WRITTEN], { recycle: true });
    expect(await saveLocal(stuck.steps, ORIGINAL, { mode: "replace" }, async () => WRITTEN)).toEqual({ result: WRITTEN, outcome: { mode: "copy", kept: "other" } });
  });

  it("as a copy that stands in for a replacement says why, touching nothing else", async () => {
    const { steps, log } = folder([ORIGINAL]);

    expect(await saveLocal(steps, ORIGINAL, { mode: "copy", kept: "format" }, async () => WRITTEN)).toEqual({
      result: WRITTEN,
      outcome: { mode: "copy", kept: "format" },
    });
    expect(log).toEqual([]);
  });

  it("touches nothing when the edit could not be written", async () => {
    const { steps, log } = folder([ORIGINAL]);

    await expect(saveLocal(steps, ORIGINAL, { mode: "replace" }, async () => Promise.reject("disk full"))).rejects.toBe("disk full");
    expect(log).toEqual([]);
  });
});
