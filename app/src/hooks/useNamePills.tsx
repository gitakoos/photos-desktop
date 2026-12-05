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

import { useEffect, useMemo, type Dispatch, type SetStateAction } from "react";
import { FileIcon } from "../components/icons";
import type { SearchPill } from "../components/TopStrip";
import { foldText, nameTermAtEnd } from "../lib/searchQuery";

/** How long a typed "name:<term>" settles into its pill, longer than the others; a space takes it at once. */
const NAME_PILL_MS = 1000;

/**
 * A complete "name:<term>" typed at the end of a search field turns into a pill: the term leaves
 * the text and joins `pills`, each of which a photo's file name must hold. Never while `off`.
 */
export function useNamePills({
  query,
  setQuery,
  pills,
  setPills,
  off,
}: {
  query: string;
  setQuery: (q: string) => void;
  pills: string[];
  setPills: Dispatch<SetStateAction<string[]>>;
  off: boolean;
}): { pills: SearchPill[]; folded: string[] } {
  const found = useMemo(() => (off ? null : nameTermAtEnd(query)), [off, query]);

  useEffect(() => {
    if (!found) return;
    const id = window.setTimeout(
      () => {
        setPills((p) => (p.includes(found.text) ? p : [...p, found.text]));
        setQuery(found.rest);
      },
      found.spaced ? 0 : NAME_PILL_MS,
    );
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found]);

  const folded = useMemo(() => pills.map(foldText), [pills]);

  // Keyed by the text, which is unique, not the place, so the pills after a removed one keep their key.
  const searchPills: SearchPill[] = pills.map((text, index) => ({
    key: `name:${text}`,
    label: text,
    icon: <FileIcon size={15} />,
    onRemove: () => setPills((p) => p.filter((_, i) => i !== index)),
  }));

  return { pills: searchPills, folded };
}
