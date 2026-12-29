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

// Sharing: who else can reach a photo, an album, or a file or folder of My files, and
// the one string in this app that must never be written down.
//
// A public link's URL ends in `#<secret>`, and that fragment is the decryption
// key itself: it never travels to the server, and the link is worthless without
// it. So the URL is carried whole, handed to the user intact, and never logged,
// neither whole nor in part. A link's custom password is the second secret here:
// it arrives to be set, goes straight to the SDK, and turns back into a single
// boolean before anything leaves this module. The same goes for the addresses
// invited here. A failure leaves behind the operation and the error's kind and
// nothing else, so the log stays sendable; `noteFailure` sets out exactly what
// that means.
//
// Every function takes the SDK client the node belongs to: the photos client for
// photos and albums, the Drive client for My files (`pickShareClient`). Each client
// owns one volume, and Drive grants links and invitations only on a node of the
// volume its own root sits on, so `canShare` is settled against that root.
//
// An album takes invitations only, because the server refuses a public URL on an
// album share; a photo's or a file's link is a viewer link, and only a folder's may
// also let people edit. `supportsPublicLink` and `linkRoles` carry that up to the
// view, so it never offers a button the server would answer with an error.
/* eslint-disable @typescript-eslint/no-explicit-any */

import { toMillis } from "./nodes.ts";
import { NETWORK_CODES } from "./transient.ts";

/**
 * The SDK's `NodeType` and `MemberRole` values. They are inlined because they are
 * the server's wire format and fixed by it, and because reaching for them through
 * the SDK's entry point would pull the whole client into a module that otherwise
 * needs nothing beyond the client object it is handed.
 */
const ALBUM = "album";
const PHOTO = "photo";
const FOLDER = "folder";
const VIEWER = "viewer";
const EDITOR = "editor";
/** `NonProtonInvitationState.UserRegistered`: the invited address has a Proton account now. */
const USER_REGISTERED = "userRegistered";

/**
 * The length of the secret the SDK generates for a new link (its own
 * `PUBLIC_LINK_GENERATED_PASSWORD_LENGTH`). Links minted before that scheme
 * carry a fragment of another length, which is how one is recognised.
 */
const GENERATED_SECRET_LENGTH = 12;

/** Proton Drive's own limits on a link's custom password and on how far ahead it may expire. */
export const MAX_LINK_PASSWORD_LENGTH = 50;
export const MAX_LINK_EXPIRY_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** How many addresses one invitation round takes, and how long its message may be. */
export const MAX_INVITEES = 20;
export const MAX_INVITE_MESSAGE_LENGTH = 500;
/** Enough to turn away a typo before it reaches the SDK; the server is the real judge. */
const EMAIL_SHAPE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const MAX_EMAIL_LENGTH = 254;

/** Refusals the view turns into its own wording; they name nothing about the node. */
export const SHARE_NOT_OWNED = "SHARE_NOT_OWNED";
export const SHARE_NO_ALBUM_LINK = "SHARE_NO_ALBUM_LINK";
export const SHARE_ROOT = "SHARE_ROOT";
export const SHARE_BAD_EMAIL = "SHARE_BAD_EMAIL";
export const SHARE_BAD_ROLE = "SHARE_BAD_ROLE";
export const SHARE_BAD_PASSWORD = "SHARE_BAD_PASSWORD";
export const SHARE_BAD_EXPIRY = "SHARE_BAD_EXPIRY";
export const SHARE_BAD_MESSAGE = "SHARE_BAD_MESSAGE";
export const SHARE_NO_PERSON = "SHARE_NO_PERSON";
export const SHARE_NOT_SHARED = "SHARE_NOT_SHARED";
export const SHARE_OFFLINE = "SHARE_OFFLINE";
export const SHARE_NOT_ALBUM = "SHARE_NOT_ALBUM";
export const SHARE_FAILED = "SHARE_FAILED";

/** The refusals above, which are fixed strings and so are safe to write down. */
const OWN_REFUSALS: readonly string[] = [
  SHARE_NOT_OWNED,
  SHARE_NO_ALBUM_LINK,
  SHARE_ROOT,
  SHARE_BAD_EMAIL,
  SHARE_BAD_ROLE,
  SHARE_BAD_PASSWORD,
  SHARE_BAD_EXPIRY,
  SHARE_BAD_MESSAGE,
  SHARE_NO_PERSON,
  SHARE_NOT_SHARED,
  SHARE_NOT_ALBUM,
];

