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

/**
 * The key of the plural form of `base` that a count of `n` takes in `lang`, by the language's own plural
 * rules (`base.one`, `base.few`, ...), falling back to `base.other` when the dictionary has no such form.
 */
export function pluralKey(dict: Record<string, string>, lang: string, base: string, n: number): string {
  const form = `${base}.${new Intl.PluralRules(lang).select(n)}`;
  return form in dict ? form : `${base}.other`;
}
