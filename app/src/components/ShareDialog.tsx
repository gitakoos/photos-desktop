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

// The one Share dialog, for a photo, an album, and a file or folder of My files. The
// sidecar settles what may be offered for a node, so this only ever draws what the
// server would accept.
//
// A link's URL carries its own decryption secret in the fragment, so it is copied
// whole, only when asked, and never written anywhere but this window. A link's
// password travels the other way: typed here, sent once, never read back.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { rpc } from "../lib/rpc";
import { useT } from "../lib/i18n";
import { locale } from "../lib/format";
import { fileIconOf } from "../lib/filePreview";
import { backdropClose } from "../lib/backdrop";
import {
  MAX_INVITEES,
  MAX_INVITE_MESSAGE_LENGTH,
  MAX_LINK_PASSWORD_LENGTH,
  expiryAllowed,
  expiryRange,
  fromDateField,
  initialOf,
  shareErrorKey,
  splitAddresses,
  toDateField,
} from "../lib/share";
import { Confirm } from "./Confirm";
import { ContextMenu, type MenuAction } from "./ContextMenu";
import {
  CalendarIcon,
  ChevronDownIcon,
  CloseIcon,
  CloudIcon,
  ContentCopyIcon,
  FileTypeIcon,
  FolderIcon,
  GlobeIcon,
  ImageIcon,
  LockIcon,
  NavAlbumsIcon,
  PersonAddIcon,
} from "./icons";
import "../styles/Confirm.css";
import "../styles/MyFiles.css";
import "../styles/ShareDialog.css";

export type ShareKind = "file" | "folder" | "album" | "photo";

type Role = "viewer" | "editor";

type SharePerson = {
  uid: string;
  email: string;
  role: string;
  state: "member" | "invited" | "external";
  canChangeRole: boolean;
};

type PublicLink = {
  url: string;
  role: string;
  creationTime: number;
  expirationTime: number | null;
  hasCustomPassword: boolean;
  canUpdate: boolean;
};

export type SharingInfo = {
  uid: string;
  nodeType: string;
  canShare: boolean;
  isRoot: boolean;
  supportsPublicLink: boolean;
  linkRoles: string[];
  publicLink: PublicLink | null;
  people: SharePerson[];
  isShared: boolean;
  canSetEditorsCanShare: boolean;
  editorsCanShare: boolean;
};

type Menu =
  | { x: number; y: number; of: "invite" }
  | { x: number; y: number; of: "link" }
  | { x: number; y: number; of: "person"; person: SharePerson };

const showDate = (ms: number): string =>
  new Date(ms).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });

/** Where a menu opened from a button drops: under it, its right edge on the button's. */
const below = (e: ReactMouseEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: r.right, y: r.bottom + 4 };
};

/** The item's own type icon, coloured as the My files list colours it. */
function KindIcon({ kind, name, mediaType }: { kind: ShareKind; name: string; mediaType?: string | null }) {
  if (kind === "folder" || kind === "album") {
    return (
      <span className="sh-headicon mfv-ico folder">
        {kind === "folder" ? <FolderIcon size={22} /> : <NavAlbumsIcon size={22} />}
      </span>
    );
  }
  if (kind === "photo") {
    return (
      <span className="sh-headicon mfv-ico image">
        <ImageIcon size={22} />
      </span>
    );
  }
  const type = fileIconOf({ name, mediaType: mediaType ?? undefined });
  return (
    <span className={`sh-headicon mfv-ico ${type}`}>
      <FileTypeIcon kind={type} size={24} />
    </span>
  );
}