/**
 * Names a failed call by what was attempted and by the kind of error only.
 *
 * The message is never written: the SDK quotes uids, addresses and node names in
 * its own, and this log is what a user would be asked to send. What is left is
 * the operation, the error's class, and whatever numeric code came with it:
 * enough to tell a refused share from an expired token from a network drop, and
 * not enough to say whose photo it was. A refusal of our own is matched against
 * the fixed list above rather than read off the error.
 */
function noteFailure(operation: string, e: unknown): void {
  const err = e as { name?: unknown; code?: unknown; status?: unknown } | null;
  const message = e instanceof Error ? e.message : "";
  const parts = [`op=${operation}`, `kind=${OWN_REFUSALS.find((r) => r === message) ?? String(err?.name ?? "Error")}`];
  if (typeof err?.code === "number") parts.push(`code=${err.code}`);
  if (typeof err?.status === "number") parts.push(`status=${err.status}`);
  process.stderr.write(`[share] failed ${parts.join(" ")}\n`);
}

/** A request that never reached the server, as opposed to one the server answered badly. */
function isConnectionDrop(e: unknown): boolean {
  const err = e as { name?: unknown; code?: unknown; cause?: { code?: unknown }; message?: unknown } | null;
  if (!err || typeof err !== "object") return false;
  if (err.name === "ConnectionError") return true;
  if (NETWORK_CODES.has(String(err.code ?? err.cause?.code ?? ""))) return true;
  return typeof err.message === "string" && /fetch failed|socket hang up|network error/i.test(err.message);
}

/**
 * Runs one sharing call, leaving a trace of it behind if it fails. A dropped
 * connection comes back as `SHARE_OFFLINE`, so the view can say so and wait.
 */
async function watch<T>(operation: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    noteFailure(operation, e);
    if (isConnectionDrop(e)) throw new Error(SHARE_OFFLINE);
    throw e;
  }
}

/** Someone who can reach the node: a member who accepted, or an invitation still out. */
export type SharePerson = {
  /** The member's or the invitation's uid; an invitation's is what a resend names. */
  uid: string;
  email: string;
  role: string;
  /** `invited` is an invitation to a Proton account, `external` to an address without one. */
  state: "member" | "invited" | "external";
  /** Viewer or editor, which the owner may switch between; an admin's role is not the owner's to change here. */
  canChangeRole: boolean;
};

export type PublicLinkInfo = {
  /** The whole URL, `#secret` fragment included. Hand it over intact; never log it. */
  url: string;
  role: string;
  creationTime: number;
  expirationTime: number | null;
  hasCustomPassword: boolean;
  /**
   * Legacy links carry no usable generated secret, so Drive refuses to update
   * them. Replacing one is the only way to change it, which `setPublicLink` does.
   */
  canUpdate: boolean;
};

/**
 * What a link is being changed to.
 *
 * Drive writes a link's role, password and expiry as one set: whatever an update
 * leaves out is not left alone but cleared. So the three states are spelled out
 * here. Absent keeps what the link already carries, `null` takes it off, and a
 * value sets it; `setPublicLink` reads the current link to honour the first.
 */
export type PublicLinkOptions = {
  /** Never logged and never returned; only `hasCustomPassword` leaves here. */
  customPassword?: string | null;
  /** Epoch millis. Drive refuses a date already past. */
  expiration?: number | null;
  /** One of the node's `linkRoles`; absent keeps the link's own. */
  role?: string;
};

export type SharingInfo = {
  uid: string;
  /** `album`, `photo`, `file` or `folder`. */
  nodeType: string;
  /** A node on someone else's volume, or the root itself: Proton allows neither a link nor an invitation from here. */
  canShare: boolean;
  isRoot: boolean;
  /** False for albums, which Drive shares by invitation only. */
  supportsPublicLink: boolean;
  /** The roles a public link on this node may carry. */
  linkRoles: string[];
  publicLink: PublicLinkInfo | null;
  people: SharePerson[];
  /**
   * A share exists on the node, even if nothing has been put on it yet. A share
   * whose creation succeeded and whose link then failed leaves exactly that, and
   * without this the view would see an unshared node and offer no way to clear it.
   */
  isShared: boolean;
  /** Whether editors may share it on; offered for My files once a share exists, as Drive does. */
  canSetEditorsCanShare: boolean;
  editorsCanShare: boolean;
};

