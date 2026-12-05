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
  chosenFiles,
  currentEntry,
  showsLocalMark,
  downloadSource,
  crumbsOf,
  errorCode,
  errorKey,
  holdsMedia,
  inOffline,
  initialChoice,
  isOfflineView,
  OFFLINE_FOLDER,
  intoOneAlbum,
  matchesFilter,
  nameEnds,
  photoEditable,
  playableBlobType,
  pathFromSearch,
  pathTo,
  myFilesOffered,
  nextSelection,
  searchGoesOn,
  selectByClick,
  shownEntries,
  stripUploadTarget,
  thumbBatches,
  typeOf,
  viewerIndex,
  viewingOf,
  isTheirs,
  itemRights,
  placeOf,
  placeRights,
  selectionRights,
  sharedPlace,
  sharedUid,
  type MyFilesEntry,
  type MyFilesPlan,
} from "./myFiles";

const folder = (uid: string, name: string): MyFilesEntry => ({ uid, name, kind: "folder", isMedia: false });
const file = (uid: string, name: string, extra: Partial<MyFilesEntry> = {}): MyFilesEntry => ({
  uid,
  name,
  kind: "file",
  isMedia: false,
  ...extra,
});
const photo = (uid: string, name: string, extra: Partial<MyFilesEntry> = {}) =>
  file(uid, name, { isMedia: true, mediaType: "image/jpeg", ...extra });
const video = (uid: string, name: string, extra: Partial<MyFilesEntry> = {}) =>
  file(uid, name, { isMedia: true, mediaType: "video/mp4", ...extra });

const items = [
  photo("p2", "img 10.jpg", { size: 300, modifiedMs: 3 }),
  folder("f2", "Work"),
  file("d1", "notes.pdf", { size: 50, modifiedMs: 9 }),
  video("v1", "clip.mp4", { size: 900, modifiedMs: 1 }),
  folder("f1", "albums"),
  photo("p1", "img 2.jpg", { size: 100, modifiedMs: 5 }),
];
const uids = (list: { uid: string }[]) => list.map((x) => x.uid);

describe("the filter chips", () => {
  it("show everything under All, folders included", () => {
    expect(items.every((e) => matchesFilter(e, "all"))).toBe(true);
  });

  it("show only photos under Photos, no folders and no videos", () => {
    expect(uids(items.filter((e) => matchesFilter(e, "photos")))).toEqual(["p2", "p1"]);
  });

  it("show only videos under Videos", () => {
    expect(uids(items.filter((e) => matchesFilter(e, "videos")))).toEqual(["v1"]);
  });

  it("show only the files that are neither under Other files", () => {
    expect(uids(items.filter((e) => matchesFilter(e, "other")))).toEqual(["d1"]);
  });
});

describe("the order of a folder", () => {
  it("puts folders first, then files, each by name with numbers in order", () => {
    expect(uids(shownEntries(items, "all", { by: "name", asc: true }))).toEqual(["f1", "f2", "v1", "p1", "p2", "d1"]);
  });

  it("turns both groups round, folders still first", () => {
    expect(uids(shownEntries(items, "all", { by: "name", asc: false }))).toEqual(["f2", "f1", "d1", "p2", "p1", "v1"]);
  });

  it("orders the files by size, the folders by name", () => {
    expect(uids(shownEntries(items, "all", { by: "size", asc: true }))).toEqual(["f1", "f2", "d1", "p1", "p2", "v1"]);
  });

  it("orders the files by when they changed, newest first when turned round", () => {
    expect(uids(shownEntries(items, "all", { by: "modified", asc: false }))).toEqual(["f2", "f1", "d1", "p1", "p2", "v1"]);
  });

  it("orders the files by type, the name settling a tie", () => {
    expect(uids(shownEntries(items, "all", { by: "type", asc: true }))).toEqual(["f1", "f2", "p1", "p2", "v1", "d1"]);
  });

  it("shows nothing for an empty folder", () => {
    expect(shownEntries([], "all", { by: "name", asc: true })).toEqual([]);
  });
});