export function ShareDialog({
  nodeUid,
  name,
  kind,
  mediaType,
  onClose,
  onChanged,
}: {
  nodeUid: string;
  /** Shown under the title, so it is clear what is being shared. */
  name: string;
  kind: ShareKind;
  /** Picks the file's type icon where its name has no telling extension, as for Proton Docs. */
  mediaType?: string | null;
  onClose: () => void;
  /** Who has access changed, so any list showing it is now stale. */
  onChanged?: () => void;
}) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<SharingInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState("");
  const [owner, setOwner] = useState("");
  const [online, setOnline] = useState(() => navigator.onLine);
  /** The last call failed for want of a connection; cleared by the next one that gets through. */
  const [cutOff, setCutOff] = useState(false);
  /** The call in flight, by name, so only the button that started it says it is working. */
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);

  const [chips, setChips] = useState<string[]>([]);
  const [draftText, setDraftText] = useState("");
  const [draftRole, setDraftRole] = useState<Role>("viewer");
  const [message, setMessage] = useState("");
  const [writingMessage, setWritingMessage] = useState(false);

  const [editing, setEditing] = useState<"password" | "expiry" | null>(null);
  const [draftPassword, setDraftPassword] = useState("");
  const [draftExpiry, setDraftExpiry] = useState("");
  const [confirming, setConfirming] = useState<"link" | "all" | null>(null);
  /** A link change waiting on an answer, because the link it would change can only be replaced. */
  const [replacing, setReplacing] = useState<{ params: Record<string, unknown>; then?: () => void; tag: string } | null>(
    null,
  );
  const [menu, setMenu] = useState<Menu | null>(null);

  const blocked = !online || cutOff;
  const busy = !!pending;
  const locked = busy || blocked;

  const load = useCallback(
    async (quiet: boolean) => {
      if (!quiet) {
        setLoading(true);
        setLoadFailed("");
      }
      try {
        const state = await rpc<SharingInfo>("getSharingInfo", { uid: nodeUid });
        setInfo(state);
        setCutOff(false);
        setLoadFailed("");
      } catch (e) {
        const key = shareErrorKey(e);
        if (key === "share.offline") setCutOff(true);
        if (!quiet) setLoadFailed(key === "share.offline" ? key : "share.loadFailed");
      }
      setLoading(false);
    },
    [nodeUid],
  );

  useEffect(() => {
    void load(false);
    void rpc<{ email: string } | null>("whoami")
      .then((me) => setOwner(me?.email ?? ""))
      .catch(() => {});
  }, [load]);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  // Back online after a failed read: read again rather than wait for a click.
  useEffect(() => {
    if (online && (cutOff || loadFailed)) void load(!loadFailed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  useEffect(() => {
    panel.current?.focus();
  }, []);

  // Taken in the capture phase: Escape closes this dialog and not the viewer behind it,
  // and no key reaches that view while the focus has slipped out of the panel. An open
  // menu or confirmation answers its own keys.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (confirming || replacing) return;
      if (e.key !== "Escape") {
        if (!panel.current?.contains(e.target as Node)) e.stopPropagation();
        return;
      }
      if (menu) return;
      e.stopPropagation();
      onClose();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, menu, confirming, replacing]);

  const copy = useCallback(
    async (url: string) => {
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } catch {
        setError(t("share.copyFailed"));
      }
    },
    [t],
  );

  /**
   * Every change answers with the whole new state. A failed one reads the state
   * again, because an invitation round can stop halfway and leave the list behind.
   */
  async function run(
    method: string,
    params: Record<string, unknown>,
    then?: (s: SharingInfo) => void,
    tag: string = method,
  ) {
    if (busy) return;
    setPending(tag);
    setError("");
    setNotice("");
    try {
      const state = await rpc<SharingInfo>(method, { uid: nodeUid, ...params });
      setInfo(state);
      setCutOff(false);
      onChanged?.();
      then?.(state);
    } catch (e) {
      const key = shareErrorKey(e);
      if (key === "share.offline") setCutOff(true);
      else {
        setError(t(key));
        await load(true);
        onChanged?.();
      }
    }
    setPending("");
  }

  const link = info?.publicLink ?? null;
  const people = info?.people ?? [];
  const isShared = !!link || people.length > 0 || !!info?.isShared;
  const linkRoles = info?.linkRoles ?? [];

  /** Changes one of the link's settings; a legacy link asks first, as the change replaces it. */
  function updateLink(params: Record<string, unknown>, then?: () => void, tag = "setPublicLink") {
    if (link && !link.canUpdate) {
      setReplacing({ params, then, tag });
      return;
    }
    void run("setPublicLink", params, then, tag);
  }

  function edit(which: "password" | "expiry") {
    setError("");
    setDraftPassword("");
    setDraftExpiry(link?.expirationTime ? toDateField(link.expirationTime) : "");
    setEditing(which);
  }

  function stopEditing() {
    setDraftPassword("");
    setEditing(null);
  }

  // Sent as typed: trimming a password would set something other than what was read off the screen.
  function savePassword() {
    if (!draftPassword) return;
    if (draftPassword.length > MAX_LINK_PASSWORD_LENGTH) {
      setError(t("share.passwordTooLong"));
      return;
    }
    updateLink({ customPassword: draftPassword }, stopEditing, "savePassword");
  }

  function saveExpiry() {
    if (!draftExpiry) return;
    if (!expiryAllowed(draftExpiry, Date.now())) {
      setError(t("share.expiryRange"));
      return;
    }
    updateLink({ expiration: fromDateField(draftExpiry) }, () => setEditing(null), "saveExpiry");
  }

  /** Adds the addresses in `text` to the chips; what is not an address stays in the field. */
  function absorb(text: string): { emails: string[]; ok: boolean } {
    const { emails, invalid } = splitAddresses(text);
    const known = new Set(chips.map((c) => c.toLowerCase()));
    const merged = [...chips, ...emails.filter((e) => !known.has(e.toLowerCase()))];
    setChips(merged);
    setDraftText(invalid.join(", "));
    if (invalid.length > 0) setError(t("share.badEmail"));
    else if (error === t("share.badEmail")) setError("");
    return { emails: merged, ok: invalid.length === 0 };
  }

  function invite() {
    const { emails, ok } = absorb(draftText);
    if (!ok || emails.length === 0) return;
    if (emails.length > MAX_INVITEES) {
      setError(t("share.tooMany", { max: MAX_INVITEES }));
      return;
    }
    const note = message.trim();
    void run("invitePeople", { emails, role: draftRole, ...(note ? { message: note } : {}) }, () => {
      setChips([]);
      setMessage("");
      setWritingMessage(false);
    });
  }

  function onDraftKey(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (draftText.trim()) absorb(draftText);
      else if (chips.length > 0) invite();
    } else if (e.key === "Backspace" && !draftText && chips.length > 0) {
      setChips(chips.slice(0, -1));
    }
  }

  // A separator typed, or a list pasted: what is complete becomes chips.
  function onDraftChange(value: string) {
    if (/[,;\n]/.test(value) || value.length - draftText.length > 1) absorb(value);
    else setDraftText(value);
  }

  const roleLabel = (role: string | undefined): string =>
    role === "editor"
      ? t("share.linkRoleEdit")
      : role === "admin"
        ? t("share.roleAdmin")
        : role === "inherited"
          ? t("share.roleInherited")
          : t("share.linkRoleView");

  const stateLabel = (person: SharePerson): string =>
    person.state === "external"
      ? t("share.stateExternal")
      : person.state === "invited"
        ? t("share.stateInvited")
        : "";

  function menuActions(open: Menu): MenuAction[] {
    if (open.of === "invite") {
      return (["viewer", "editor"] as Role[]).map((r) => ({
        key: r,
        label: roleLabel(r),
        checked: draftRole === r,
        onSelect: () => setDraftRole(r),
      }));
    }
    if (open.of === "link") {
      return linkRoles.map((r) => ({
        key: r,
        label: roleLabel(r),
        checked: link?.role === r,
        onSelect: () => {
          if (link?.role !== r) updateLink({ role: r }, undefined, "linkRole");
        },
      }));
    }
    const { person } = open;
    const actions: MenuAction[] = [];
    if (person.canChangeRole) {
      for (const r of ["viewer", "editor"] as Role[]) {
        actions.push({
          key: r,
          label: roleLabel(r),
          checked: person.role === r,
          onSelect: () => {
            if (person.role !== r) void run("setPersonRole", { email: person.email, role: r }, undefined, `role:${person.uid}`);
          },
        });
      }
    }
    if (person.state !== "member") {
      actions.push({
        key: "resend",
        label: t("share.resend"),
        separator: actions.length > 0,
        onSelect: () =>
          void run("resendInvitation", { invitationUid: person.uid }, () => setNotice(t("share.resent")), `resend:${person.uid}`),
      });
    }
    actions.push({
      key: "remove",
      label: t("share.removeAccess"),
      danger: true,
      separator: true,
      onSelect: () => void run("removePerson", { email: person.email }, undefined, `remove:${person.uid}`),
    });
    return actions;
  }

  const range = expiryRange(Date.now());
  const ready = !loading && !loadFailed && !!info?.canShare;

  return (
    <div className="cf-backdrop" {...backdropClose(onClose)}>
      <div
        ref={panel}
        className="cf-panel sh-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sh-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        // Keys typed here are this dialog's: the grid or the viewer behind it never sees them.
        onKeyDown={(e) => e.stopPropagation()}
      >
        <section className="sh-card sh-main">
          <header className="sh-head">
            <KindIcon kind={kind} name={name} mediaType={mediaType} />
            <h3 id="sh-title" className="sh-title" title={name}>
              {name ? t("share.titleNamed", { name }) : t("share.title")}
            </h3>
            <button className="sh-close" onClick={onClose} title={t("common.close")} aria-label={t("common.close")}>
              <CloseIcon size={16} />
            </button>
          </header>

          {blocked && !loading && !loadFailed && (
            <div className="sh-banner" role="status">
              <CloudIcon size={16} />
              <span>{t("share.offline")}</span>
              <button className="sh-textbtn" disabled={busy || !online} onClick={() => void load(true)}>
                {t("share.retry")}
              </button>
            </div>
          )}

          {loading && (
            <div className="sh-skeleton" aria-hidden>
              <span className="sh-skel sh-skel-field" />
              <span className="sh-skel sh-skel-title" />
              <div className="sh-skel-row">
                <span className="sh-skel sh-skel-avatar" />
                <span className="sh-skel sh-skel-text" />
              </div>
              <div className="sh-skel-row">
                <span className="sh-skel sh-skel-avatar" />
                <span className="sh-skel sh-skel-text short" />
              </div>
            </div>
          )}

          {!loading && loadFailed && (
            <div className="sh-empty">
              {loadFailed === "share.offline" && <CloudIcon size={22} />}
              <p>{t(loadFailed)}</p>
              <button className="cf-btn" disabled={!online} onClick={() => void load(false)}>
                {t("share.retry")}
              </button>
            </div>
          )}

          {!loading && !loadFailed && info && !info.canShare && (
            <div className="sh-empty">
              <p>{t(info.isRoot ? "share.rootFolder" : "share.notOwned")}</p>
            </div>
          )}

          {ready && info && (
            <>
              <div
                className={`sh-field${locked ? " off" : ""}`}
                onClick={(e) => e.currentTarget.querySelector("input")?.focus()}
              >
                {chips.map((chip) => (
                  <span className="sh-chip" key={chip.toLowerCase()}>
                    <span className="sh-chiptext">{chip}</span>
                    <button
                      className="sh-chipx"
                      disabled={locked}
                      aria-label={t("share.remove")}
                      onClick={() => setChips(chips.filter((c) => c !== chip))}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </span>
                ))}
                <input
                  className="sh-fieldinput"
                  type="text"
                  inputMode="email"
                  autoComplete="off"
                  spellCheck={false}
                  value={draftText}
                  placeholder={chips.length ? "" : t("share.emailsPlaceholder")}
                  aria-label={t("share.emailsPlaceholder")}
                  disabled={locked}
                  onChange={(e) => onDraftChange(e.currentTarget.value)}
                  onKeyDown={onDraftKey}
                  onBlur={() => {
                    if (draftText.trim()) absorb(draftText);
                  }}
                />
                <button
                  className="sh-rolebtn sh-fieldrole"
                  disabled={locked}
                  aria-haspopup="menu"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenu({ ...below(e), of: "invite" });
                  }}
                >
                  {roleLabel(draftRole)}
                  <ChevronDownIcon size={14} />
                </button>
              </div>

              {(chips.length > 0 || draftText.trim() !== "") && (
                <div className="sh-compose">
                  {writingMessage ? (
                    <textarea
                      className="sh-message"
                      autoFocus
                      rows={3}
                      maxLength={MAX_INVITE_MESSAGE_LENGTH}
                      value={message}
                      placeholder={t("share.messagePlaceholder")}
                      disabled={locked}
                      onChange={(e) => setMessage(e.currentTarget.value)}
                    />
                  ) : (
                    <button className="sh-textbtn" disabled={locked} onClick={() => setWritingMessage(true)}>
                      {t("share.addMessage")}
                    </button>
                  )}
                  <button className="cf-btn primary sh-send" disabled={locked} onClick={invite}>
                    <PersonAddIcon size={15} />
                    {pending === "invitePeople" ? t("share.working") : t("share.invite")}
                  </button>
                </div>
              )}

              <h4 id="sh-access-title" className="sh-heading">
                {t("share.whoHasAccess")}
              </h4>
              <ul className="sh-people" aria-labelledby="sh-access-title">
                <li className="sh-person">
                  <span className="sh-avatar own" aria-hidden>
                    {initialOf(owner)}
                  </span>
                  <span className="sh-persontext">
                    <span className="sh-email">{owner ? `${owner} (${t("share.you")})` : t("share.you")}</span>
                  </span>
                  <span className="sh-rolestatic">{t("share.owner")}</span>
                </li>
                {people.map((person) => {
                  const working = pending.endsWith(`:${person.uid}`);
                  const status = stateLabel(person);
                  return (
                    <li className="sh-person" key={person.uid}>
                      <span className="sh-avatar" aria-hidden>
                        {initialOf(person.email)}
                      </span>
                      <span className="sh-persontext">
                        <span className="sh-email" title={person.email}>
                          {person.email}
                        </span>
                        {status && <span className="sh-state">{status}</span>}
                      </span>
                      {person.canChangeRole ? (
                        <button
                          className="sh-rolebtn"
                          disabled={locked}
                          aria-haspopup="menu"
                          onClick={(e) => setMenu({ ...below(e), of: "person", person })}
                        >
                          {working ? t("share.working") : roleLabel(person.role)}
                          <ChevronDownIcon size={14} />
                        </button>
                      ) : (
                        <span className="sh-rolestatic">{roleLabel(person.role)}</span>
                      )}
                    </li>
                  );
                })}
              </ul>

              {info.canSetEditorsCanShare && (
                <div className="sh-option">
                  <span className="sh-optiontext">
                    <span id="sh-editors-title" className="sh-optiontitle">
                      {t("share.editorsCanShare")}
                    </span>
                    <span className="sh-optionsub">{t("share.editorsCanShareDesc")}</span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="sh-switch"
                    aria-labelledby="sh-editors-title"
                    checked={info.editorsCanShare}
                    disabled={locked}
                    onChange={(e) => void run("setEditorsCanShare", { on: e.currentTarget.checked })}
                  />
                </div>
              )}

              {isShared && (
                <div className="sh-mainfoot">
                  <button className="sh-textbtn danger" disabled={locked} onClick={() => setConfirming("all")}>
                    {pending === "stopSharing" ? t("share.working") : t("share.stopSharing")}
                  </button>
                </div>
              )}
            </>
          )}

        </section>

        {ready && info?.supportsPublicLink && (
          <section className="sh-card sh-linkcard" aria-labelledby="sh-link-title">
            <div className="sh-linkhead">
              <span className={`sh-dot${link ? " on" : ""}`} aria-hidden />
              <h4 id="sh-link-title" className="sh-linktitle">
                {t("share.linkTitle")}
              </h4>
              <span className="sh-linkstate">{link ? t("share.linkActive") : t("share.linkInactive")}</span>
              <input
                type="checkbox"
                role="switch"
                className="sh-switch"
                aria-labelledby="sh-link-title"
                checked={!!link}
                disabled={locked}
                onChange={() => (link ? setConfirming("link") : void run("setPublicLink", {}))}
              />
            </div>

            <div className={`sh-linkaccess${link ? "" : " off"}`}>
              <span className="sh-globe">
                <GlobeIcon size={18} />
              </span>
              <span className="sh-linkwho">{t("share.linkAnyone")}</span>
              {link && linkRoles.length > 1 ? (
                <button
                  className="sh-rolebtn"
                  disabled={locked}
                  aria-haspopup="menu"
                  onClick={(e) => setMenu({ ...below(e), of: "link" })}
                >
                  {pending === "linkRole" ? t("share.working") : roleLabel(link.role)}
                  <ChevronDownIcon size={14} />
                </button>
              ) : (
                <span className="sh-rolestatic">{roleLabel(link?.role)}</span>
              )}
            </div>

            <div className="sh-linkrow">
              <input
                className="sh-url"
                readOnly
                disabled={!link}
                value={link?.url ?? ""}
                aria-label={t("share.linkTitle")}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                className="cf-btn primary sh-copy"
                disabled={busy || !link}
                onClick={() => link && void copy(link.url)}
              >
                <ContentCopyIcon size={15} />
                {copied ? t("share.copied") : t("share.copyLink")}
              </button>
            </div>

            {link && (
              <div className="sh-settings">
                <div className="sh-setting">
                  <LockIcon size={15} />
                  <span className="sh-setting-name">{t("share.passwordLabel")}</span>
                  {editing === "password" ? (
                    <>
                      <input
                        className="sh-input"
                        type="password"
                        autoFocus
                        maxLength={MAX_LINK_PASSWORD_LENGTH}
                        value={draftPassword}
                        placeholder={t("share.passwordPlaceholder")}
                        disabled={locked}
                        onChange={(e) => setDraftPassword(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") savePassword();
                        }}
                      />
                      <button className="sh-mini" disabled={locked || !draftPassword} onClick={savePassword}>
                        {pending === "savePassword" ? t("share.working") : t("share.save")}
                      </button>
                      <button className="sh-mini" disabled={busy} onClick={stopEditing}>
                        {t("common.cancel")}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="sh-setting-value">
                        {link.hasCustomPassword ? t("share.passwordSet") : t("share.passwordNone")}
                      </span>
                      {link.hasCustomPassword && (
                        <button
                          className="sh-textbtn danger"
                          disabled={locked}
                          onClick={() => updateLink({ customPassword: null })}
                        >
                          {t("share.remove")}
                        </button>
                      )}
                      <button className="sh-mini" disabled={locked} onClick={() => edit("password")}>
                        {link.hasCustomPassword ? t("share.change") : t("share.add")}
                      </button>
                    </>
                  )}
                </div>

                <div className="sh-setting">
                  <CalendarIcon size={15} />
                  <span className="sh-setting-name">{t("share.expiryLabel")}</span>
                  {editing === "expiry" ? (
                    <>
                      <input
                        className="sh-input"
                        type="date"
                        autoFocus
                        value={draftExpiry}
                        min={range.min}
                        max={range.max}
                        disabled={locked}
                        onChange={(e) => setDraftExpiry(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveExpiry();
                        }}
                      />
                      <button className="sh-mini" disabled={locked || !draftExpiry} onClick={saveExpiry}>
                        {pending === "saveExpiry" ? t("share.working") : t("share.save")}
                      </button>
                      <button className="sh-mini" disabled={busy} onClick={() => setEditing(null)}>
                        {t("common.cancel")}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="sh-setting-value">
                        {link.expirationTime ? showDate(link.expirationTime) : t("share.expiryNever")}
                      </span>
                      {!!link.expirationTime && (
                        <button
                          className="sh-textbtn danger"
                          disabled={locked}
                          onClick={() => updateLink({ expiration: null })}
                        >
                          {t("share.remove")}
                        </button>
                      )}
                      <button className="sh-mini" disabled={locked} onClick={() => edit("expiry")}>
                        {link.expirationTime ? t("share.change") : t("share.set")}
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        {ready && info && !info.supportsPublicLink && kind === "album" && (
          <section className="sh-card sh-notecard">
            <p className="sh-note">{t("share.albumInviteOnly")}</p>
          </section>
        )}

        {error && (
          <p className="sh-error" role="alert">
            {error}
          </p>
        )}
        {notice && !error && (
          <p className="sh-notice" role="status">
            {notice}
          </p>
        )}

        <p className="sh-e2e">
          <LockIcon size={14} />
          {t("share.e2e")}
        </p>

        {menu && <ContextMenu x={menu.x} y={menu.y} align="end" actions={menuActions(menu)} onClose={() => setMenu(null)} />}
      </div>

      {confirming === "link" && (
        <Confirm
          title={t("confirm.removeLinkTitle")}
          message={t("confirm.removeLinkMessage")}
          confirmLabel={t("confirm.removeLinkConfirm")}
          danger
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            setEditing(null);
            void run("removePublicLink", {});
          }}
        />
      )}

      {confirming === "all" && (
        <Confirm
          title={t("confirm.stopSharingTitle")}
          message={t("confirm.stopSharingMessage")}
          confirmLabel={t("confirm.stopSharingConfirm")}
          danger
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            setEditing(null);
            void run("stopSharing", {});
          }}
        />
      )}

      {replacing && (
        <Confirm
          title={t("confirm.replaceLinkTitle")}
          message={t("confirm.replaceLinkMessage")}
          confirmLabel={t("confirm.replaceLinkConfirm")}
          danger
          onCancel={() => setReplacing(null)}
          onConfirm={() => {
            const change = replacing;
            setReplacing(null);
            void run(
              "setPublicLink",
              change.params,
              (s) => {
                change.then?.();
                // The address is a new one, so the clipboard holds a link that opens nothing; this was asked for.
                if (s.publicLink) void copy(s.publicLink.url);
              },
              change.tag,
            );
          }}
        />
      )}
    </div>
  );
}
