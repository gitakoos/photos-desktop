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
import { authorShown, detailsFileName, exactBytes, signatureState } from "./nodeDetails";

const good = (value: string | null) => ({ ok: true as const, value });
const bad = (claimed: string | null) => ({ ok: false as const, claimed });

describe("the signature banner of a file", () => {
  it("is verified, naming the content's signer, when all three held", () => {
    expect(signatureState({ keyAuthor: good("a@example.test"), nameAuthor: good("b@example.test"), contentAuthor: good("c@example.test") }, false)).toEqual({
      verified: true,
      by: "c@example.test",
    });
  });

  it("names the content when its signature failed", () => {
    expect(signatureState({ keyAuthor: good("a@example.test"), nameAuthor: good("a@example.test"), contentAuthor: bad("x@example.test") }, false)).toEqual({
      verified: false,
      failed: ["content"],
    });
  });

  it("names every part that failed, in order", () => {
    expect(signatureState({ keyAuthor: bad(null), nameAuthor: bad(null), contentAuthor: bad(null) }, false)).toEqual({
      verified: false,
      failed: ["key", "name", "content"],
    });
  });

  it("is not verified when the content's signer could not be read", () => {
    expect(signatureState({ keyAuthor: good("a@example.test"), nameAuthor: good("a@example.test") }, false)).toEqual({
      verified: false,
      failed: ["content"],
    });
  });

  it("is verified with no address for an anonymous uploader", () => {
    expect(signatureState({ keyAuthor: good(null), nameAuthor: good(null), contentAuthor: good(null) }, false)).toEqual({ verified: true, by: null });
  });
});

describe("the signature banner of a folder", () => {
  it("is verified, naming the key's signer, with no content signer", () => {
    expect(signatureState({ keyAuthor: good("a@example.test"), nameAuthor: good("b@example.test") }, true)).toEqual({
      verified: true,
      by: "a@example.test",
    });
  });

  it("names the name when its signature failed", () => {
    expect(signatureState({ keyAuthor: good("a@example.test"), nameAuthor: bad("b@example.test") }, true)).toEqual({
      verified: false,
      failed: ["name"],
    });
  });
});

describe("the signature banner with nothing read", () => {
  it("shows nothing", () => {
    expect(signatureState({}, false)).toBeNull();
  });
});

describe("the address shown for a signer", () => {
  it("is the verified one", () => {
    expect(authorShown(good("a@example.test"))).toBe("a@example.test");
  });

  it("is the claimed one when the check failed", () => {
    expect(authorShown(bad("x@example.test"))).toBe("x@example.test");
  });

  it("is none for an anonymous signer", () => {
    expect(authorShown(good(null))).toBeNull();
  });
});

describe("a byte count in full", () => {
  it("groups the digits as English does", () => {
    expect(exactBytes(2048576, "en")).toBe("2,048,576 B");
  });

  it("writes zero", () => {
    expect(exactBytes(0, "en")).toBe("0 B");
  });

  it("leaves a small count ungrouped", () => {
    expect(exactBytes(999, "en")).toBe("999 B");
  });
});

describe("the name the details are offered to save under", () => {
  it("is the item's own name for the full data", () => {
    expect(detailsFileName("Holiday.jpg", false, true)).toBe("Holiday.jpg-details.json");
  });

  it("is only the kind for a file without sensitive data", () => {
    expect(detailsFileName("Holiday.jpg", false, false)).toBe("file-details.json");
  });

  it("is only the kind for a folder without sensitive data", () => {
    expect(detailsFileName("Papers", true, false)).toBe("folder-details.json");
  });

  it("replaces the characters Windows refuses in a name", () => {
    expect(detailsFileName("a:b?c", false, true)).toBe("a_b_c-details.json");
  });

  it("falls back to a plain name for an empty one", () => {
    expect(detailsFileName("  ", true, true)).toBe("item-details.json");
  });
});
