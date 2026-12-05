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
  namePlaceholderKey,
  renameTargets,
  newDocumentUrl,
  refreshOnFocus,
  DEFAULT_PANE_PREFS,
  paneAfterClick,
  clickAction,
  opensBeside,
  paneWithSplit,
  parsePanePrefs,
  ancestorsOf,
  canLandIn,
  clampPaneWidth,
  isBlocked,
  opensInPane,
  paneKindOf,
  PICKER_ROOT,
  resizeByKey,
  stepItem,
  type PaneKinds,
} from "./myFilesPanes";
import type { MyFilesEntry } from "./myFiles";

const file = (name: string, extra: Partial<MyFilesEntry> = {}): MyFilesEntry => ({ uid: name, name, kind: "file", isMedia: false, ...extra });
const photo = file("beach.jpg", { isMedia: true, mediaType: "image/jpeg" });
const video = file("clip.mp4", { isMedia: true, mediaType: "video/mp4" });
const pdf = file("notes.pdf", { mediaType: "application/pdf" });
const protonDoc = file("Plan", { mediaType: "application/vnd.proton.doc" });
const folder: MyFilesEntry = { uid: "f", name: "Trips", kind: "folder", isMedia: false };
const all: PaneKinds = { documents: true, photos: true, videos: true };

describe("clampPaneWidth", () => {
  it("keeps a width inside the bounds as it is", () => {
    expect(clampPaneWidth(500)).toBe(500);
  });

  it("raises a width under the narrowest to it", () => {
    expect(clampPaneWidth(100)).toBe(280);
  });

  it("lowers a width over the widest to it", () => {
    expect(clampPaneWidth(2000)).toBe(900);
  });

  it("leaves the list its room in the space there is", () => {
    expect(clampPaneWidth(800, 1000)).toBe(680);
  });

  it("never goes under the narrowest in a small space", () => {
    expect(clampPaneWidth(500, 400)).toBe(280);
  });

  it("takes the default for a width that is no number", () => {
    expect(clampPaneWidth(Number.NaN)).toBe(420);
  });

  it("rounds a dragged width to whole pixels", () => {
    expect(clampPaneWidth(333.6)).toBe(334);
  });
});

describe("resizeByKey", () => {
  it("widens the pane on Left", () => {
    expect(resizeByKey(400, "ArrowLeft", false)).toBe(416);
  });

  it("narrows the pane on Right", () => {
    expect(resizeByKey(400, "ArrowRight", false)).toBe(384);
  });

  it("moves four steps with Shift", () => {
    expect(resizeByKey(400, "ArrowLeft", true)).toBe(464);
  });

  it("goes to the narrowest on Home", () => {
    expect(resizeByKey(400, "Home", false)).toBe(280);
  });

  it("goes to the widest the space allows on End", () => {
    expect(resizeByKey(400, "End", false, 1100)).toBe(780);
  });

  it("stops at the narrowest", () => {
    expect(resizeByKey(285, "ArrowRight", false)).toBe(280);
  });

  it("ignores a key that does not resize", () => {
    expect(resizeByKey(400, "Enter", false)).toBeNull();
  });
});

describe("paneKindOf", () => {
  it("names a photo", () => {
    expect(paneKindOf(photo)).toBe("photos");
  });

  it("names a video", () => {
    expect(paneKindOf(video)).toBe("videos");
  });

  it("names a document the viewer can draw", () => {
    expect(paneKindOf(pdf)).toBe("documents");
  });

  it("names a text file", () => {
    expect(paneKindOf(file("readme.txt"))).toBe("documents");
  });

  it("leaves out a Proton Docs file, which opens in the browser", () => {
    expect(paneKindOf(protonDoc)).toBeNull();
  });

  it("leaves out a file nothing here can show", () => {
    expect(paneKindOf(file("setup.exe"))).toBeNull();
  });

  it("leaves out a folder", () => {
    expect(paneKindOf(folder)).toBeNull();
  });
});

describe("opensBeside", () => {
  it("opens a photo beside the list while split view is on", () => {
    expect(opensBeside(photo, { split: true, kinds: all })).toBe(true);
  });

  it("opens nothing beside the list with split view off, whatever kinds are chosen", () => {
    expect(opensBeside(photo, { split: false, kinds: all })).toBe(false);
  });

  it("never opens a folder beside the list", () => {
    expect(opensBeside(folder, { split: true, kinds: all })).toBe(false);
  });
});

describe("paneWithSplit", () => {
  it("turns a file shown beside the list back into its details when split view goes off", () => {
    expect(paneWithSplit({ uid: "a", mode: "preview" }, false)).toEqual({ uid: "a", mode: "details" });
  });

  it("keeps the details shown when split view goes off", () => {
    expect(paneWithSplit({ uid: "a", mode: "details" }, false)).toEqual({ uid: "a", mode: "details" });
  });

  it("keeps a file shown beside the list while split view stays on", () => {
    expect(paneWithSplit({ uid: "a", mode: "preview" }, true)).toEqual({ uid: "a", mode: "preview" });
  });

  it("keeps a closed pane closed", () => {
    expect(paneWithSplit(null, false)).toBeNull();
  });
});