describe("the type column", () => {
  it("names the extension in capitals", () => {
    expect(typeOf("Velence szállás.pdf")).toBe("PDF");
  });

  it("is empty for a name with no extension or only a leading dot", () => {
    expect(typeOf("README")).toBe("");
    expect(typeOf(".hidden")).toBe("");
  });
});

describe("Copy and Move to Photos in the menu", () => {
  it("are offered for a photo", () => {
    expect(holdsMedia([file("d1", "a.pdf"), photo("p1", "a.jpg")], {})).toBe(true);
  });

  it("are not offered for files that are no photo or video", () => {
    expect(holdsMedia([file("d1", "a.pdf"), file("d2", "b.txt")], {})).toBe(false);
  });

  it("wait while a folder has not been looked into", () => {
    expect(holdsMedia([folder("f1", "Trip")], {})).toBeUndefined();
  });

  it("are offered for a folder that holds a photo", () => {
    expect(holdsMedia([folder("f1", "Trip")], { f1: true })).toBe(true);
  });

  it("are not offered for a folder known to hold none", () => {
    expect(holdsMedia([folder("f1", "Tickets"), file("d1", "a.pdf")], { f1: false })).toBe(false);
  });

  it("are not offered for nothing selected", () => {
    expect(holdsMedia([], {})).toBe(false);
  });
});

describe("the selection", () => {
  const order = ["a", "b", "c", "d"];

  it("takes the clicked one alone on a plain click", () => {
    expect([...nextSelection(new Set(["a", "b"]), order, "a", "c", {})]).toEqual(["c"]);
  });

  it("adds and takes away with Ctrl", () => {
    expect([...nextSelection(new Set(["a"]), order, "a", "c", { ctrl: true })]).toEqual(["a", "c"]);
    expect([...nextSelection(new Set(["a", "c"]), order, "a", "c", { ctrl: true })]).toEqual(["a"]);
  });

  it("takes the run from the anchor with Shift, either way", () => {
    expect([...nextSelection(new Set(["b"]), order, "b", "d", { shift: true })]).toEqual(["b", "c", "d"]);
    expect([...nextSelection(new Set(["d"]), order, "d", "b", { shift: true })]).toEqual(["b", "c", "d"]);
  });

  it("keeps what was there for Ctrl with Shift", () => {
    expect([...nextSelection(new Set(["a"]), order, "c", "d", { ctrl: true, shift: true })]).toEqual(["a", "c", "d"]);
  });

  it("takes the clicked one alone for Shift with no anchor", () => {
    expect([...nextSelection(new Set(["a"]), order, null, "c", { shift: true })]).toEqual(["c"]);
  });
});

describe("a click on an item", () => {
  it("takes the item in or out of the selection, keeping the rest", () => {
    const order = ["a", "b", "c", "d"];
    expect([...selectByClick(new Set(["a"]), order, "a", "c", false)]).toEqual(["a", "c"]);
    expect([...selectByClick(new Set(["a", "c"]), order, "a", "c", false)]).toEqual(["a"]);
  });

  it("adds the run up to the item with Shift", () => {
    const order = ["a", "b", "c", "d"];
    expect([...selectByClick(new Set(["a"]), order, "b", "d", true)]).toEqual(["a", "b", "c", "d"]);
  });
});

describe("the file the viewer stays on", () => {
  const media = [photo("a", "a.jpg"), photo("b", "b.jpg"), photo("c", "c.jpg")];

  it("follows its file when the list is sorted again", () => {
    expect(viewerIndex(media, { uid: "c", at: 0 })).toBe(2);
  });

  it("keeps its place when its file has gone to the trash", () => {
    expect(viewerIndex(media, { uid: "gone", at: 1 })).toBe(1);
  });

  it("takes the last file when the one at the end has gone", () => {
    expect(viewerIndex(media, { uid: "gone", at: 3 })).toBe(2);
  });
});

