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

export type DialogKeyAction = "allow" | "stop" | "close";

/**
 * What a modal's capture-phase key handler does. A menu outside the panel owns Escape; any other
 * key outside the panel is stopped so page shortcuts cannot run behind the modal.
 */
export function dialogKeyAction(
  key: string,
  insidePanel: boolean,
  menuOpen: boolean,
  canClose: boolean,
): DialogKeyAction {
  if (key !== "Escape") return insidePanel ? "allow" : "stop";
  if (menuOpen) return "allow";
  return canClose ? "close" : "stop";
}
