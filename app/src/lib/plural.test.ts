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
import { pluralKey } from "./plural";
import { cs } from "./locales/cs";
import { en } from "./locales/en";
import { pl } from "./locales/pl";
import { sl } from "./locales/sl";

describe("the plural form a count takes", () => {
  it("is the one form for a single item in English", () => {
    expect(pluralKey(en, "en", "importReview.unreadable", 1)).toBe("importReview.unreadable.one");
  });

  it("is the other form for several items in English", () => {
    expect(pluralKey(en, "en", "importReview.unreadable", 3)).toBe("importReview.unreadable.other");
  });

  it("is the few form for three items in Czech", () => {
    expect(pluralKey(cs, "cs", "importReview.unreadable", 3)).toBe("importReview.unreadable.few");
  });

  it("is the other form for five items in Czech", () => {
    expect(pluralKey(cs, "cs", "importReview.unreadable", 5)).toBe("importReview.unreadable.other");
  });

  it("is the two form for two items in Slovenian", () => {
    expect(pluralKey(sl, "sl", "importReview.unreadable", 2)).toBe("importReview.unreadable.two");
  });

  it("words two photos in Czech with the few form the phone uses", () => {
    expect(cs[pluralKey(cs, "cs", "common.photoCount", 2)]).toBe("{count} fotky");
  });

  it("words five photos in Czech with the other form the phone uses", () => {
    expect(cs[pluralKey(cs, "cs", "common.photoCount", 5)]).toBe("{count} fotek");
  });

  it("words one photo in Czech with the one form the phone uses", () => {
    expect(cs[pluralKey(cs, "cs", "common.photoCount", 1)]).toBe("{count} fotka");
  });

  it("asks for two characters in Polish with the few form", () => {
    expect(pl[pluralKey(pl, "pl", "protect.tooShort", 2)]).toBe("Użyj co najmniej {n} znaki.");
  });

  it("asks for eight characters in Polish with the many form", () => {
    expect(pl[pluralKey(pl, "pl", "protect.tooShort", 8)]).toBe("Użyj co najmniej {n} znaków.");
  });

  it("words a single marked duplicate in the singular", () => {
    expect(en[pluralKey(en, "en", "duplicates.confirmMessage", 1)]).toBe(
      "The selected copy ({size}) goes to the trash, where it can be restored. The rest stay.",
    );
  });

  it("words two Slovene copies to the trash with the dual form", () => {
    expect(sl[pluralKey(sl, "sl", "duplicates.confirmMessage", 2)]).toBe(
      "Izbrani kopiji ({size}) gresta v koš, od koder ju lahko obnovite. Ostalo ostane.",
    );
  });

  it("falls back to the other form when the dictionary lacks the one the language asks for", () => {
    expect(pluralKey({ "x.other": "x" }, "cs", "x", 3)).toBe("x.other");
  });
});