describe("opensInPane", () => {
  it("opens a photo when photos are chosen", () => {
    expect(opensInPane(photo, all)).toBe(true);
  });

  it("keeps a video out when only photos are chosen", () => {
    expect(opensInPane(video, { documents: false, photos: true, videos: false })).toBe(false);
  });

  it("opens a document when documents are chosen", () => {
    expect(opensInPane(pdf, { documents: true, photos: false, videos: false })).toBe(true);
  });

  it("keeps everything out when nothing is chosen", () => {
    expect(opensInPane(pdf, { documents: false, photos: false, videos: false })).toBe(false);
  });

  it("never opens a folder", () => {
    expect(opensInPane(folder, all)).toBe(false);
  });
});

describe("stepItem", () => {
  const order = ["a", "b", "c"];

  it("goes to the next item on Down", () => {
    expect(stepItem(order, "a", 1)).toBe("b");
  });

  it("goes to the previous item on Up", () => {
    expect(stepItem(order, "c", -1)).toBe("b");
  });

  it("stays on the last item at the end", () => {
    expect(stepItem(order, "c", 1)).toBe("c");
  });

  it("stays on the first item at the start", () => {
    expect(stepItem(order, "a", -1)).toBe("a");
  });

  it("takes the first item on Down with nothing current", () => {
    expect(stepItem(order, null, 1)).toBe("a");
  });

  it("takes the last item on Up with nothing current", () => {
    expect(stepItem(order, null, -1)).toBe("c");
  });

  it("starts over from the first when the current item is gone", () => {
    expect(stepItem(order, "x", 1)).toBe("a");
  });

  it("has nothing to go to in an empty list", () => {
    expect(stepItem([], "a", 1)).toBeNull();
  });
});

describe("the move and copy picker's limits", () => {
  // Top > Photos > 2024 > Summer, and Top > Work.
  const parentOf = new Map([
    ["photos", PICKER_ROOT],
    ["2024", "photos"],
    ["summer", "2024"],
    ["work", PICKER_ROOT],
  ]);

  it("lists the folders above one from the top down", () => {
    expect(ancestorsOf("summer", parentOf)).toEqual(["photos", "2024"]);
  });

  it("has no folders above one at the top", () => {
    expect(ancestorsOf("work", parentOf)).toEqual([]);
  });

  it("blocks a folder being moved", () => {
    expect(isBlocked("2024", parentOf, { blocked: new Set(["2024"]) })).toBe(true);
  });

  it("blocks what is under a folder being moved", () => {
    expect(isBlocked("summer", parentOf, { blocked: new Set(["2024"]) })).toBe(true);
  });

  it("leaves a folder beside the one being moved open", () => {
    expect(canLandIn("work", parentOf, { blocked: new Set(["2024"]) })).toBe(true);
  });

  it("refuses the folder a move starts from", () => {
    expect(canLandIn("photos", parentOf, { blocked: new Set(["2024"]), currentParent: "photos" })).toBe(false);
  });

  it("does not block what is under the folder a move starts from", () => {
    expect(isBlocked("2024", parentOf, { blocked: new Set(), currentParent: "photos" })).toBe(false);
  });

  it("refuses the top when a move starts there", () => {
    expect(canLandIn(PICKER_ROOT, parentOf, { blocked: new Set(["work"]), currentParent: PICKER_ROOT })).toBe(false);
  });

  it("leaves every other folder open when a move starts at the top", () => {
    expect(canLandIn("summer", parentOf, { blocked: new Set(["work"]), currentParent: PICKER_ROOT })).toBe(true);
  });

  it("takes the folder a copy starts from", () => {
    expect(canLandIn("photos", parentOf, { blocked: new Set(["2024"]) })).toBe(true);
  });
});

describe("the kept pane settings", () => {
  it("takes the defaults with nothing kept", () => {
    expect(parsePanePrefs(null)).toEqual(DEFAULT_PANE_PREFS);
  });

  it("takes the defaults for a broken value", () => {
    expect(parsePanePrefs("{not json")).toEqual(DEFAULT_PANE_PREFS);
  });

  it("reads back what was kept", () => {
    expect(parsePanePrefs('{"split":true,"width":600,"kinds":{"documents":false,"photos":true,"videos":false}}')).toEqual({
      split: true,
      width: 600,
      kinds: { documents: false, photos: true, videos: false },
    });
  });

  it("keeps a kept width within the pane's bounds", () => {
    expect(parsePanePrefs('{"width":5000}').width).toBe(900);
    expect(parsePanePrefs('{"width":10}').width).toBe(280);
  });

  it("fills a missing kind with its default", () => {
    expect(parsePanePrefs('{"kinds":{"videos":false}}').kinds).toEqual({ documents: true, photos: true, videos: false });
  });
});

