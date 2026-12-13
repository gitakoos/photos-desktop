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
import { zipEntryViewOf, zipErrorKey, zipLockOf, zipPreviewCap, zipReadKindOf, zipSaveNeedsPassword } from "./zipView";
import { DOCUMENT_MAX, TEXT_MAX } from "./filePreview";

describe("how a file inside a zip is shown", () => {
  it("shows a photo, plays a video or a sound, by its name", () => {
    expect(zipEntryViewOf("trip/IMG_1.JPG")).toEqual({ show: "image", mediaType: "image/jpeg" });
    expect(zipEntryViewOf("clip.mp4")).toEqual({ show: "video", mediaType: "video/mp4" });
    expect(zipEntryViewOf("voice.m4a")).toEqual({ show: "audio", mediaType: "audio/mp4" });
  });

  it("draws a PDF, a text and a Word file as the viewer draws them on Drive", () => {
    expect(zipEntryViewOf("docs/invoice.pdf")).toEqual({ show: "document", kind: "pdf" });
    expect(zipEntryViewOf("readme.txt")).toEqual({ show: "document", kind: "text" });
    expect(zipEntryViewOf("notes.md")).toEqual({ show: "document", kind: "markdown" });
    expect(zipEntryViewOf("letter.docx")).toEqual({ show: "document", kind: "docx" });
  });

  it("has no view for a zip inside the zip or a file it cannot read", () => {
    expect(zipEntryViewOf("inner.zip")).toBeNull();
    expect(zipEntryViewOf("setup.exe")).toBeNull();
    expect(zipEntryViewOf("raw.heic")).toBeNull();
  });
});

describe("how much of a file of a zip the viewer unpacks", () => {
  it("caps no photo, video or sound, which are read in ranges as they play", () => {
    expect(zipPreviewCap({ show: "video", mediaType: "video/mp4" })).toBeNull();
    expect(zipPreviewCap({ show: "image", mediaType: "image/png" })).toBeNull();
    expect(zipPreviewCap({ show: "audio", mediaType: "audio/flac" })).toBeNull();
  });

  it("caps a document whole, a text least", () => {
    expect(zipPreviewCap({ show: "document", kind: "pdf" })).toBe(DOCUMENT_MAX);
    expect(zipPreviewCap({ show: "document", kind: "text" })).toBe(TEXT_MAX);
  });

  it("asks the sidecar for the same cap", () => {
    expect(zipReadKindOf("markdown")).toBe("text");
    expect(zipReadKindOf("text")).toBe("text");
    expect(zipReadKindOf("pdf")).toBe("document");
  });
});

describe("a read of a zip that failed", () => {
  it("asks for the password when none was given, again when it was wrong", () => {
    expect(zipLockOf(new Error("ZIP_PASSWORD_NEEDED"))).toBe("needed");
    expect(zipLockOf("Error: ZIP_PASSWORD_WRONG")).toBe("wrong");
    expect(zipLockOf(new Error("NOT_FOUND"))).toBeNull();
  });

  it("names why a file could not be opened", () => {
    expect(zipErrorKey(new Error("ZIP_ENTRY_UNSUPPORTED"))).toBe("zipView.unsupported");
    expect(zipErrorKey(new Error("ZIP_ENTRY_BROKEN"))).toBe("zipView.broken");
    expect(zipErrorKey(new Error("ZIP_ENTRY_TOO_LARGE"))).toBe("zipView.tooLarge");
    expect(zipErrorKey(new Error("NOT_FOUND"))).toBe("myFilesView.errorNotFound");
  });
});

describe("a save out of a zip", () => {
  const file = { encrypted: false, readable: true, folder: false };

  it("asks for the password only when a file it saves is locked and can be unpacked", () => {
    expect(zipSaveNeedsPassword([file, { ...file, encrypted: true }])).toBe(true);
    expect(zipSaveNeedsPassword([file])).toBe(false);
    expect(zipSaveNeedsPassword([{ ...file, encrypted: true, readable: false }])).toBe(false);
    expect(zipSaveNeedsPassword([])).toBe(false);
  });
});