describe("the viewer on an item of My files", () => {
  it("opens a photo full size through the My files call", () => {
    expect(viewingOf(photo("p", "a.jpg"))).toEqual({
      kind: "image",
      letIn: "myFilesOriginal",
      actions: ["toPhotos", "moveToPhotos", "download", "rename", "trash"],
    });
  });

  it("plays a video once the My files call has let it in", () => {
    expect(viewingOf(video("v", "a.mp4"))).toMatchObject({ kind: "video", letIn: "myFilesVideo" });
  });

  it("offers none of the Photos library's actions", () => {
    const offered: readonly string[] = viewingOf(video("v", "a.mp4"))!.actions;
    expect(offered).toEqual(expect.not.arrayContaining(["favorite"]));
    expect(offered).toEqual(expect.not.arrayContaining(["hide"]));
    expect(offered).toEqual(expect.not.arrayContaining(["addToAlbum"]));
    expect(offered).toEqual(expect.not.arrayContaining(["edit"]));
    expect(offered).toEqual(expect.not.arrayContaining(["share"]));
  });

  it("does not open a folder or a file it cannot show", () => {
    expect(viewingOf(folder("f", "Trip"))).toBeNull();
    expect(viewingOf(file("d", "notes.pdf"))).toBeNull();
  });
});

describe("the pictures asked for", () => {
  it("leave out what was asked already and ask each once", () => {
    expect(thumbBatches(["a", "b", "a", "c"], new Set(["b"]))).toEqual([["a", "c"]]);
  });

  it("go in calls of at most 48", () => {
    const wanted = Array.from({ length: 49 }, (_, i) => `u${i}`);
    const batches = thumbBatches(wanted, new Set());
    expect(batches.map((b) => b.length)).toEqual([48, 1]);
  });

  it("ask nothing when everything was asked", () => {
    expect(thumbBatches(["a"], new Set(["a"]))).toEqual([]);
  });
});

describe("a search over My files", () => {
  it("goes on while the walk is unfinished and the query is the same", () => {
    expect(searchGoesOn({ query: "velence", hits: [], complete: false }, "velence")).toBe(true);
  });

  it("stops once complete", () => {
    expect(searchGoesOn({ query: "velence", hits: [], complete: true }, "velence")).toBe(false);
  });

  it("stops when the walk was cancelled", () => {
    expect(searchGoesOn({ query: "velence", hits: [], complete: false, cancelled: true }, "velence")).toBe(false);
  });

  it("stops when the query changed", () => {
    expect(searchGoesOn({ query: "vel", hits: [], complete: false }, "velence")).toBe(false);
  });
});

describe("the refusals", () => {
  it("are read out of the error's message", () => {
    expect(errorCode(new Error("Error: NAME_TAKEN"))).toBe("NAME_TAKEN");
    expect(errorCode("PROTECTED")).toBe("PROTECTED");
  });

  it("have their own text, and anything else the general one", () => {
    expect(errorKey(new Error("BAD_NAME"))).toBe("myFilesView.errorBadName");
    expect(errorKey(new Error("BUSY"))).toBe("myFilesView.errorBusy");
    expect(errorKey(new Error("NOT_FOUND"))).toBe("myFilesView.errorNotFound");
    expect(errorKey(new Error("INTO_ITSELF"))).toBe("myFilesView.errorIntoItself");
    expect(errorKey(new Error("CANCELLED"))).toBe("myFilesView.errorCancelled");
    expect(errorKey(new Error("socket hang up"))).toBe("myFilesView.errorFailed");
  });

  it("say a computer was kept when not all of it could be copied", () => {
    expect(errorKey(new Error("Error: NOT_COPIED"))).toBe("computers.errNotCopied");
  });
});