/** What the node is and whether it is ours, which together decide what may be offered. */
type ShareContext = { owns: boolean; isRoot: boolean; type: string };

/** A node uid is `volumeId~nodeId` (the SDK composes it that way in `generateNodeUid`). */
const volumeOf = (uid: string): string => uid.split("~")[0] ?? "";

const roleOf = (role: unknown): string => String(role ?? VIEWER);

/** The client's own root: the photos root for the photos client, My files for the Drive client. */
async function ownRootUid(client: any): Promise<string> {
  const root =
    typeof client.getMyPhotosRootFolder === "function"
      ? await client.getMyPhotosRootFolder()
      : await client.getMyFilesRootFolder();
  return String((root as any)?.uid ?? "");
}

/**
 * The client a node is shared through: the one whose own volume the node is on. A
 * node on neither (shared with the user) goes to the photos client, which reports
 * it as not the user's to share. `files` is called only when the photos volume does
 * not match, so the Drive client is made only for a node of My files.
 */
export async function pickShareClient(photos: any, files: () => any, uid: string): Promise<any> {
  const volume = volumeOf(uid);
  if (photos && volumeOf(await ownRootUid(photos)) === volume) return photos;
  const drive = files();
  if (drive && volumeOf(await ownRootUid(drive)) === volume) return drive;
  return photos ?? drive;
}

/**
 * The node's volume against the client's own one. Public links are encrypted to
 * the owner's address key, and that same volume test is the SDK's own gate on
 * sharing, so it is the one used here.
 */
async function readContext(client: any, uid: string): Promise<ShareContext> {
  const [node, root] = await Promise.all([client.getNode(uid), ownRootUid(client)]);
  const own = volumeOf(root);
  return {
    owns: own.length > 0 && own === volumeOf(uid),
    isRoot: root === uid,
    type: String((node as any)?.type ?? ""),
  };
}

const isPhotosKind = (ctx: ShareContext): boolean => ctx.type === ALBUM || ctx.type === PHOTO;
const linkRolesOf = (ctx: ShareContext): string[] =>
  !ctx.owns || ctx.isRoot || ctx.type === ALBUM ? [] : ctx.type === FOLDER ? [VIEWER, EDITOR] : [VIEWER];

/** Refuses a change on a node that is not the user's to share. */
function mustShare(ctx: ShareContext): void {
  if (!ctx.owns) throw new Error(SHARE_NOT_OWNED);
  if (ctx.isRoot) throw new Error(SHARE_ROOT);
}

function toPublicLink(link: any): PublicLinkInfo | null {
  if (!link?.url) return null;
  const url = String(link.url);
  const secret = url.split("#")[1] ?? "";
  return {
    url,
    role: roleOf(link.role),
    creationTime: toMillis(link.creationTime),
    expirationTime: link.expirationTime ? toMillis(link.expirationTime) : null,
    hasCustomPassword: !!link.customPassword,
    canUpdate: secret.length === GENERATED_SECRET_LENGTH,
  };
}

/**
 * Whether the owner may switch someone between viewer and editor. Not an admin's
 * role, and not an outside invitation whose address has since got a Proton
 * account: the SDK looks such an address up among Proton users only, misses the
 * invitation, and would send a second one instead of changing the first.
 */
const canChangeRoleOf = (entry: any): boolean =>
  (entry?.role === VIEWER || entry?.role === EDITOR) && entry?.state !== USER_REGISTERED;

/** Members and both kinds of pending invitation, flattened into one list to render. */
function toPeople(result: any): SharePerson[] {
  if (!result) return [];
  const people: SharePerson[] = [];
  const add = (entry: any, state: SharePerson["state"]) => {
    const role = roleOf(entry.role);
    people.push({
      uid: String(entry.uid),
      email: String(entry.inviteeEmail ?? ""),
      role,
      state,
      canChangeRole: canChangeRoleOf(entry),
    });
  };
  for (const member of result.members ?? []) add(member, "member");
  for (const invitation of result.protonInvitations ?? []) add(invitation, "invited");
  for (const invitation of result.nonProtonInvitations ?? []) add(invitation, "external");
  return people;
}

/**
 * The SDK's `ShareResult` as the view wants it. `undefined` is what both an
 * unshared node and a share the last revoke just deleted come back as, and they
 * mean the same thing here: nothing is shared.
 */
