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

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { isPortalPath, keptHostPath, sameFolderOnDisk, watchPlanOf } from "./computerSyncPortal.ts";

const PORTAL = "/run/user/0/doc/1289e594/PFP_sync";

describe("isPortalPath", () => {
  it("knows the document portal's view of a picked folder", () => {
    expect(isPortalPath(PORTAL, undefined)).toBe(true);
    expect(isPortalPath("/run/user/1000/doc/ab12/Photos", undefined)).toBe(true);
    expect(isPortalPath("/run/flatpak/doc/ab12/Photos", undefined)).toBe(true);
  });

  it("knows the portal under a runtime folder of another shape", () => {
    expect(isPortalPath("/tmp/run-1000/doc/ab12/Photos", "/tmp/run-1000")).toBe(true);
  });

  it("takes a folder of its own for what it is", () => {
    expect(isPortalPath("/root/PFP_sync", undefined)).toBe(false);
    expect(isPortalPath("/run/user/0/documents/x", undefined)).toBe(false);
    expect(isPortalPath("C:\\Users\\me\\Pictures", undefined)).toBe(false);
  });
});

describe("keptHostPath", () => {
  it("keeps the real path of a portal folder", () => {
    expect(keptHostPath(PORTAL, "/root/PFP_sync")).toBe("/root/PFP_sync");
  });

  it("keeps none for a folder that is not the portal's", () => {
    expect(keptHostPath("/root/PFP_sync", "/root/other")).toBeUndefined();
  });

  it("keeps no relative, empty, portal or non-text path", () => {
    expect(keptHostPath(PORTAL, "root/PFP_sync")).toBeUndefined();
    expect(keptHostPath(PORTAL, "")).toBeUndefined();
    expect(keptHostPath(PORTAL, "/run/user/0/doc/aa/PFP_sync")).toBeUndefined();
    expect(keptHostPath(PORTAL, 42)).toBeUndefined();
  });
});

describe("watchPlanOf", () => {
  const reaches = () => true;
  const cannot = () => false;

  it("watches a folder of its own where it is, with no looks over it", () => {
    expect(watchPlanOf({ localPath: "/root/PFP_sync" }, cannot)).toEqual({ path: "/root/PFP_sync", scan: false });
  });

  it("watches the real folder when the sandbox reaches the same folder there", () => {
    expect(watchPlanOf({ localPath: PORTAL, hostPath: "/root/PFP_sync" }, reaches)).toEqual({ path: "/root/PFP_sync", scan: false });
  });

  it("looks over the portal's view on a timer when the sandbox cannot reach the real folder", () => {
    expect(watchPlanOf({ localPath: PORTAL, hostPath: "/root/PFP_sync" }, cannot)).toEqual({ path: PORTAL, scan: true });
  });

  it("looks over the portal's view on a timer when the real path is not known", () => {
    expect(watchPlanOf({ localPath: PORTAL }, reaches)).toEqual({ path: PORTAL, scan: true });
  });
});

describe("sameFolderOnDisk", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "pfp-portal-"));
    temps.push(d);
    return d;
  };

  it("takes a folder for itself", () => {
    const a = dir();
    writeFileSync(join(a, "x.txt"), "x");
    expect(sameFolderOnDisk(a, a)).toBe(true);
  });

  it("tells apart two folders holding other names", () => {
    const a = dir();
    const b = dir();
    writeFileSync(join(a, "x.txt"), "x");
    writeFileSync(join(b, "y.txt"), "y");
    expect(sameFolderOnDisk(a, b)).toBe(false);
  });

  it("answers no for a path that is not there or not a folder", () => {
    const a = dir();
    writeFileSync(join(a, "x.txt"), "x");
    mkdirSync(join(a, "sub"));
    expect(sameFolderOnDisk(a, join(a, "missing"))).toBe(false);
    expect(sameFolderOnDisk(join(a, "x.txt"), join(a, "x.txt"))).toBe(false);
  });
});
