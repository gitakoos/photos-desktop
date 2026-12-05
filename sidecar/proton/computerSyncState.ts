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

// Each synced folder's base: every file and folder as the last run left it the same on both
// sides (its path, Drive's node and revision, the size and time here). Sealed, one file per
// folder, with the account's other data.
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { BaseNode } from "./computerSyncPlan.ts";

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

function nodeOf(raw: any): BaseNode | null {
  if (!raw || typeof raw !== "object") return null;
  const rel = text(raw.rel);
  const uid = text(raw.uid);
  if (!rel || !uid || rel.startsWith("/") || rel.split("/").some((p) => !p || p === "." || p === "..")) return null;
  if (raw.kind === "dir") return { rel, kind: "dir", uid };
  const rev = text(raw.rev);
  const size = num(raw.size);
  const mtimeMs = num(raw.mtimeMs);
  if (raw.kind !== "file" || !rev || size === null || mtimeMs === null) return null;
  return { rel, kind: "file", uid, rev, size, mtimeMs };
}

/** A base as written, keyed by `keyOf` of each path; anything unreadable in it is dropped. */
export function parseBase(bytes: Buffer | string | null, keyOf: (rel: string) => string): Map<string, BaseNode> {
  const out = new Map<string, BaseNode>();
  if (!bytes) return out;
  try {
    const raw = JSON.parse(bytes.toString());
    for (const item of Array.isArray(raw?.nodes) ? raw.nodes : []) {
      const node = nodeOf(item);
      if (node) out.set(keyOf(node.rel), node);
    }
  } catch {
    return new Map();
  }
  return out;
}

export function serializeBase(base: ReadonlyMap<string, BaseNode>): Buffer {
  return Buffer.from(JSON.stringify({ version: 1, nodes: [...base.values()] }), "utf8");
}

export type BaseFiles = {
  /** The sealed base of a folder; undefined while the store cannot be read. */
  read: (id: string) => Buffer | null | undefined;
  write: (id: string, plain: Buffer) => void;
  remove: (id: string) => void;
};

/** The file a folder's base is kept in, by the folder's id: only the id's own safe characters. */
export const baseFileName = (id: string): string => `${id.replace(/[^A-Za-z0-9-]/g, "_")}.enc`;