function describe(uid: string, ctx: ShareContext, result: any): SharingInfo {
  const shareable = ctx.owns && !ctx.isRoot;
  return {
    uid,
    nodeType: ctx.type,
    canShare: shareable,
    isRoot: ctx.isRoot,
    supportsPublicLink: shareable && ctx.type !== ALBUM,
    linkRoles: linkRolesOf(ctx),
    publicLink: toPublicLink(result?.urlAccess ?? result?.publicLink),
    people: toPeople(result),
    isShared: !!result,
    canSetEditorsCanShare: shareable && !isPhotosKind(ctx) && !!result,
    editorsCanShare: !!result?.editorsCanShare,
  };
}

/**
 * Who can currently reach the node. A node shared *with* the user is reported as
 * unshareable rather than queried: every share call would throw on it, and the
 * view only needs to know not to offer them.
 */
export async function getSharingInfo(client: any, uid: string): Promise<SharingInfo> {
  return watch("getSharingInfo", async () => {
    const ctx = await readContext(client, uid);
    const result = ctx.owns && !ctx.isRoot ? await client.getSharingInfo(uid) : undefined;
    return describe(uid, ctx, result);
  });
}

/** A setting the request is changing, or the one the link already carries. */
function settle<T>(wanted: T | null | undefined, current: T | undefined): T | undefined {
  return wanted === undefined ? current : (wanted ?? undefined);
}

/** A link's new password, or a refusal before anything is sent. */
function checkPassword(password: unknown): void {
  if (password === undefined || password === null) return;
  if (typeof password !== "string" || password.length > MAX_LINK_PASSWORD_LENGTH) {
    throw new Error(SHARE_BAD_PASSWORD);
  }
}

/** A link's new expiry: later than now and no further ahead than Drive allows (to the end of that day). */
function checkExpiry(expiration: unknown, now: number): void {
  if (expiration === undefined || expiration === null || expiration === 0) return;
  if (typeof expiration !== "number" || !Number.isFinite(expiration)) throw new Error(SHARE_BAD_EXPIRY);
  if (expiration <= now || expiration > now + (MAX_LINK_EXPIRY_DAYS + 1) * DAY_MS) {
    throw new Error(SHARE_BAD_EXPIRY);
  }
}

/**
 * Creates the node's public link, refreshes the one it already has, or changes
 * its role, password or expiry: the SDK's `shareNode` is the same call for all of
 * them. The returned link is the one to show, because it is the only place the
 * secret exists in usable form.
 *
 * Because that one call rewrites every setting at once, a request that names
 * only the password has to send the current expiry and role back with it, and so
 * on. The link is read first for exactly that, and its password is read back the
 * same way the SDK reads it: off the link itself, not from anything this app kept.
 */
export async function setPublicLink(
  client: any,
  uid: string,
  options: PublicLinkOptions = {},
): Promise<SharingInfo> {
  return watch("setPublicLink", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    if (ctx.type === ALBUM) throw new Error(SHARE_NO_ALBUM_LINK);
    const roles = linkRolesOf(ctx);
    if (options.role !== undefined && !roles.includes(options.role)) throw new Error(SHARE_BAD_ROLE);
    checkPassword(options.customPassword);
    checkExpiry(options.expiration, Date.now());

    const current = await client.getSharingInfo(uid);
    const link = current?.urlAccess ?? current?.publicLink;
    const existing = toPublicLink(link);

    // A legacy link cannot be updated, only replaced, so it is dropped first and
    // the request becomes the creation it has to be. What it carried goes with
    // it: there is no link left to keep a setting from.
    const replacing = !!existing && !existing.canUpdate;
    if (replacing) await client.unshareNode(uid, { urlAccess: "remove" });
    const kept = replacing ? undefined : link;

    // An emptied field arrives as an empty string or a zero, which is the same
    // request as taking the setting off, and is folded into it here so that what
    // reaches the SDK is only ever a setting or nothing.
    const wantsPassword =
      options.customPassword === undefined ? undefined : options.customPassword || null;
    const wantsExpiry =
      options.expiration === undefined
        ? undefined
        : options.expiration
          ? new Date(options.expiration)
          : null;
    // A viewer link unless an editor one is asked for, or already is one on a node
    // that may carry it: the role is never widened by a change to something else.
    const keptRole = kept?.role === EDITOR && roles.includes(EDITOR) ? EDITOR : VIEWER;

    const result = await client.shareNode(uid, {
      urlAccess: {
        role: options.role ?? keptRole,
        customPassword: settle(wantsPassword, kept?.customPassword),
        expiration: settle(wantsExpiry, kept?.expirationTime ? new Date(kept.expirationTime) : undefined),
      },
    });
    return describe(uid, ctx, result);
  });
}

