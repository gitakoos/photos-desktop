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

import { afterEach, describe, expect, it, vi } from "vitest";
import { PasswordException } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDF_PAGES_MAX, PDF_TIMED_OUT, pdfLockOf, shownPages, withTimeout } from "./pdfOpen";

describe("the pages of a PDF shown", () => {
  it("shows every page of an ordinary file", () => {
    expect(shownPages(12)).toBe(12);
  });

  it("caps a forged page count", () => {
    expect(shownPages(2 ** 31 - 1)).toBe(PDF_PAGES_MAX);
    expect(shownPages(Infinity)).toBe(0);
    expect(shownPages(Number.NaN)).toBe(0);
    expect(shownPages(-5)).toBe(0);
  });
});

describe("a step of opening or drawing a PDF", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives up on a step that never ends", async () => {
    vi.useFakeTimers();
    const step = withTimeout(new Promise<never>(() => {}), 30_000);
    const seen = expect(step).rejects.toThrow(PDF_TIMED_OUT);

    await vi.advanceTimersByTimeAsync(30_000);

    await seen;
  });

  it("passes on a step that ends in time", async () => {
    await expect(withTimeout(Promise.resolve(7), 1000)).resolves.toBe(7);
  });

  it("passes on a step's own failure", async () => {
    await expect(withTimeout(Promise.reject(new Error("broken")), 1000)).rejects.toThrow("broken");
  });
});

describe("a PDF that will not open", () => {
  it("asks for the password of a locked one, and says so when the one given was wrong", () => {
    expect(pdfLockOf(new PasswordException("No password given", 1))).toBe("needed");
    expect(pdfLockOf(new PasswordException("Incorrect Password", 2))).toBe("wrong");
  });

  it("is not taken as locked when it is broken", () => {
    expect(pdfLockOf(new Error("Invalid PDF structure"))).toBeNull();
    expect(pdfLockOf(null)).toBeNull();
  });
});
