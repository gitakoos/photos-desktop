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

import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Every folder a test makes under the temp dir lands in this one per-process root, removed after each file.
process.env.PFP_SYSTEM_TEMP ??= tmpdir();
const testTemp = join(process.env.PFP_SYSTEM_TEMP, `pfp-tests-${process.pid}`);
mkdirSync(testTemp, { recursive: true });
for (const name of readdirSync(process.env.PFP_SYSTEM_TEMP)) {
  const pid = /^pfp-tests-(\d+)$/.exec(name)?.[1];
  if (!pid || processAlive(Number(pid))) continue;
  try {
    rmSync(join(process.env.PFP_SYSTEM_TEMP, name), { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Another worker starting at the same moment may be removing it too.
  }
}
process.env.TEMP = testTemp;
process.env.TMP = testTemp;
process.env.TMPDIR = testTemp;
afterAll(() => {
  try {
    rmSync(testTemp, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A handle still open on Windows; the next file of this process empties it again.
  }
});

// Test files run side by side in separate processes, and the viewer's staging folder is
// one fixed path in the app. Each test process gets its own, so one file's sweep cannot
// delete what another is in the middle of writing.
const viewDir = join(tmpdir(), `pfp-view-test-${process.pid}`);
process.env.PFP_VIEW_DIR = viewDir;
afterAll(() => rmSync(viewDir, { recursive: true, force: true }));
// The same for the lighter copies' folder, which a lock or a start sweeps.
const compressRoot = join(tmpdir(), `pfp-compress-test-${process.pid}`);
process.env.PFP_COMPRESS_DIR = join(compressRoot, "pfp-compress");
afterAll(() => rmSync(compressRoot, { recursive: true, force: true }));
