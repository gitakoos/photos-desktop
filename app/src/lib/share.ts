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

// The share dialog's rules that do not need a window: what an address field holds,
// how far ahead a link may expire, and which words a refusal from the sidecar gets.

/** Mirrors the sidecar's own limits, which refuse anything beyond them. */
export const MAX_INVITEES = 20;
export const MAX_INVITE_MESSAGE_LENGTH = 500;
export const MAX_LINK_PASSWORD_LENGTH = 50;
export const MAX_LINK_EXPIRY_DAYS = 90;

const EMAIL_SHAPE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

export const isEmail = (text: string): boolean => text.length <= 254 && EMAIL_SHAPE.test(text);

/**
 * Splits what was typed or pasted into addresses: commas, semicolons, spaces and
 * new lines all part them, and `Name <a@b.c>` gives its address. Each address
 * comes once, whatever its case, and anything that is not one is handed back
 * as it was typed.
 */
export function splitAddresses(text: string): { emails: string[]; invalid: string[] } {
  const emails: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  const parts = text.replace(/[^,;<>\n]*<([^>]*)>/g, " $1 ").match(/[^,;\s]+/g) ?? [];
  for (const email of parts) {
    if (!isEmail(email)) {
      invalid.push(email);
      continue;
    }
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    emails.push(email);
  }
  return { emails, invalid };
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** A date field's local `YYYY-MM-DD` for an instant. */
export function toDateField(ms: number): string {
  const at = new Date(ms);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** A picked day, read as ending when that day does: the link still works all through it. */
export function fromDateField(value: string): number {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return Number.NaN;
  return new Date(year, month - 1, day, 23, 59, 59, 999).getTime();
}

/** The first and the last day a link's expiry may be set to: tomorrow, and ninety days ahead. */
export function expiryRange(now: number): { min: string; max: string } {
  const today = new Date(now);
  const at = (days: number) => toDateField(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime());
  return { min: at(1), max: at(MAX_LINK_EXPIRY_DAYS) };
}

/** Whether a picked day is one the link may expire on. */
export function expiryAllowed(value: string, now: number): boolean {
  const { min, max } = expiryRange(now);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= min && value <= max;
}

/** The sidecar's fixed refusals and the words each gets. Anything else is a plain "could not". */
const REFUSALS: [code: string, key: string][] = [
  ["SHARE_OFFLINE", "share.offline"],
  ["SHARE_NOT_OWNED", "share.notOwned"],
  ["SHARE_NO_ALBUM_LINK", "share.albumInviteOnly"],
  ["SHARE_ROOT", "share.rootFolder"],
  ["SHARE_BAD_EMAIL", "share.badEmail"],
  ["SHARE_BAD_PASSWORD", "share.passwordTooLong"],
  ["SHARE_BAD_EXPIRY", "share.expiryRange"],
  ["SHARE_BAD_MESSAGE", "share.messageTooLong"],
  ["SHARE_NO_PERSON", "share.personGone"],
];

/**
 * The words for a failed call. The SDK's own messages are never shown: they quote
 * uids and addresses, and none of that belongs on screen.
 */
export function shareErrorKey(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return REFUSALS.find(([code]) => text.includes(code))?.[1] ?? "share.failed";
}

/** The first letter of an address, for its round mark in the list. */
export const initialOf = (email: string): string => (email.trim()[0] ?? "?").toUpperCase();