const plan: MyFilesPlan = {
  media: [
    { uid: "v1", name: "clip.mp4", mediaType: "video/mp4", size: 9, folderUid: "trip", folderName: "Trip 2024" },
    { uid: "i1", name: "a.jpg", mediaType: "image/jpeg", size: 1, folderUid: "italy", folderName: "Italy" },
    { uid: "i2", name: "b.jpg", mediaType: "image/jpeg", size: 1, folderUid: "italy", folderName: "Italy" },
    { uid: "r1", name: "c.jpg", mediaType: "image/jpeg", size: 1, folderUid: "root", folderName: "My files" },
  ],
  albums: [
    { folderUid: "italy", name: "Italy", photos: 2, videos: 0 },
    { folderUid: "trip", name: "Trip 2024", photos: 0, videos: 1 },
  ],
  skipped: [{ name: "tickets.pdf" }],
};

describe("the Copy or Move to Photos dialog", () => {
  it("opens with every album on under its folder's name and every file ticked", () => {
    const choice = initialChoice(plan);
    expect(choice.albums.map((a) => [a.folderUid, a.on, a.name])).toEqual([
      ["italy", true, "Italy"],
      ["trip", true, "Trip 2024"],
    ]);
    expect(choice.off.size).toBe(0);
  });

  it("hands each file its folder's album", () => {
    expect(chosenFiles(plan, initialChoice(plan))).toEqual([
      { uid: "v1", folder: "Trip 2024", album: "Trip 2024" },
      { uid: "i1", folder: "Italy", album: "Italy" },
      { uid: "i2", folder: "Italy", album: "Italy" },
      { uid: "r1", folder: "My files", album: null },
    ]);
  });

  it("hands null for an album turned off", () => {
    const choice = initialChoice(plan);
    const off = { ...choice, albums: choice.albums.map((a) => (a.folderUid === "italy" ? { ...a, on: false } : a)) };
    expect(chosenFiles(plan, off).filter((f) => f.folder === "Italy").map((f) => f.album)).toEqual([null, null]);
  });

  it("hands the new name of a renamed album, trimmed", () => {
    const choice = initialChoice(plan);
    const renamed = { ...choice, albums: choice.albums.map((a) => (a.folderUid === "trip" ? { ...a, name: " Summer " } : a)) };
    expect(chosenFiles(plan, renamed).find((f) => f.uid === "v1")?.album).toBe("Summer");
  });

  it("hands null for an album name left blank", () => {
    const choice = initialChoice(plan);
    const blank = { ...choice, albums: choice.albums.map((a) => (a.folderUid === "trip" ? { ...a, name: "  " } : a)) };
    expect(chosenFiles(plan, blank).find((f) => f.uid === "v1")?.album).toBeNull();
  });

  it("leaves out a file unticked", () => {
    const choice = { ...initialChoice(plan), off: new Set(["i2"]) };
    expect(chosenFiles(plan, choice).map((f) => f.uid)).toEqual(["v1", "i1", "r1"]);
  });

  it("hands nothing when every file is unticked", () => {
    const choice = { ...initialChoice(plan), off: new Set(["v1", "i1", "i2", "r1"]) };
    expect(chosenFiles(plan, choice)).toEqual([]);
  });
});

describe("Copy to album", () => {
  it("puts every file into the album chosen", () => {
    expect(intoOneAlbum(plan, "Holiday").map((f) => f.album)).toEqual(["Holiday", "Holiday", "Holiday", "Holiday"]);
  });

  it("keeps each file's folder for the staging", () => {
    expect(intoOneAlbum(plan, "Holiday").map((f) => f.folder)).toEqual(["Trip 2024", "Italy", "Italy", "My files"]);
  });

  it("carries the picked album's uid on every file, so a same-named album is not taken instead", () => {
    expect(intoOneAlbum(plan, "Holiday", "album-2").map((f) => f.albumUid)).toEqual(["album-2", "album-2", "album-2", "album-2"]);
  });

  it("carries no uid for a blank name", () => {
    expect(intoOneAlbum(plan, " ", "album-2")[0]).toEqual({ uid: plan.media[0].uid, folder: "Trip 2024", album: null });
  });
});