/** Revokes the public link. Anyone still holding the URL loses the node with it. */
export async function removePublicLink(client: any, uid: string): Promise<SharingInfo> {
  return watch("removePublicLink", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    const result = await client.unshareNode(uid, { urlAccess: "remove" });
    return describe(uid, ctx, result);
  });
}

/** The addresses as the SDK should get them: trimmed, each once, each shaped like an address. */
export function cleanEmails(emails: unknown): string[] {
  if (!Array.isArray(emails)) throw new Error(SHARE_BAD_EMAIL);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of emails) {
    if (typeof raw !== "string") throw new Error(SHARE_BAD_EMAIL);
    const email = raw.trim();
    if (email.length > MAX_EMAIL_LENGTH || !EMAIL_SHAPE.test(email)) throw new Error(SHARE_BAD_EMAIL);
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(email);
  }
  if (out.length === 0 || out.length > MAX_INVITEES) throw new Error(SHARE_BAD_EMAIL);
  return out;
}

function checkRole(role: unknown): string {
  if (role !== VIEWER && role !== EDITOR) throw new Error(SHARE_BAD_ROLE);
  return role;
}

export type AlbumShareRole = "viewer" | "editor";
export type AlbumShareAction = "invited" | "promoted" | "unchanged" | "keptHigher" | "locked" | "failed";
export type AlbumShareRecipientResult = {
  email: string;
  /** The effective role after the attempt, or null when the request failed before one was known. */
  role: string | null;
  action: AlbumShareAction;
  /** Present only on a failed recipient; never carries an SDK message or address details. */
  error?: typeof SHARE_OFFLINE | typeof SHARE_FAILED;
};

export type AlbumShareResult = {
  uid: string;
  recipients: AlbumShareRecipientResult[];
};

export type AlbumSharePlan = {
  action: "invite" | "promote" | "unchanged" | "keptHigher" | "locked";
  /** What the share will carry, or what the SDK must receive to find an existing recipient. */
  email: string;
  role: string | null;
  /** The role before a promotion, kept for the result if the SDK refuses the update. */
  previousRole?: string | null;
};

type ExistingRecipient = {
  email: string;
  role: string;
  registeredExternal?: boolean;
};

const ROLE_RANK: Record<string, number> = { [VIEWER]: 1, [EDITOR]: 2, admin: 3 };

function existingRecipients(result: any): ExistingRecipient[] {
  const out: ExistingRecipient[] = [];
  const add = (entry: any, registeredExternal = false) => {
    const email = String(entry?.inviteeEmail ?? "").trim();
    if (!email) return;
    out.push({
      email,
      // Unlike the display path, a missing role is not assumed to mean Viewer when deciding
      // whether it is safe to write back: an unknown value is preserved as locked below.
      role: typeof entry?.role === "string" && entry.role ? entry.role : "unknown",
      registeredExternal: registeredExternal && entry?.state === USER_REGISTERED,
    });
  };
  for (const member of result?.members ?? []) add(member);
  for (const invitation of result?.protonInvitations ?? []) add(invitation);
  for (const invitation of result?.nonProtonInvitations ?? []) add(invitation, true);
  return out;
}

function strongestRole(matches: readonly ExistingRecipient[]): string | null {
  let best: string | null = null;
  let rank = 0;
  for (const match of matches) {
    const next = ROLE_RANK[match.role] ?? 0;
    if (next > rank) {
      best = match.role;
      rank = next;
    }
  }
  return best;
}

/**
 * Plans one recipient against the album's current share without changing it.
 *
 * Bulk sharing is additive: it invites a missing address, promotes a viewer to editor when asked,
 * and leaves equal or greater access alone. Admin and inherited roles are never rewritten here.
 * Matching is case-insensitive even though the SDK's own lookup is exact-case, and an external
 * invitation that has since registered is locked: passing that address back to `shareNode` would
 * make the SDK treat it as a new Proton user and send a second invitation.
 */
