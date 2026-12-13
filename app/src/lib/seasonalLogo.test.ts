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
import normalLogo from "../assets/applogo.png";
import christmasLogo from "../assets/applogo-christmas.svg";
import { appLogoAt, seasonAt, type Season } from "./seasonalLogo";

const day = (year: number, month: number, date: number) => new Date(year, month - 1, date, 12);

describe("seasonal logo", () => {
  it("shows the normal logo on November 30", () => {
    expect(appLogoAt(day(2026, 11, 30), true)).toEqual({ src: normalLogo, className: "" });
  });

  it("shows the Christmas logo from December 1", () => {
    expect(appLogoAt(day(2026, 12, 1), true)).toEqual({ src: christmasLogo, className: "app-logo-christmas" });
  });

  it("shows the Christmas logo over the new year", () => {
    expect(appLogoAt(day(2027, 1, 1), true).src).toBe(christmasLogo);
  });

  it("shows the Christmas logo on January 6, its last day", () => {
    expect(appLogoAt(day(2027, 1, 6), true).src).toBe(christmasLogo);
  });

  it("shows the normal logo again on January 7", () => {
    expect(appLogoAt(day(2027, 1, 7), true).src).toBe(normalLogo);
  });

  it("shows the normal logo with the switch off, even at Christmas", () => {
    expect(appLogoAt(day(2026, 12, 24), false)).toEqual({ src: normalLogo, className: "" });
  });

  it("finds a season that stays inside one year", () => {
    const spring: Season = { key: "spring", from: { month: 3, day: 20 }, to: { month: 4, day: 2 }, logo: "s", className: "s" };
    expect(seasonAt(day(2026, 3, 19), [spring])).toBeNull();
    expect(seasonAt(day(2026, 3, 20), [spring])).toBe(spring);
    expect(seasonAt(day(2026, 4, 2), [spring])).toBe(spring);
    expect(seasonAt(day(2026, 4, 3), [spring])).toBeNull();
  });
});