describe("the My files entry in the sidebar", () => {
  it("is shown with the switch on in the sidebar layout", () => {
    expect(myFilesOffered({ myFilesAccess: true, sidebarLayout: true })).toBe(true);
  });

  it("is not shown with the switch off", () => {
    expect(myFilesOffered({ myFilesAccess: false, sidebarLayout: true })).toBe(false);
  });

  it("is not shown in the dock layout, which has no sidebar", () => {
    expect(myFilesOffered({ myFilesAccess: true, sidebarLayout: false })).toBe(false);
  });
});

describe("what the Upload page the top strip opens uploads into", () => {
  it("the open My files folder while that page is up", () => {
    expect(stripUploadTarget("myfiles", true)).toBe("myFiles");
  });

  it("Photos on every other page", () => {
    expect(stripUploadTarget("photos", true)).toBe("photos");
    expect(stripUploadTarget("albums", false)).toBe("photos");
  });

  it("Photos while the My files page has not offered a folder", () => {
    expect(stripUploadTarget("myfiles", false)).toBe("photos");
  });
});

describe("a photo of My files edited in place", () => {
  it("is offered for the formats the edit is written back in", () => {
    expect(photoEditable("beach.JPG")).toBe(true);
    expect(photoEditable("scan.tiff")).toBe(true);
    expect(photoEditable("logo.webp")).toBe(true);
  });

  it("is not offered for formats it cannot be written back in, or a name without an extension", () => {
    expect(photoEditable("IMG_0001.HEIC")).toBe(false);
    expect(photoEditable("DSC_0001.NEF")).toBe(false);
    expect(photoEditable("jpg")).toBe(false);
  });
});

describe("a long name on a card", () => {
  it("keeps the extension and the letters before it as the end", () => {
    expect(nameEnds("PFPTEST_253_library_stats.xlsx")).toEqual({ start: "PFPTEST_253_library_", end: "stats.xlsx" });
  });

  it("keeps a few letters as the end when there is no extension", () => {
    expect(nameEnds("README_for_the_whole_project")).toEqual({ start: "README_for_the_whole_pr", end: "oject" });
  });

  it("does not take an over-long tail after a dot as an extension", () => {
    expect(nameEnds("v1.0-release-candidate")).toEqual({ start: "v1.0-release-cand", end: "idate" });
  });

  it("stays in one part when it is short", () => {
    expect(nameEnds("a.jpg")).toEqual({ start: "a.jpg", end: "" });
  });
});

/** One rule's declarations from a stylesheet, as property to value. */
function ruleOf(css: string, selector: string): Record<string, string> {
  const block = css.split("}").find((b) => b.slice(0, b.indexOf("{")).trim().split("\n").pop()?.trim() === selector) ?? "";
  const body = block.slice(block.indexOf("{") + 1);
  return Object.fromEntries(
    body
      .split(";")
      .map((d) => d.split(":").map((p) => p.trim()))
      .filter((d) => d.length === 2 && d[0]),
  );
}

/** A stylesheet's own text, read from the disk: the test runner does not load CSS. */
function stylesheet(name: string): string {
  const fs = (globalThis as unknown as { process: { getBuiltinModule: (m: string) => { readFileSync: (p: URL, e: string) => string } } }).process.getBuiltinModule("node:fs");
  return fs.readFileSync(new URL(`../styles/${name}`, import.meta.url), "utf8");
}

describe("the My files head", () => {
  const photos = stylesheet("Photos.css");
  const myFiles = stylesheet("MyFiles.css");
  it("sets the folders above the open one in the page title's own type, so the head does not move", () => {
    const title = ruleOf(photos, ".g-pagetitle");
    const crumb = ruleOf(myFiles, ".mfv-crumb");
    expect(title["font-size"]).toBe("26px");
    for (const prop of ["font-size", "font-weight", "letter-spacing", "line-height"]) expect(crumb[prop]).toBe(title[prop]);
  });

  it("gives a folder above the open one no padding or margin to shift the title or the count under it", () => {
    const crumb = ruleOf(myFiles, ".mfv-crumb");
    expect(crumb.padding).toBe("0");
    expect(crumb.margin).toBe("0");
  });
});

