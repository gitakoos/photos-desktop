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
import { whatsNewSections, type WhatsNewSection } from "./whatsNewCards";

const bodies = (sections: WhatsNewSection[]) => sections.map((s) => [s.heading, s.cards.map((c) => c.body)]);

describe("the what's new cards", () => {
  it("show the Recycle Bin, video conversion and File Explorer cards on Windows", () => {
    expect(bodies(whatsNewSections("windows"))).toEqual([
      [
        "whatsNew.newHeading",
        [
          "whatsNew.myFilesBody", "whatsNew.computersBody", "whatsNew.shareBody", "whatsNew.editSaveBody",
          "whatsNew.collageBody", "whatsNew.albumSelectBody", "whatsNew.textSearchBody", "whatsNew.calendarBody",
          "whatsNew.fileTypesBody", "whatsNew.fullSizeBody", "whatsNew.placeFromFileBody", "whatsNew.previewsBody",
          "whatsNew.explorerDeleteBody",
        ],
      ],
      [
        "whatsNew.improvedHeading",
        [
          "whatsNew.importsBody", "whatsNew.hiddenBody", "whatsNew.dateChangesBody", "whatsNew.peopleBody",
          "whatsNew.speedBody", "whatsNew.languagesBody", "whatsNew.smallFixesBody",
        ],
      ],
    ]);
  });

  it("word the computers and file types cards for Linux, with its own smaller fixes", () => {
    expect(bodies(whatsNewSections("linux"))).toEqual([
      [
        "whatsNew.newHeading",
        [
          "whatsNew.myFilesBody", "whatsNew.computersBodyTrash", "whatsNew.shareBody", "whatsNew.editSaveBody",
          "whatsNew.collageBody", "whatsNew.albumSelectBody", "whatsNew.textSearchBody", "whatsNew.calendarBody",
          "whatsNew.fileTypesBodyOther", "whatsNew.fullSizeBody", "whatsNew.placeFromFileBody", "whatsNew.previewsBody",
        ],
      ],
      [
        "whatsNew.improvedHeading",
        [
          "whatsNew.importsBody", "whatsNew.hiddenBody", "whatsNew.dateChangesBody", "whatsNew.peopleBody",
          "whatsNew.speedBody", "whatsNew.languagesBody", "whatsNew.smallFixesBodyLinux",
        ],
      ],
    ]);
  });

  it("word the computers and file types cards for a Mac, with its own smaller fixes", () => {
    expect(bodies(whatsNewSections("mac"))).toEqual([
      [
        "whatsNew.newHeading",
        [
          "whatsNew.myFilesBody", "whatsNew.computersBodyTrash", "whatsNew.shareBody", "whatsNew.editSaveBody",
          "whatsNew.collageBody", "whatsNew.albumSelectBody", "whatsNew.textSearchBody", "whatsNew.calendarBody",
          "whatsNew.fileTypesBodyOther", "whatsNew.fullSizeBody", "whatsNew.placeFromFileBody", "whatsNew.previewsBody",
        ],
      ],
      [
        "whatsNew.improvedHeading",
        [
          "whatsNew.importsBody", "whatsNew.hiddenBody", "whatsNew.dateChangesBody", "whatsNew.peopleBody",
          "whatsNew.speedBody", "whatsNew.languagesBody", "whatsNew.smallFixesBodyMac",
        ],
      ],
    ]);
  });

  // The window asks for these keys through a template, which the key scan of the sources cannot see.
  it("have a title and a text on every platform in every locale", () => {
    const dicts = { en, cs, de, es, fr, hu, it: itLocale, nl, pl, sk, sl } as Record<string, Record<string, string>>;
    const keys = (["windows", "linux", "mac"] as const).flatMap((p) =>
      whatsNewSections(p).flatMap((s) => [s.heading, ...s.cards.flatMap((c) => [c.title, c.body])]),
    );
    const missing = Object.entries(dicts).flatMap(([lang, dict]) => keys.filter((k) => !dict[k]).map((k) => `${lang} ${k}`));
    expect(Object.keys(dicts)).toHaveLength(11);
    expect(missing).toEqual([]);
  });
});
