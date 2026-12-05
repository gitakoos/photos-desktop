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

// The host's per-account files in the store folder go aside under the account's tag at sign-out,
// and only the same account's next sign-in takes them back.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Names the account the host's files in the store folder belong to, by its tag. */
export const STATE_OWNER_FILE = "account_owner.txt";
/** One folder per account tag, holding what that account's sign-out set aside. */
export const ACCOUNT_STATE_DIR = "account-state";

/** Files that come back together or not at all. */
export type StateGroup = readonly string[];

const TAG = /^[0-9a-f]{64}$/;

/** A one-way tag of a Proton user id, so no file name or content on disk carries the id itself. */
export function accountTag(userId: unknown): string | null {
  if (typeof userId !== "string" || userId.length === 0) return null;
  return createHash("sha256").update(`photos-for-proton-account:${userId}`).digest("hex");
}

/** The tag of the account the host's files belong to, or null when none is recorded. */
export function stateOwner(dir: string): string | null {
  try {
    const tag = readFileSync(join(dir, STATE_OWNER_FILE), "utf8").trim();
    return TAG.test(tag) ? tag : null;
  } catch {
    return null;
  }
}

export function forgetStateOwner(dir: string): void {
  rmSync(join(dir, STATE_OWNER_FILE), { force: true });
}

function stashDir(dir: string, tag: string): string {
  return join(dir, ACCOUNT_STATE_DIR, tag);
}

/**
 * Moves the files of `groups` into `tag`'s folder. A group with none of its files in the store
 * folder keeps what was set aside before, so a second sign-out, or one replayed after it was cut
 * short, keeps the choices. True when a file moved.
 */
export function setAsideAccountState(dir: string, tag: string, groups: readonly StateGroup[]): boolean {
  if (!TAG.test(tag)) return false;
  const aside = stashDir(dir, tag);
  let moved = false;
  for (const group of groups) {
    if (!group.some((f) => existsSync(join(dir, f)))) continue;
    mkdirSync(aside, { recursive: true });
    for (const f of group) {
      rmSync(join(aside, f), { force: true });
      if (!existsSync(join(dir, f))) continue;
      renameSync(join(dir, f), join(aside, f));
      moved = true;
    }
  }
  return moved;
}

/**
 * Writes back what `tag` set aside, each group only where the store folder holds none of its
 * files, and drops the set-aside folder either way. Returns how many groups came back.
 */
export function takeBackAccountState(dir: string, tag: string, groups: readonly StateGroup[]): number {
  if (!TAG.test(tag)) return 0;
  const aside = stashDir(dir, tag);
  if (!existsSync(aside)) return 0;
  let back = 0;
  for (const group of groups) {
    if (group.some((f) => existsSync(join(dir, f)))) continue;
    let wrote = false;
    for (const f of group) {
      if (!existsSync(join(aside, f))) continue;
      renameSync(join(aside, f), join(dir, f));
      wrote = true;
    }
    if (wrote) back++;
  }
  rmSync(aside, { recursive: true, force: true });
  return back;
}

/**
 * Makes the host's files the signing-in account's: another account's go aside under its tag,
 * and what this account set aside comes back. True when a file moved.
 */
export function adoptAccountState(dir: string, tag: string, groups: readonly StateGroup[]): boolean {
  if (!TAG.test(tag)) return false;
  const owner = stateOwner(dir);
  if (owner === tag) return false;
  const movedAside = owner !== null && setAsideAccountState(dir, owner, groups);
  const back = takeBackAccountState(dir, tag, groups);
  writeFileSync(join(dir, STATE_OWNER_FILE), tag, "utf8");
  return movedAside || back > 0;
}