describe("the path shown the moment a folder opens", () => {
  const here = [
    { uid: "root", name: "" },
    { uid: "trip", name: "Trip" },
  ];

  it("is the whole path down to a folder opened from the one shown", () => {
    expect(pathTo(here, "italy", "Italy")).toEqual([...here, { uid: "italy", name: "Italy" }]);
  });

  it("is cut back to a folder clicked on the path", () => {
    expect(pathTo([...here, { uid: "italy", name: "Italy" }], "trip")).toEqual(here);
  });

  it("is the top alone when the top is opened", () => {
    expect(pathTo(here, undefined)).toEqual([{ uid: "root", name: "" }]);
  });

  it("names every folder above one a search found, the found one by its uid", () => {
    expect(pathFromSearch(here, "italy", "Trip/Italy")).toEqual([
      { uid: "root", name: "" },
      { uid: "", name: "Trip" },
      { uid: "italy", name: "Italy" },
    ]);
  });
});

describe("the Offline folder", () => {
  it("is told apart from the folders of Drive, with the folders shown inside it", () => {
    expect(isOfflineView(OFFLINE_FOLDER)).toBe(true);
    expect(isOfflineView(inOffline("abc~1"))).toBe(true);
    expect(isOfflineView("abc~1")).toBe(false);
    expect(isOfflineView(undefined)).toBe(false);
  });
});

describe("the type a photo or video is handed to the page as", () => {
  it("keeps Drive's own picture or video type", () => {
    expect(playableBlobType({ name: "a.jpg", mediaType: "image/jpeg" })).toBe("image/jpeg");
    expect(playableBlobType({ name: "clip", mediaType: "video/mp4" })).toBe("video/mp4");
  });

  it("takes the name's type over one that could make the page run or show something else", () => {
    expect(playableBlobType({ name: "a.jpg", mediaType: "text/html" })).toBe("image/jpeg");
    expect(playableBlobType({ name: "a.png", mediaType: "image/svg+xml" })).toBe("image/png");
    expect(playableBlobType({ name: "a.mp4", mediaType: "application/octet-stream" })).toBe("video/mp4");
    expect(playableBlobType({ name: "a.jpg", mediaType: "image/jpeg; x=<script>" })).toBe("image/jpeg");
  });

  it("refuses a file that is neither by type nor by name", () => {
    expect(playableBlobType({ name: "page.html", mediaType: "text/html" })).toBeNull();
    expect(playableBlobType({ name: "logo.svg", mediaType: "image/svg+xml" })).toBeNull();
    expect(playableBlobType({ name: "README" })).toBeNull();
  });
});

describe("the breadcrumb", () => {
  it("starts at My files for a folder of it", () => {
    expect(crumbsOf([{ uid: "", name: "" }, { uid: "trip", name: "Trip" }], false).map((p) => p.uid)).toEqual(["", "trip"]);
    expect(crumbsOf([], false)).toEqual([{ uid: "", name: "" }]);
  });

  it("starts at Offline files for one opened there", () => {
    const path = [{ uid: "", name: "" }, { uid: OFFLINE_FOLDER, name: "" }, { uid: "offline:trip", name: "Trip" }];
    expect(crumbsOf(path, true).map((p) => p.uid)).toEqual([OFFLINE_FOLDER, "offline:trip"]);
  });
});

