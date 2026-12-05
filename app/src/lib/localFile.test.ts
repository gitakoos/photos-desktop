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


import { describe, it, expect } from "vitest";
import {
  canUpload,
  classifyFailure,
  deletePrompt,
  isCancelled,
  isNameTaken,
  looksLikeVideo,
  needsDecode,
  untilNameFree,
} from "./localFile";
import { en } from "./locales/en";
import { hu } from "./locales/hu";
import { de } from "./locales/de";
import { cs } from "./locales/cs";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { it as itLocale } from "./locales/it";
import { nl } from "./locales/nl";
import { pl } from "./locales/pl";
import { sk } from "./locales/sk";
import { sl } from "./locales/sl";

const locales = { en, hu, de, cs, es, fr, it: itLocale, nl, pl, sk, sl };

describe("what a file opened from the disk is", () => {
  it("sends every still the engine cannot draw to the host", () => {
    expect(needsDecode("C:\\a\\IMG_1.HIF")).toBe(true);
    expect(needsDecode("scan.jxl")).toBe(true);
    expect(needsDecode("DSC_1.NEF")).toBe(true);
    expect(needsDecode("IMG_1.cr3")).toBe(true);
    expect(needsDecode("paint.bmp")).toBe(false);
    expect(needsDecode("a.jpg")).toBe(false);
  });

  it("knows every video type the upload takes", () => {
    expect(looksLikeVideo("old.wmv")).toBe(true);
    expect(looksLikeVideo("cam.MTS")).toBe(true);
    expect(looksLikeVideo("film.ogv")).toBe(true);
    expect(looksLikeVideo("a.jxl")).toBe(false);
  });

  it("offers the upload for every type in the table and nothing else", () => {
    expect(canUpload("IMG_1.hif")).toBe(true);
    expect(canUpload("B0001.3fr")).toBe(true);
    expect(canUpload("clip.m2ts")).toBe(true);
    expect(canUpload("notes.txt")).toBe(false);
    expect(canUpload("logo.svg")).toBe(false);
  });
});

describe("deletePrompt", () => {
  it("asks the platform's own question while the host can trash the file or has not said", () => {
    expect(deletePrompt(true, "windows")).toEqual({ kind: "confirm", messageKey: "local.deleteMessage" });
    expect(deletePrompt(undefined, "mac")).toEqual({ kind: "confirm", messageKey: "local.deleteMessageMac" });
    expect(deletePrompt(true, "linux")).toEqual({ kind: "confirm", messageKey: "local.deleteMessageLinux" });
  });

  it("says the file is out of reach instead of asking, before anything is confirmed", () => {
    expect(deletePrompt(false, "linux")).toEqual({
      kind: "outOfReach",
      titleKey: "local.trashOutOfReachTitleLinux",
      messageKey: "local.trashOutOfReachLinux",
    });
  });

  it("has every key it can name in all 11 languages, with the file's name in the message", () => {
    const keys = [deletePrompt(false, "linux"), deletePrompt(true, "linux")].flatMap((p) =>
      p.kind === "outOfReach" ? [p.titleKey, p.messageKey] : [p.messageKey],
    );
    for (const [code, table] of Object.entries(locales)) {
      for (const key of keys) expect(table[key], `${code} ${key}`).toBeTruthy();
      expect(table["local.trashOutOfReachLinux"], code).toContain("{name}");
    }
  });
});

describe("saving an edited copy where the save dialog asks", () => {
  // As the save command words it for a name that is already there.
  const TAKEN = "name taken: a file with that name is already there, so nothing was written";

  it("reads a dismissed dialog as nothing done, and anything else as a failure", () => {
    expect(isCancelled("cancelled")).toBe(true);
    expect(isCancelled(new Error("cancelled"))).toBe(true);
    expect(isCancelled(TAKEN)).toBe(false);
  });

  it("asks again while the picked name is taken, and stops on a dismissed dialog or a failure", async () => {
    expect(isNameTaken(TAKEN)).toBe(true);
    expect(isNameTaken("cancelled")).toBe(false);

    const answers: unknown[] = [TAKEN, TAKEN, "saved.jpg"];
    let told = 0;
    const attempt = () => {
      const next = answers.shift();
      return next === "saved.jpg" ? Promise.resolve(next) : Promise.reject(next);
    };
    await expect(untilNameFree(attempt, () => told++)).resolves.toBe("saved.jpg");
    expect(told).toBe(2);

    const dismissed: unknown[] = [TAKEN, "cancelled"];
    await expect(untilNameFree(() => Promise.reject(dismissed.shift()), () => {})).rejects.toBe("cancelled");
    await expect(untilNameFree(() => Promise.reject("disk full"), () => {})).rejects.toBe("disk full");
  });

  it("has its wording in all 11 languages", () => {
    const keys = [
      "editor.saveCopyWhereLinux",
      "editor.nameTakenLinux",
    ];
    for (const [code, table] of Object.entries(locales)) {
      for (const key of keys) expect(table[key], `${code} ${key}`).toBeTruthy();
    }
  });
});

describe("why a file from the disk did not open", () => {
  it("is not a photo or video when the host refused its type", () => {
    expect(classifyFailure("that file is not a photo or a video")).toBe("notMedia");
  });

  it("is missing when Windows could not find it", () => {
    expect(classifyFailure("open failed (os error 2)")).toBe("missing");
  });

  it("is unknown for any other failure", () => {
    expect(classifyFailure("that file belongs to the app")).toBe("unknown");
  });
});
