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

import type { MouseEvent } from "react";

/**
 * The tick every selectable tile and row carries, drawn as a vector at whole pixels so it stays
 * round and sharp at any display scale. Hidden until the tile is hovered or picked (`.g-seldot`).
 */
export function SelectDot({
  checked,
  title,
  onClick,
}: {
  checked: boolean;
  title?: string;
  onClick?: (e: MouseEvent<HTMLSpanElement>) => void;
}) {
  return (
    <span
      className={`g-seldot${checked ? " on" : ""}`}
      title={title}
      role={onClick ? "checkbox" : undefined}
      aria-checked={onClick ? checked : undefined}
      aria-hidden={onClick ? undefined : true}
      onClick={onClick}
    >
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
        <circle cx="10" cy="10" r="9" />
        {checked && <path d="M6 10.2l2.6 2.6L14 7.4" />}
      </svg>
    </span>
  );
}
