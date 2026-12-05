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
import { expiryAllowed, expiryRange, fromDateField, initialOf, shareErrorKey, splitAddresses, toDateField } from "./share";

// Noon local time on 1 December 2026: far from midnight, so no time zone moves the day.
const NOW = new Date(2026, 11, 1, 12, 0, 0).getTime();

describe("the addresses typed into the invite field", () => {
  it("takes one address", () => {
    expect(splitAddresses("anna@proton.me")).toEqual({ emails: ["anna@proton.me"], invalid: [] });
  });

  it("parts several by commas, semicolons, spaces and new lines", () => {
    expect(splitAddresses("a@x.com, b@x.com;c@x.com d@x.com\ne@x.com").emails).toEqual([
      "a@x.com",
      "b@x.com",
      "c@x.com",
      "d@x.com",
      "e@x.com",
    ]);
  });

  it("takes the address out of a pasted name and address", () => {
    expect(splitAddresses("Anna Kovacs <anna@proton.me>, b@x.com")).toEqual({ emails: ["anna@proton.me", "b@x.com"], invalid: [] });
  });

  it("keeps each address once, whatever its case", () => {
    expect(splitAddresses("a@x.com A@X.com").emails).toEqual(["a@x.com"]);
  });

  it("hands back what is not an address as it was typed", () => {
    expect(splitAddresses("a@x.com anna")).toEqual({ emails: ["a@x.com"], invalid: ["anna"] });
  });

  it("finds nothing in an empty field", () => {
    expect(splitAddresses("  ,  ")).toEqual({ emails: [], invalid: [] });
  });
});

describe("a link's expiry date", () => {
  it("reads a picked day as lasting to its end", () => {
    expect(fromDateField("2026-12-24")).toBe(new Date(2026, 11, 24, 23, 59, 59, 999).getTime());
  });

  it("reads a malformed day as no date", () => {
    expect(fromDateField("")).toBeNaN();
  });

  it("writes an instant as its local day", () => {
    expect(toDateField(NOW)).toBe("2026-12-01");
  });

  it("may be set from tomorrow to ninety days ahead", () => {
    expect(expiryRange(NOW)).toEqual({ min: "2026-12-02", max: "2027-03-01" });
  });

  it("refuses today", () => {
    expect(expiryAllowed("2026-12-01", NOW)).toBe(false);
  });

  it("takes the last allowed day and refuses the one after", () => {
    expect(expiryAllowed("2027-03-01", NOW)).toBe(true);
    expect(expiryAllowed("2027-03-02", NOW)).toBe(false);
  });
});

describe("the words for a failed share call", () => {
  it("says the connection is down for an offline refusal", () => {
    expect(shareErrorKey(new Error("SHARE_OFFLINE"))).toBe("share.offline");
  });

  it("names a refused address", () => {
    expect(shareErrorKey(new Error("SHARE_BAD_EMAIL"))).toBe("share.badEmail");
  });

  it("says only that it failed for an SDK message, which may quote addresses", () => {
    expect(shareErrorKey(new Error("Cannot share vol~1 with a@b.com"))).toBe("share.failed");
  });
});

describe("a person's round mark", () => {
  it("is the address's first letter, upper case", () => {
    expect(initialOf(" anna@proton.me")).toBe("A");
  });

  it("is a question mark for an empty address", () => {
    expect(initialOf("")).toBe("?");
  });
});
