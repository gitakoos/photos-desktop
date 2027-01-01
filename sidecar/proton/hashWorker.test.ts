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

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { FileHashPool } from "./hashPool.ts";

const dir = mkdtempSync(join(tmpdir(), "pfp-hash-worker-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const digest = (bytes: Buffer) => createHash("sha1").update(bytes).digest("hex");

describe("hashing a file in a worker thread", () => {
  it("returns the file's SHA-1 without hashing its bytes on the sidecar thread", async () => {
    const bodies = Array.from({ length: 9 }, (_, i) => Buffer.alloc(1_200_000 + i * 1000, i + 1));
    const files = bodies.map((body, i) => {
      const path = join(dir, `photo-${i}.jpg`);
      writeFileSync(path, body);
      return path;
    });
    const pool = new FileHashPool(3);

    try {
      expect(await Promise.all(files.map((path) => pool.hash(path)))).toEqual(bodies.map(digest));
    } finally {
      await pool.close();
    }
  });

  it("reports a missing file and keeps its worker available", async () => {
    const body = Buffer.alloc(64 * 1024, 9);
    const path = join(dir, "still-here.jpg");
    writeFileSync(path, body);
    const pool = new FileHashPool(1);

    try {
      await expect(pool.hash(join(dir, "missing.jpg"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await pool.hash(path)).toBe(digest(body));
    } finally {
      await pool.close();
    }
  });
});
