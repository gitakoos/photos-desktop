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

import {
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useT } from "../lib/i18n";
import { MAX_INVITEES, splitAddresses } from "../lib/share";
import { ContextMenu } from "./ContextMenu";
import { ChevronDownIcon, CloseIcon } from "./icons";

export type ShareInviteRole = "viewer" | "editor";

type RoleMenu = { x: number; y: number };

export type ShareInviteFieldState = {
  role: ShareInviteRole;
  problem: string;
  menuOpen: boolean;
  menu: RoleMenu | null;
  chips: string[];
  draftText: string;
  absorb: (text: string) => { emails: string[]; ok: boolean };
  collect: (emptyKey?: string) => string[] | null;
  clear: () => void;
  removeChip: (email: string) => void;
  setRole: (role: ShareInviteRole) => void;
  openRoleMenu: (e: ReactMouseEvent<HTMLElement>) => void;
  closeRoleMenu: () => void;
  onDraftKey: (e: ReactKeyboardEvent<HTMLInputElement>, onEnter?: () => void) => void;
  onDraftChange: (value: string) => void;
};

/**
 * The invitation editor shared by the one-item and bulk Share dialogs: addresses as chips, draft
 * parsing and the role menu. Parents keep their own action button, message and result layout.
 */
export function useShareInviteField(disabled = false): ShareInviteFieldState {
  const t = useT();
  const [chips, setChips] = useState<string[]>([]);
  const [draftText, setDraftText] = useState("");
  const [role, setRole] = useState<ShareInviteRole>("viewer");
  const [problemKey, setProblemKey] = useState("");
  const [menu, setMenu] = useState<RoleMenu | null>(null);

  useEffect(() => {
    if (disabled) setMenu(null);
  }, [disabled]);

  function absorb(text: string): { emails: string[]; ok: boolean } {
    const { emails, invalid } = splitAddresses(text);
    const known = new Set(chips.map((email) => email.toLowerCase()));
    const merged = [...chips, ...emails.filter((email) => !known.has(email.toLowerCase()))];
    setChips(merged);
    setDraftText(invalid.join(", "));
    setProblemKey(invalid.length > 0 ? "share.badEmail" : "");
    return { emails: merged, ok: invalid.length === 0 };
  }

  function collect(emptyKey?: string): string[] | null {
    const { emails, ok } = absorb(draftText);
    if (!ok) return null;
    if (emails.length === 0) {
      setProblemKey(emptyKey ?? "");
      return null;
    }
    if (emails.length > MAX_INVITEES) {
      setProblemKey("share.tooMany");
      return null;
    }
    setProblemKey("");
    return emails;
  }

  function clear() {
    setChips([]);
    setDraftText("");
    setProblemKey("");
  }

  function onDraftKey(e: ReactKeyboardEvent<HTMLInputElement>, onEnter?: () => void) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (draftText.trim()) absorb(draftText);
      else if (chips.length > 0) onEnter?.();
    } else if (e.key === "Backspace" && !draftText && chips.length > 0) {
      setChips(chips.slice(0, -1));
    }
  }

  function onDraftChange(value: string) {
    if (/[,;\n]/.test(value) || value.length - draftText.length > 1) absorb(value);
    else setDraftText(value);
  }

  function openRoleMenu(e: ReactMouseEvent<HTMLElement>) {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.right, y: rect.bottom + 4 });
  }

  return {
    role,
    problem: problemKey ? t(problemKey, { max: MAX_INVITEES }) : "",
    menuOpen: !!menu,
    menu,
    chips,
    draftText,
    absorb,
    collect,
    clear,
    removeChip: (email) => setChips(chips.filter((item) => item !== email)),
    setRole,
    openRoleMenu,
    closeRoleMenu: () => setMenu(null),
    onDraftKey,
    onDraftChange,
  };
}

export function ShareInviteField({
  invite,
  disabled,
  onEnter,
}: {
  invite: ShareInviteFieldState;
  disabled: boolean;
  onEnter?: () => void;
}) {
  const t = useT();
  const roleLabel = (role: ShareInviteRole) => (role === "editor" ? t("share.roleEditor") : t("share.roleViewer"));
  return (
    <div className={`sh-field${disabled ? " off" : ""}`} onClick={(e) => e.currentTarget.querySelector("input")?.focus()}>
      {invite.chips.map((email) => (
        <span className="sh-chip" key={email.toLowerCase()}>
          <span className="sh-chiptext">{email}</span>
          <button
            className="sh-chipx"
            disabled={disabled}
            aria-label={t("share.remove")}
            onClick={() => invite.removeChip(email)}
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
        value={invite.draftText}
        placeholder={invite.chips.length ? "" : t("share.emailsPlaceholder")}
        aria-label={t("share.emailsPlaceholder")}
        disabled={disabled}
        onChange={(e) => invite.onDraftChange(e.currentTarget.value)}
        onKeyDown={(e) => invite.onDraftKey(e, onEnter)}
        onBlur={() => {
          if (invite.draftText.trim()) invite.absorb(invite.draftText);
        }}
      />
      <button
        type="button"
        className="sh-rolebtn sh-fieldrole"
        disabled={disabled}
        aria-haspopup="menu"
        onClick={invite.openRoleMenu}
      >
        {roleLabel(invite.role)}
        <ChevronDownIcon size={14} />
      </button>
    </div>
  );
}

/** Kept beside the dialog panel, as the app's other menus are, so a fixed menu is not trapped in the scroll box. */
export function ShareInviteRoleMenu({ invite }: { invite: ShareInviteFieldState }) {
  const t = useT();
  const roleLabel = (role: ShareInviteRole) => (role === "editor" ? t("share.roleEditor") : t("share.roleViewer"));
  return (
    invite.menu && (
      <ContextMenu
        x={invite.menu.x}
        y={invite.menu.y}
        align="end"
        actions={(["viewer", "editor"] as ShareInviteRole[]).map((value) => ({
          key: value,
          label: roleLabel(value),
          checked: invite.role === value,
          onSelect: () => invite.setRole(value),
        }))}
        onClose={invite.closeRoleMenu}
      />
    )
  );
}