export function planAlbumShareRecipient(
  current: any,
  email: string,
  requested: AlbumShareRole,
): AlbumSharePlan {
  const wanted = email.trim();
  const key = wanted.toLowerCase();
  const matches = existingRecipients(current).filter((entry) => entry.email.toLowerCase() === key);
  if (matches.length === 0) return { action: "invite", email: wanted, role: null };

  // Two rows for one address are ambiguous and may include the registered-external handoff.
  // Preserve all of them rather than choosing one row for the SDK to rewrite.
  if (matches.length > 1) return { action: "locked", email: matches[0].email, role: strongestRole(matches) };

  const found = matches[0];
  const have = ROLE_RANK[found.role];
  const want = ROLE_RANK[requested];
  if (!have || !want) return { action: "locked", email: found.email, role: found.role };
  if (have === want) return { action: "unchanged", email: found.email, role: found.role };
  if (have > want) return { action: "keptHigher", email: found.email, role: found.role };
  if (found.registeredExternal) return { action: "locked", email: found.email, role: found.role };
  return { action: "promote", email: found.email, role: requested, previousRole: found.role };
}

/**
 * Adds access to one album for several recipients. The SDK has no multi-node sharing call, but one
 * `shareNode` call can update every actionable recipient after this module reads sharing once.
 * Existing higher roles are never lowered; see planAlbumShareRecipient. A failed call leaves the
 * album selected for a retry, which is safe because recipients already applied become no-ops.
 */
export async function shareAlbum(
  client: any,
  uid: string,
  emails: unknown,
  role: unknown,
  message?: unknown,
  signal?: AbortSignal,
): Promise<AlbumShareResult> {
  return watch("shareAlbum", async () => {
    signal?.throwIfAborted();
    const ctx = await readContext(client, uid);
    signal?.throwIfAborted();
    mustShare(ctx);
    if (ctx.type !== ALBUM) throw new Error(SHARE_NOT_ALBUM);
    const wanted = checkRole(role) as AlbumShareRole;
    const addresses = cleanEmails(emails);
    if (message !== undefined && message !== null && typeof message !== "string") throw new Error(SHARE_BAD_MESSAGE);
    const note = typeof message === "string" ? message.trim() : "";
    if (note.length > MAX_INVITE_MESSAGE_LENGTH) throw new Error(SHARE_BAD_MESSAGE);

    const current = await client.getSharingInfo(uid);
    signal?.throwIfAborted();
    const recipients = new Array<AlbumShareRecipientResult>(addresses.length);
    const pending: { index: number; plan: AlbumSharePlan }[] = [];
    for (let index = 0; index < addresses.length; index++) {
      const email = addresses[index];
      const plan = planAlbumShareRecipient(current, email, wanted);
      if (plan.action === "unchanged" || plan.action === "keptHigher" || plan.action === "locked") {
        recipients[index] = { email, role: plan.role, action: plan.action };
        continue;
      }
      pending.push({ index, plan });
    }

    if (pending.length > 0) {
      signal?.throwIfAborted();
      try {
        const settings: any = { users: pending.map(({ plan }) => ({ email: plan.email, role: wanted })) };
        // Only a newly created invitation sends the optional note. Promotions and no-ops do not
        // mail anyone again, and the SDK's update paths ignore emailOptions.
        if (pending.some(({ plan }) => plan.action === "invite") && note) settings.emailOptions = { clearTextMessage: note };
        // shortcut: the SDK's shareNode has no AbortSignal, so Stop bars new albums but cannot undo one already in flight, when the SDK exposes cancellation this call can take it
        await client.shareNode(uid, settings);
        for (const { index, plan } of pending) {
          recipients[index] = {
            email: addresses[index],
            role: wanted,
            action: plan.action === "invite" ? "invited" : "promoted",
          };
        }
      } catch (e) {
        noteFailure("shareAlbum.apply", e);
        const offline = isConnectionDrop(e);
        if (offline) {
          for (const { index, plan } of pending) {
            recipients[index] = {
              email: addresses[index],
              role: plan.previousRole ?? null,
              action: "failed",
              error: SHARE_OFFLINE,
            };
          }
        } else {
          // The SDK handles a batch one person at a time and stops at the first refusal. Refresh
          // what reached the server, then isolate the remaining people so one bad address cannot
          // hide or block every person after it.
          let after: any;
          let canRetry = false;
          try {
            signal?.throwIfAborted();
            after = await client.getSharingInfo(uid);
            canRetry = true;
          } catch (readError) {
            signal?.throwIfAborted();
            noteFailure("shareAlbum.refresh", readError);
            const readOffline = isConnectionDrop(readError);
            for (const { index, plan } of pending) {
              recipients[index] = {
                email: addresses[index],
                role: plan.previousRole ?? null,
                action: "failed",
                error: readOffline ? SHARE_OFFLINE : SHARE_FAILED,
              };
            }
          }

          if (canRetry) {
            let stopped = false;
            for (const { index, plan: original } of pending) {
              if (stopped) {
                recipients[index] = {
                  email: addresses[index],
                  role: null,
                  action: "failed",
                  error: SHARE_OFFLINE,
                };
                continue;
              }

              let plan: AlbumSharePlan | null = null;
              try {
                signal?.throwIfAborted();
                plan = planAlbumShareRecipient(after, addresses[index], wanted);
                if (plan.action === "unchanged" || plan.action === "keptHigher" || plan.action === "locked") {
                  // The failed batch may have applied this person before its last response was lost.
                  // Re-reading sees the new role as unchanged, so keep the original action in the
                  // result; otherwise completed invitations or promotions look like no-ops.
                  const completed = plan.action === "unchanged" && plan.role === wanted;
                  recipients[index] = {
                    email: addresses[index],
                    role: plan.role,
                    action: completed
                      ? original.action === "invite"
                        ? "invited"
                        : "promoted"
                      : plan.action,
                  };
                  continue;
                }
                const settings: any = { users: [{ email: plan.email, role: wanted }] };
                if (plan.action === "invite" && note) settings.emailOptions = { clearTextMessage: note };
                after = await client.shareNode(uid, settings);
                recipients[index] = {
                  email: addresses[index],
                  role: wanted,
                  action: plan.action === "invite" ? "invited" : "promoted",
                };
              } catch (retryError) {
                signal?.throwIfAborted();
                noteFailure(`shareAlbum.retry.${plan?.action ?? "unknown"}`, retryError);
                const retryOffline = isConnectionDrop(retryError);
                recipients[index] = {
                  email: addresses[index],
                  role: plan?.previousRole ?? null,
                  action: "failed",
                  error: retryOffline ? SHARE_OFFLINE : SHARE_FAILED,
                };
                if (retryOffline) stopped = true;
              }
            }
          }
        }
      }
    }
    return { uid, recipients };
  });
}

