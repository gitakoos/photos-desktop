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

import { describe, expect, it, vi } from "vitest";

const notes: unknown[] = [];
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (_cmd: string, args: unknown) => void notes.push(args) }));

import { PreviewBoundary } from "./PreviewBoundary";

describe("a preview that throws", () => {
  it("is drawn as nothing and reported as failed, with the error in the log", () => {
    let failed = 0;
    const boundary = new PreviewBoundary({ children: "page", onFailed: () => failed++ });

    boundary.state = PreviewBoundary.getDerivedStateFromError();
    boundary.componentDidCatch(new Error("bad zip"), { componentStack: "\n    at SheetView\n    at Suspense" });

    expect(boundary.render()).toBeNull();
    expect(failed).toBe(1);
    expect(notes).toEqual([{ message: "preview failed: bad zip at SheetView" }]);
  });

  it("draws its preview while nothing has thrown", () => {
    const boundary = new PreviewBoundary({ children: "page", onFailed: () => {} });
    expect(boundary.render()).toBe("page");
  });
});