describe("the pane after a click", () => {
  it("shows the details of the item clicked", () => {
    expect(paneAfterClick(null, "a", true)).toEqual({ uid: "a", mode: "details" });
  });

  it("keeps previewing when a file was previewed and the next can show there", () => {
    expect(paneAfterClick({ uid: "a", mode: "preview" }, "b", true)).toEqual({ uid: "b", mode: "preview" });
  });

  it("falls back to the details for an item that cannot show in the pane", () => {
    expect(paneAfterClick({ uid: "a", mode: "preview" }, "f", false)).toEqual({ uid: "f", mode: "details" });
  });
});

describe("a new Proton document's address", () => {
  it("names the folder's volume and link for a document", () => {
    expect(newDocumentUrl("vol-1~link_2", "doc")).toBe("https://docs.proton.me/doc?mode=create&volumeId=vol-1&parentLinkId=link_2");
  });

  it("names the folder's volume and link for a spreadsheet", () => {
    expect(newDocumentUrl("vol~link", "sheet")).toBe("https://docs.proton.me/sheet?mode=create&volumeId=vol&parentLinkId=link");
  });

  it("escapes what a uid holds that an address cannot", () => {
    expect(newDocumentUrl("a=b~c+d", "doc")).toBe("https://docs.proton.me/doc?mode=create&volumeId=a%3Db&parentLinkId=c%2Bd");
  });

  it("has none for a uid that is not a Drive node's", () => {
    expect(newDocumentUrl("", "doc")).toBeNull();
    expect(newDocumentUrl("only", "doc")).toBeNull();
    expect(newDocumentUrl("a~b~c", "doc")).toBeNull();
  });
});

describe("reading the folder again on focus", () => {
  it("reads it once the gap has passed", () => {
    expect(refreshOnFocus(1000, 6000)).toBe(true);
  });

  it("waits within the gap", () => {
    expect(refreshOnFocus(1000, 5999)).toBe(false);
  });
});

describe("a click on an item in the list", () => {
  const plain = { split: false, paneOpen: false, selecting: false };

  it("without split view selects only that item, the pane left closed", () => {
    expect(clickAction(plain)).toEqual({ select: "only", pane: false });
  });

  it("without split view shows the item in the pane when the pane is open", () => {
    expect(clickAction({ ...plain, paneOpen: true })).toEqual({ select: "only", pane: true });
  });

  it("without split view moves the selection to another item rather than adding it", () => {
    expect(clickAction({ ...plain, selecting: true })).toEqual({ select: "only", pane: false });
  });

  it("does nothing on the second click of a double click, which opens the item", () => {
    expect(clickAction({ ...plain, detail: 2 })).toEqual({ select: null, pane: false });
    expect(clickAction({ ...plain, split: true, detail: 2 })).toEqual({ select: null, pane: false });
  });

  it("toggles with Ctrl or Shift held, with or without split view", () => {
    expect(clickAction({ ...plain, ctrl: true })).toEqual({ select: "toggle", pane: false });
    expect(clickAction({ ...plain, split: true, shift: true })).toEqual({ select: "toggle", pane: false });
  });

  it("with split view shows the item beside the list when nothing is selected", () => {
    expect(clickAction({ ...plain, split: true })).toEqual({ select: null, pane: true });
  });

  it("with split view toggles the item while a selection is going", () => {
    expect(clickAction({ ...plain, split: true, selecting: true })).toEqual({ select: "toggle", pane: false });
  });
});

describe("renameTargets", () => {
  it("renames the item in the pane when nothing is selected", () => {
    expect(renameTargets([], "pane")).toEqual(["pane"]);
  });

  it("renames the selection over the item in the pane", () => {
    expect(renameTargets(["a"], "pane")).toEqual(["a"]);
  });

  it("has nothing to rename with no selection and no pane", () => {
    expect(renameTargets([], null)).toEqual([]);
  });
});

describe("namePlaceholderKey", () => {
  it("asks for a folder name for a new folder", () => {
    expect(namePlaceholderKey({ kind: "new" })).toBe("myFilesPanes.folderName");
  });

  it("asks for a folder name when a folder is renamed", () => {
    expect(namePlaceholderKey({ kind: "rename", entry: { kind: "folder" } })).toBe("myFilesPanes.folderName");
  });

  it("asks for a file name when a file is renamed", () => {
    expect(namePlaceholderKey({ kind: "rename", entry: { kind: "file" } })).toBe("photos.namePlaceholder");
  });
});