/**
 * Invites people by address, with an optional note for the invitation email. The
 * SDK sorts Proton addresses from the rest and sends each the invitation it can
 * read, so both are passed in together.
 */
export async function invitePeople(
  client: any,
  uid: string,
  emails: unknown,
  role: unknown,
  message?: unknown,
): Promise<SharingInfo> {
  return watch("invitePeople", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    const wanted = checkRole(role);
    const addresses = cleanEmails(emails);
    if (message !== undefined && message !== null && typeof message !== "string") throw new Error(SHARE_BAD_MESSAGE);
    const note = typeof message === "string" ? message.trim() : "";
    if (note.length > MAX_INVITE_MESSAGE_LENGTH) throw new Error(SHARE_BAD_MESSAGE);
    const users = addresses.map((email) => ({ email, role: wanted }));
    const result = await client.shareNode(uid, note ? { users, emailOptions: { clearTextMessage: note } } : { users });
    return describe(uid, ctx, result);
  });
}

/** The member or invitation on the share with this address, as the SDK lists it. */
function findPerson(result: any, email: string): any {
  const wanted = email.trim().toLowerCase();
  const all = [...(result?.members ?? []), ...(result?.protonInvitations ?? []), ...(result?.nonProtonInvitations ?? [])];
  return all.find((entry: any) => String(entry?.inviteeEmail ?? "").toLowerCase() === wanted);
}

/**
 * Makes someone already on the share a viewer or an editor. The SDK's `shareNode`
 * changes the role of an address it already lists, but invites one it does not,
 * so the address is looked up first and a stranger is refused rather than invited.
 */
export async function setPersonRole(client: any, uid: string, email: unknown, role: unknown): Promise<SharingInfo> {
  return watch("setPersonRole", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    const wanted = checkRole(role);
    if (typeof email !== "string") throw new Error(SHARE_NO_PERSON);
    const current = await client.getSharingInfo(uid);
    const person = findPerson(current, email);
    if (!person || !canChangeRoleOf(person)) throw new Error(SHARE_NO_PERSON);
    const result = await client.shareNode(uid, { users: [{ email: String(person.inviteeEmail), role: wanted }] });
    return describe(uid, ctx, result);
  });
}

