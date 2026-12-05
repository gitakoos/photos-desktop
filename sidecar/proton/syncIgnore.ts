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

// What a synced folder of this computer leaves out: the files every system makes for itself,
// and what a `.protonignore` file names, in gitignore syntax, for everything under its folder.

import ignore, { type Ignore } from "ignore";

export const IGNORE_FILE = ".protonignore";

export type EntryKind = "file" | "dir" | "link";

const SKIPPED_NAMES = new Set(
  [
    "desktop.ini",
    "thumbs.db",
    "ehthumbs.db",
    "ehthumbs_vista.db",
    "$recycle.bin",
    "system volume information",
    ".ds_store",
    ".appledouble",
    ".lsoverride",
    ".spotlight-v100",
    ".trashes",
    ".fseventsd",
    ".temporaryitems",
    ".documentrevisions-v100",
    "icon\r",
  ].map((n) => n.toLowerCase()),
);

const SYSTEM_PATTERNS: readonly RegExp[] = [/^\._/, /^\.trash-/, /^\.~pfp-/];

const SKIPPED_PATTERNS: readonly RegExp[] = [
  /^~\$/,
  /^\.~lock\..*#$/,
  /^\._/,
  /^\.trash-/,
  /\.(tmp|temp|crdownload|part|partial)$/,
  /^\..*\.sw[po]$/,
];

/** The links, system files, temporary files and lock files no folder of this computer ever syncs; no `.protonignore` brings them back. */
export function builtInSkip(name: string, kind: EntryKind): boolean {
  if (kind === "link") return true;
  const lower = name.toLowerCase();
  return SKIPPED_NAMES.has(lower) || SKIPPED_PATTERNS.some((p) => p.test(lower));
}

/** Made by the system or this app, so it never keeps a folder gone on the other side; a link, an unfinished download or a lock file does. */
export function systemMade(name: string, kind: EntryKind): boolean {
  if (kind === "link") return false;
  const lower = name.toLowerCase();
  return SKIPPED_NAMES.has(lower) || SYSTEM_PATTERNS.some((p) => p.test(lower));
}

const segments = (rel: string): string[] => rel.split("/").filter(Boolean);

/**
 * The `.protonignore` files of one synced folder, by the folder each lies in ("" for the top),
 * asked about one path at a time. Paths are relative to the synced folder, "/"-separated.
 */
export class SyncIgnore {
  private readonly files = new Map<string, Ignore>();
  private readonly dirVerdicts = new Map<string, boolean>();

  constructor(private readonly ignoreCase: boolean) {}

  /** Puts in, replaces or, for null, takes out the rules of the `.protonignore` in the folder `base`. */
  setFile(base: string, text: string | null): void {
    const key = segments(base).join("/");
    this.dirVerdicts.clear();
    if (text === null) this.files.delete(key);
    else this.files.set(key, ignore({ ignorecase: this.ignoreCase }).add(text.replace(/^﻿/, "")));
  }

  hasFile(base: string): boolean {
    return this.files.has(segments(base).join("/"));
  }

  /** Whether the path is left out: by a built-in skip of it or a folder above it, or by the rules. */
  ignores(rel: string, kind: EntryKind): boolean {
    const parts = segments(rel);
    if (parts.length === 0) return false;
    if (builtInSkip(parts[parts.length - 1], kind)) return true;
    for (let i = 1; i < parts.length; i++) {
      if (this.dirIgnored(parts.slice(0, i))) return true;
    }
    return this.ruled(parts, kind === "dir");
  }

  private dirIgnored(parts: string[]): boolean {
    const key = parts.join("/");
    const known = this.dirVerdicts.get(key);
    if (known !== undefined) return known;
    const verdict = builtInSkip(parts[parts.length - 1], "dir") || this.ruled(parts, true);
    this.dirVerdicts.set(key, verdict);
    return verdict;
  }

  /** The deepest `.protonignore` that says anything about the path decides, as git reads nested ignore files. */
  private ruled(parts: string[], isDir: boolean): boolean {
    for (let depth = parts.length - 1; depth >= 0; depth--) {
      const rules = this.files.get(parts.slice(0, depth).join("/"));
      if (!rules) continue;
      const result = rules.test(parts.slice(depth).join("/") + (isDir ? "/" : ""));
      if (result.ignored) return true;
      if (result.unignored) return false;
    }
    return false;
  }
}
