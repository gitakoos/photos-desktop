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
import { cs } from "./locales/cs";
import { de } from "./locales/de";
import { en } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { hu } from "./locales/hu";
import { it as itLocale } from "./locales/it";
import { nl } from "./locales/nl";
import { pl } from "./locales/pl";
import { sk } from "./locales/sk";
import { sl } from "./locales/sl";
import { WHATS_NEW_CLOSING, WHATS_NEW_SEE_ALL, whatsNewSections, type WhatsNewSection } from "./whatsNewCards";

const titles = (sections: WhatsNewSection[]) => sections.map((s) => [s.heading, s.cards.map((c) => c.title)]);

const improvedTitles = [
  "whatsNew.longVideosTitle", "whatsNew.videoSoundTitle", "whatsNew.videoStartTitle", "whatsNew.audioTracksTitle",
  "whatsNew.uploadProgressTitle", "whatsNew.faceGroupsTitle", "whatsNew.textSearchTitle", "whatsNew.thumbnailsTitle",
  "whatsNew.driveBackupTitle",
];

describe("the what's new cards", () => {
  it("show six new cards with the edit-in-any-app card on Windows", () => {
    expect(titles(whatsNewSections("windows"))).toEqual([
      [
        "whatsNew.newHeading",
        [
          "whatsNew.zipSaveTitle", "whatsNew.zipOpenTitle", "whatsNew.pdfPasswordTitle", "whatsNew.tracksTitle",
          "whatsNew.dateWordsTitle", "whatsNew.editAnywhereTitle",
        ],
      ],
      ["whatsNew.improvedHeading", improvedTitles],
    ]);
  });

  it("show the same cards on Linux", () => {
    expect(whatsNewSections("linux")).toEqual(whatsNewSections("windows"));
  });

  it("leave the edit-in-any-app card out on a Mac", () => {
    expect(titles(whatsNewSections("mac"))).toEqual([
      [
        "whatsNew.newHeading",
        [
          "whatsNew.zipSaveTitle", "whatsNew.zipOpenTitle", "whatsNew.pdfPasswordTitle", "whatsNew.tracksTitle",
          "whatsNew.dateWordsTitle",
        ],
      ],
      ["whatsNew.improvedHeading", improvedTitles],
    ]);
  });

  it("give every new card a text and no improved card one", () => {
    const [added, improved] = whatsNewSections("windows");
    expect(added.cards.filter((c) => !c.body)).toEqual([]);
    expect(improved.cards.filter((c) => c.body)).toEqual([]);
  });

  // The window asks for these keys through a template, which the key scan of the sources cannot see.
  it("have a title and a text on every platform in every locale", () => {
    const dicts = { en, cs, de, es, fr, hu, it: itLocale, nl, pl, sk, sl } as Record<string, Record<string, string>>;
    const keys = (["windows", "linux", "mac"] as const).flatMap((p) =>
      whatsNewSections(p).flatMap((s) => [s.heading, ...s.cards.flatMap((c) => (c.body ? [c.title, c.body] : [c.title]))]),
    ).concat(WHATS_NEW_CLOSING, WHATS_NEW_SEE_ALL);
    const missing = Object.entries(dicts).flatMap(([lang, dict]) => keys.filter((k) => !dict[k]).map((k) => `${lang} ${k}`));
    expect(Object.keys(dicts)).toHaveLength(11);
    expect(missing).toEqual([]);
  });
});