describe("where a download is read from", () => {
  const kept: MyFilesEntry = { uid: "k", name: "kept.txt", kind: "file", isMedia: false, offline: true };
  const cloud: MyFilesEntry = { uid: "c", name: "cloud.txt", kind: "file", isMedia: false };
  const keptFolder: MyFilesEntry = { uid: "f", name: "Kept", kind: "folder", isMedia: false, offline: true };
  const none = new Set<string>();

  it("reads files kept offline from this computer with no network", () => {
    expect(downloadSource([kept], true, none)).toBe("local");
  });

  it("offers nothing with no network when a file is not kept offline", () => {
    expect(downloadSource([kept, cloud], true, none)).toBeNull();
  });

  it("writes a folder kept offline from this computer with no network", () => {
    expect(downloadSource([keptFolder], true, none)).toBe("local");
  });

  it("offers nothing with no network for a folder not kept offline", () => {
    expect(downloadSource([{ ...keptFolder, offline: undefined }], true, none)).toBeNull();
  });

  it("reads a folder kept offline from Drive with the network up", () => {
    expect(downloadSource([keptFolder], false, none)).toBe("drive");
  });

  it("reads from Drive with the network up", () => {
    expect(downloadSource([kept, cloud], false, none)).toBe("drive");
  });

  it("writes a file's waiting edit from this computer with the network up", () => {
    expect(downloadSource([kept], false, new Set(["k"]))).toBe("local");
  });

  it("reads from Drive when only some of the files have an edit waiting", () => {
    expect(downloadSource([kept, cloud], false, new Set(["k"]))).toBe("drive");
  });

  it("offers nothing for an empty choice", () => {
    expect(downloadSource([], false, none)).toBeNull();
  });
});

describe("a file saved while offline", () => {
  it("shows the waiting-to-upload mark though it is not kept offline", () => {
    expect(showsLocalMark(file("a", "a.txt"), new Set(["a"]))).toBe(true);
  });

  it("shows no mark when neither kept nor waiting", () => {
    expect(showsLocalMark(file("a", "a.txt"), new Set())).toBe(false);
  });

  it("gives the version history the revision the queued edit became, so its list reloads", () => {
    const opened = file("a", "a.txt", { revisionUid: "r1" });

    expect(currentEntry(opened, [file("a", "a.txt", { revisionUid: "r2" })]).revisionUid).toBe("r2");
  });

  it("keeps the item the history opened on when it left the list", () => {
    const opened = file("a", "a.txt", { revisionUid: "r1" });

    expect(currentEntry(opened, [])).toBe(opened);
  });
});

