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

const { built } = vi.hoisted(() => ({ built: [] as { pinned: true; options: object }[] }));
vi.mock("./tlsPins.ts", () => ({
  pinnedAgent: (options: object = {}) => {
    const agent = { pinned: true as const, options };
    built.push(agent);
    return agent;
  },
}));

import { ProtonApi, makeSdkHttpClient, refreshSession } from "./api.ts";

type Sent = RequestInit & { dispatcher?: { pinned?: boolean; options?: object } };

function recordRequests(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: Sent) => {
    sent.push(init);
    return new Response(JSON.stringify({ Code: 1000, UID: "u", AccessToken: "a", RefreshToken: "r" }));
  });
  return sent;
}

describe("requests to Proton go through the pinned connection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the account calls and the token refresh through a pinned agent", async () => {
    const sent = recordRequests();

    await ProtonApi.getUser({ uid: "u", accessToken: "t" });
    await refreshSession("u", "r");

    expect(sent.map((init) => init.dispatcher?.pinned)).toEqual([true, true]);
  });

  it("sends the SDK's metadata and file content through pinned agents", async () => {
    const sent = recordRequests();
    const client = makeSdkHttpClient({ uid: "u", accessToken: "t", refreshToken: "r" });

    await client.fetchJson({ url: "https://drive-api.proton.me/drive/x", method: "GET", headers: new Headers(), timeoutMs: 1000 });
    await client.fetchBlob({ url: "https://fra-storage.proton.me/block", method: "GET", headers: new Headers(), timeoutMs: 1000 });

    expect(sent.map((init) => init.dispatcher?.pinned)).toEqual([true, true]);
    expect(sent[1].dispatcher?.options).toEqual({ headersTimeout: 0 });
  });
});
