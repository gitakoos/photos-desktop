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
import { replyTo } from "./parseJobs";

describe("the jobs a worker runs", () => {
  it("colours a text in the language asked for", async () => {
    const reply = await replyTo({ kind: "highlight", text: "const a = 1", lang: "js" });
    expect(reply.ok).toBe(true);
    expect(reply.ok && (reply.result as { kind: string; text: string }[][])[0][0]).toEqual({ text: "const", kind: "keyword" });
  });

  it("finds no picture in bytes that are not a Pages, Numbers or Keynote file", async () => {
    expect(await replyTo({ kind: "iwork", bytes: new Uint8Array([1, 2, 3]) })).toEqual({ ok: true, result: null });
  });
});
