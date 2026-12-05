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

// A short note at the foot of the window from anywhere in the app: the view that owns the
// toast listens, so a panel deep in the tree needs no callback passed down to it.

import { useEffect } from "react";

const APP_TOAST = "pfp-app-toast";

export function showAppToast(message: string): void {
  window.dispatchEvent(new CustomEvent<string>(APP_TOAST, { detail: message }));
}

/** Shows every app toast through the view's own `show`. */
export function useAppToast(show: (message: string) => void): void {
  useEffect(() => {
    const on = (e: Event) => show((e as CustomEvent<string>).detail);
    window.addEventListener(APP_TOAST, on);
    return () => window.removeEventListener(APP_TOAST, on);
  }, [show]);
}