describe("the Shared place of My files", () => {
  it("reads which list a folder uid belongs to and the Drive folder it opens", () => {
    expect(sharedPlace("shared-by-me")).toEqual({ side: "by" });
    expect(sharedPlace("shared-with-me:v~f")).toEqual({ side: "with", uid: "v~f" });
    expect(sharedPlace("shared-with-me:")).toBeNull();
    expect(sharedPlace(OFFLINE_FOLDER)).toBeNull();
    expect(sharedPlace(undefined)).toBeNull();
  });

  it("opens a folder of a list under that list", () => {
    expect(sharedUid("with", "v~f")).toBe("shared-with-me:v~f");
    expect(sharedUid("by")).toBe("shared-by-me");
  });

  it("names where the page stands for the sidebar", () => {
    expect(placeOf(undefined)).toBe("files");
    expect(placeOf("v~folder")).toBe("files");
    expect(placeOf(OFFLINE_FOLDER)).toBe("offline");
    expect(placeOf("shared-by-me:v~f")).toBe("shared");
  });

  it("adds nothing to the list of what others share, whatever the role", () => {
    expect(placeRights("shared-with-me")).toEqual({ readOnly: true, addHere: false, manage: false });
    expect(placeRights("shared-with-me", "editor")).toEqual({ readOnly: true, addHere: false, manage: false });
  });

  it("only reads a folder someone else shares with a viewer or with no role known", () => {
    expect(placeRights("shared-with-me:v~f", "viewer")).toEqual({ readOnly: true, addHere: false, manage: false });
    expect(placeRights("shared-with-me:v~f")).toEqual({ readOnly: true, addHere: false, manage: false });
  });

  it("adds into a folder someone else shares with an editor or admin", () => {
    expect(placeRights("shared-with-me:v~f", "editor")).toEqual({ readOnly: false, addHere: true, manage: false });
    expect(placeRights("shared-with-me:v~f", "admin")).toEqual({ readOnly: false, addHere: true, manage: false });
  });

  it("names a computer's synced folders as the Computers place", () => {
    expect(placeOf("v~pcroot", true)).toBe("computers");
  });

  it("only reads a computer's synced folders", () => {
    expect(placeRights("v~pcroot", undefined, true)).toEqual({ readOnly: true, addHere: false, manage: false });
  });

  it("lets a file on a computer be read, copied into My files and trashed, never changed or kept offline", () => {
    expect(itemRights({ onDevice: true })).toEqual({ content: false, place: false, copy: true, manage: false, trash: true });
  });

  it("counts a file on a computer as not the account's own in My files", () => {
    expect(isTheirs({ onDevice: true })).toBe(true);
    expect(isTheirs({})).toBe(false);
  });

  it("manages what the account shares but adds nothing to a list", () => {
    expect(placeRights("shared-by-me")).toEqual({ readOnly: false, addHere: false, manage: true });
  });

  it("adds into a folder of My files", () => {
    expect(placeRights("v~folder")).toEqual({ readOnly: false, addHere: true, manage: true });
    expect(placeRights(undefined)).toEqual({ readOnly: false, addHere: true, manage: true });
  });

  it("takes an item with a role for someone else's", () => {
    expect(isTheirs(file("a", "a.txt", { role: "editor" }))).toBe(true);
    expect(isTheirs(file("a", "a.txt"))).toBe(false);
  });

  it("offers only the download in the viewer on someone else's photo", () => {
    expect(viewingOf(photo("p", "a.jpg", { role: "viewer", sharedBy: "a@example.com" }))!.actions).toEqual(["download"]);
  });

  it("offers rename and trash in the viewer on a photo inside a share the account edits", () => {
    expect(viewingOf(photo("p", "a.jpg", { role: "editor" }))!.actions).toEqual(["download", "rename", "trash"]);
  });

  it("offers only the download in the viewer on a photo shared with an editor itself", () => {
    expect(viewingOf(photo("p", "a.jpg", { role: "editor", shareTop: true }))!.actions).toEqual(["download"]);
  });

  it("allows everything on the account's own item", () => {
    expect(itemRights(file("a", "a.txt"))).toEqual({ content: true, place: true, copy: true, manage: true, trash: true });
  });

  it("lets a viewer only copy someone else's item out", () => {
    expect(itemRights(file("a", "a.txt", { role: "viewer" }))).toEqual({ content: false, place: false, copy: true, manage: false, trash: false });
  });

  it("lets an editor or admin change an item inside the share but never share it on or keep it offline", () => {
    expect(itemRights(file("a", "a.txt", { role: "editor" }))).toEqual({ content: true, place: true, copy: true, manage: false, trash: true });
    expect(itemRights(file("a", "a.txt", { role: "admin" }))).toEqual({ content: true, place: true, copy: true, manage: false, trash: true });
  });

  it("lets an editor change the content of the item shared with it but not its place", () => {
    expect(itemRights(file("a", "a.txt", { role: "editor", shareTop: true }))).toEqual({ content: true, place: false, copy: true, manage: false, trash: false });
  });

  it("allows on a selection only what every item allows", () => {
    expect(selectionRights([file("a", "a.txt", { role: "editor" }), file("b", "b.txt", { role: "editor", shareTop: true })])).toEqual({
      content: true,
      place: false,
      copy: true,
      manage: false,
      trash: false,
    });
  });

  it("says a change to someone else's item is not allowed", () => {
    expect(errorKey(new Error("READ_ONLY"))).toBe("myFilesView.errorReadOnly");
  });
});