/** Sends a pending invitation's email again. Only an invitation still out can be resent. */
export async function resendInvitation(client: any, uid: string, invitationUid: unknown): Promise<SharingInfo> {
  return watch("resendInvitation", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    const current = await client.getSharingInfo(uid);
    const pending = [...(current?.protonInvitations ?? []), ...(current?.nonProtonInvitations ?? [])];
    if (typeof invitationUid !== "string" || !pending.some((inv: any) => String(inv?.uid) === invitationUid)) {
      throw new Error(SHARE_NO_PERSON);
    }
    await client.resendInvitation(uid, invitationUid);
    return describe(uid, ctx, current);
  });
}

/**
 * Lets editors share the node on, or stops them. Only a share that already exists
 * is changed: on an unshared node the SDK would make an empty share to hold it.
 */
export async function setEditorsCanShare(client: any, uid: string, on: unknown): Promise<SharingInfo> {
  return watch("setEditorsCanShare", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    if (isPhotosKind(ctx)) throw new Error(SHARE_NOT_SHARED);
    const current = await client.getSharingInfo(uid);
    if (!current) throw new Error(SHARE_NOT_SHARED);
    const result = await client.shareNode(uid, { editorsCanShare: on === true });
    return describe(uid, ctx, result);
  });
}

/** Takes one person off the node, whether they had accepted or were still invited. */
export async function removePerson(client: any, uid: string, email: unknown): Promise<SharingInfo> {
  return watch("removePerson", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    if (typeof email !== "string" || !email.trim()) throw new Error(SHARE_NO_PERSON);
    const result = await client.unshareNode(uid, { users: [email.trim()] });
    return describe(uid, ctx, result);
  });
}

/** Ends all of it at once: every member, every invitation, and the link. */
export async function stopSharing(client: any, uid: string): Promise<SharingInfo> {
  return watch("stopSharing", async () => {
    const ctx = await readContext(client, uid);
    mustShare(ctx);
    const result = await client.unshareNode(uid);
    return describe(uid, ctx, result);
  });
}

/** An invitation to someone else's photo or album, waiting for an answer. */
export type Invitation = {
  uid: string;
  /** Who sent it, as the invitation claims; `verified` says whether their signature holds. */
  from: string;
  verified: boolean;
  /** The album's or the photo's name, or "" when it cannot be read. */
  name: string;
  type: string;
  role: string;
  time: number;
};

/** One invitation as the SDK hands it over, reduced to what the Shared page shows. */
export function toInvitation(inv: any): Invitation {
  const by = inv?.addedByEmail;
  const from = by?.ok ? by.value : by?.error?.claimedAuthor;
  const name = inv?.node?.name;
  return {
    uid: String(inv?.uid ?? ""),
    from: typeof from === "string" ? from : "",
    verified: !!by?.ok && typeof by.value === "string",
    name: name?.ok
      ? String(name.value)
      : typeof name?.error?.name === "string" && typeof name?.error?.error === "string"
        ? name.error.name
        : "",
    type: String(inv?.node?.type ?? ""),
    role: String(inv?.role ?? ""),
    time: toMillis(inv?.invitationTime) || 0,
  };
}

/** The invitations waiting for an answer, the newest first. `guard` wraps the SDK's walk. */
export async function listInvitations(
  photos: any,
  guard: <T>(walk: AsyncIterable<T>) => AsyncIterable<T> = (walk) => walk,
): Promise<Invitation[]> {
  return watch("listInvitations", async () => {
    const out: Invitation[] = [];
    for await (const inv of guard(photos.iterateInvitations())) out.push(toInvitation(inv));
    return out.sort((a, b) => b.time - a.time);
  });
}

/** Takes an invitation up, which puts the album or the photo among the shared-with-me ones. */
export async function acceptInvitation(photos: any, uid: string): Promise<void> {
  return watch("acceptInvitation", () => photos.acceptInvitation(uid));
}

/** Turns an invitation down. */
export async function declineInvitation(photos: any, uid: string): Promise<void> {
  return watch("declineInvitation", () => photos.rejectInvitation(uid));
}
