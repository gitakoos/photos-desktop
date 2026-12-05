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

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { ContextMenu, type MenuAction } from "../components/ContextMenu";
import { EntryGrid, type LibraryEntry } from "../components/Library";
import { LocalPasswordForm, useLocalLockKind } from "../components/LocalPassword";
import type { MetaKind } from "../components/MetaEditPanel";
import { PhotoGrid } from "../components/PhotoGrid";
import { VirtualSections } from "../components/VirtualSections";
import {
  CalendarIcon,
  DownloadIcon,
  HeartIcon,
  LockIcon,
  OfflinePinIcon,
  OpenInNewIcon,
  PencilIcon,
  PlaceIcon,
  PrivacyTipIcon,
  TextIcon,
  TrashIcon,
  VisibilityIcon,
} from "../components/icons";
import { Marquee, SelectionBar, type useSelection } from "../hooks/useSelection";
import { contextTarget } from "../lib/contextTarget";
import { photoRowsFor } from "../lib/hiddenActions";
import { hiddenEmptyState } from "../lib/hiddenPage";
import { photoMenu } from "../lib/photoMenu";
import { monthSections } from "../lib/scrollPills";
import { TAG } from "../lib/tags";
import { useThumbnails } from "../hooks/useThumbnails";
import { useT, useTn } from "../lib/i18n";
import { hasOsLock, isMac } from "../lib/platform";
import type { Album } from "./Albums";
import "../styles/Hidden.css";

/** Whether the page is open: behind Windows Hello, or open without it where Hello is not set up. */
export type HiddenAccess = "locked" | "verified" | "unprotected";

type Verification = "verified" | "canceled" | "failed" | "unavailable";

/**
 * Hidden, as on the phone: the photos and albums hidden from everywhere else, behind the lock
 * this Windows account signs in with. Where Windows Hello is not set up it opens all the same,
 * and says it is not protected, as the phone does on a device without a lock. On Linux, where no
 * app can ask for the person's own sign-in, it asks for the local lock's password (`LocalPassword`).
 */
export function Hidden({
  access,
  onAccess,
  photos,
  byName = false,
  albums,
  cellSize,
  cardSize,
  onOpenPhoto,
  onOpenAlbum,
  onUnhidePhotos,
  onUnhideAlbum,
  onEditDate,
  onEditPlace,
  onEditMeta,
  onFavorite,
  onRename,
  onDownload,
  offline,
  onOffline,
  onTrash,
  busy,
  filterActive = false,
  sel,
}: {
  access: HiddenAccess;
  onAccess: (access: HiddenAccess) => void;
  /** The photos hidden on their own, newest first. */
  photos: { uid: string; tags?: number[]; captureTime: number }[];
  /** Whether `photos` is in name order rather than by date: then it has no months. */
  byName?: boolean;
  albums: Album[];
  cellSize: number;
  cardSize: number;
  onOpenPhoto: (uid: string) => void;
  onOpenAlbum: (album: Album) => void;
  onUnhidePhotos: (uids: string[]) => void;
  onUnhideAlbum: (album: Album) => void;
  /** Opens the date editor for these photos. */
  onEditDate?: (uids: string[]) => void;
  onEditPlace?: (uids: string[]) => void;
  onEditMeta?: (uids: string[], kind: MetaKind) => void;
  onFavorite?: (uids: string[], favorite: boolean) => void;
  onRename?: (uid: string) => void;
  onDownload?: (uids: string[]) => void;
  /** The photos the app keeps its own copy of, and keeping or dropping that copy. */
  offline?: ReadonlySet<string>;
  onOffline?: (uids: string[], keep: boolean) => void;
  /** Asks before moving these photos to the trash. */
  onTrash?: (uids: string[]) => void;
  /** True while one of the actions above is still working. */
  busy?: boolean;
  /** Whether the timeline's filter narrows `photos`. */
  filterActive?: boolean;
  /** The page's selection, bound to the scroll area as the timeline's is, so a band can start anywhere on it. */
  sel: ReturnType<typeof useSelection>;
}) {
  const t = useT();
  const tn = useTn();
  const [asking, setAsking] = useState(false);
  const { selected, setSelected } = sel;
  const [menu, setMenu] = useState<{ x: number; y: number; album?: Album; uid?: string } | null>(null);
  const asked = useRef(false);

  // Linux has no Windows Hello or Touch ID: the page asks for the local lock's password instead.
  const [lockKind] = useLocalLockKind();

  async function unlock() {
    if (asking || !hasOsLock) return;
    setAsking(true);
    try {
      const answer = await invoke<Verification>("hello_verify", { message: t(isMac ? "hidden.helloPromptMac" : "hidden.helloPrompt") });
      if (answer === "verified") onAccess("verified");
      else if (answer === "unavailable") onAccess("unprotected");
    } catch {
      /* stays locked; the button asks again */
    } finally {
      setAsking(false);
    }
  }

  // The prompt comes up by itself on arriving, as on the phone.
  useEffect(() => {
    if (access !== "locked" || asked.current) return;
    asked.current = true;
    void unlock();
    // Once per arrival; `unlock` reads the current state when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [access]);

  const thumbs = useThumbnails(useMemo(() => (access === "locked" ? [] : photos.map((p) => p.uid)), [photos, access]));
  const entries: LibraryEntry[] = useMemo(
    () => albums.map((a) => ({ name: a.name || t("albums.untitled"), uids: [], count: a.photoCount, cover: a.coverUid, box: null, key: a.uid })),
    [albums, t],
  );

  const sections = useMemo(
    () => (byName ? [{ key: "name", items: photos }] : monthSections(photos, (p) => p.captureTime)),
    [photos, byName],
  );

  if (access === "locked") {
    return (
      <div className="hd-lock">
        <span className="hd-lockmark" aria-hidden>
          <LockIcon size={30} />
        </span>
        <h2 className="hd-locktitle">{t("hidden.title")}</h2>
        {hasOsLock ? (
          <>
            <p className="hd-locktext">{t("hidden.authPrompt")}</p>
            <button className="hd-unlock" onClick={() => void unlock()} disabled={asking}>
              {t("hidden.unlock")}
            </button>
          </>
        ) : (
          lockKind && <LocalPasswordForm kind={lockKind} onDone={() => onAccess("verified")} />
        )}
      </div>
    );
  }

  // A photo trashed or shown again leaves the page, and so leaves the selection.
  const shownUids = new Set(photos.map((p) => p.uid));
  const selection = [...selected].filter((uid) => shownUids.has(uid));
  const allOffline = !!offline && selection.length > 0 && selection.every((uid) => offline.has(uid));
  const clearAfter = (act: (uids: string[]) => void) => () => {
    act(selection);
    setSelected(new Set());
  };

  const photoActions = (uid: string): MenuAction[] => {
    const target = contextTarget(new Set(selection), uid);
    const one = target.uids.length === 1;
    const favorite = !!photos.find((p) => p.uid === uid)?.tags?.includes(TAG.Favorite);
    const keptOffline = !!offline?.has(uid);
    const thenSettle = (act: (uids: string[]) => void) => () => {
      act(target.uids);
      if (target.fromSelection) setSelected(new Set());
    };
    return photoMenu<MenuAction>(
      photoRowsFor<MenuAction>(true, {
        open: one && { key: "open", label: t("selection.open"), icon: <OpenInNewIcon />, onSelect: () => onOpenPhoto(uid) },
        favorite: onFavorite && {
          key: "favorite",
          label: t(favorite ? "selection.unfavorite" : "selection.favorite"),
          icon: <HeartIcon filled={favorite} />,
          onSelect: () => onFavorite(target.uids, !favorite),
        },
        editDate: onEditDate && { key: "editDate", label: t("selection.editDate"), icon: <CalendarIcon />, onSelect: thenSettle(onEditDate) },
        editPlace: onEditPlace && { key: "editPlace", label: t("selection.editPlace"), icon: <PlaceIcon />, onSelect: thenSettle(onEditPlace) },
        editText: onEditMeta && {
          key: "editText",
          label: t("metaEdit.menuText"),
          icon: <TextIcon />,
          onSelect: thenSettle((uids) => onEditMeta(uids, "text")),
        },
        stripMeta: onEditMeta && {
          key: "stripMeta",
          label: t("metaEdit.menuStrip"),
          icon: <PrivacyTipIcon />,
          onSelect: thenSettle((uids) => onEditMeta(uids, "strip")),
        },
        rename: one && onRename && { key: "rename", label: t("selection.rename"), icon: <PencilIcon />, onSelect: () => onRename(uid) },
        offline: onOffline && {
          key: "offline",
          label: t(keptOffline ? "selection.offlineRemove" : "selection.offlineAdd"),
          icon: <OfflinePinIcon />,
          onSelect: () => onOffline(target.uids, !keptOffline),
        },
        download: onDownload && { key: "download", label: t("selection.download"), icon: <DownloadIcon />, onSelect: () => onDownload(target.uids) },
        unhide: {
          key: "unhide",
          label: t("selection.unhide"),
          icon: <VisibilityIcon />,
          onSelect: thenSettle(onUnhidePhotos),
        },
        trash: onTrash && { key: "trash", label: t("selection.trash"), icon: <TrashIcon />, danger: true, onSelect: () => onTrash(target.uids) },
      }),
    );
  };

  const empty = hiddenEmptyState(photos.length, albums.length, filterActive);


  return (
    <div className="hd-page">
      {access === "unprotected" && <p className="hd-note">{t(isMac ? "hidden.noHelloMac" : "hidden.noHello")}</p>}

      {empty === "noMatches" ? (
        <div className="g-empty">
          <p className="g-empty-title">{t("photos.noMatches")}</p>
        </div>
      ) : empty === "nothingHidden" ? (
        <div className="g-empty">
          <p className="g-empty-title">{t("hidden.emptyTitle")}</p>
          <p className="g-empty-sub">{t("hidden.emptySub")}</p>
        </div>
      ) : (
        <>
          {albums.length > 0 && (
            <section className="hd-section">
              <h3 className="hd-head">{t("hidden.albums")}</h3>
              <EntryGrid
                entries={entries}
                cardSize={cardSize}
                onOpen={(entry) => {
                  const album = albums.find((a) => a.uid === entry.key);
                  if (album) onOpenAlbum(album);
                }}
                onContext={(entry, e) => {
                  const album = albums.find((a) => a.uid === entry.key);
                  if (album) setMenu({ x: e.clientX, y: e.clientY, album });
                }}
              />
            </section>
          )}
          {photos.length > 0 && (
            <section className="hd-section">
              <h3 className="hd-head">{t("hidden.photos")}</h3>
              <VirtualSections
                sections={sections}
                cellSize={cellSize}
                pills={{ label: byName ? undefined : (s) => s.key, toTop: selection.length === 0 }}
                header={
                  byName
                    ? undefined
                    : (s) => (
                        <div className="g-monthhdr">
                          <span className="g-monthtitle">{s.key}</span>
                          <span className="g-monthcount">{tn("common.photoCount", s.items.length)}</span>
                        </div>
                      )
                }
                grid={(_, items) => (
                  <PhotoGrid
                    items={items}
                    thumbs={thumbs}
                    cellSize={cellSize}
                    selected={selected}
                    outlined={menu?.uid ? contextTarget(selected, menu.uid).outlined : null}
                    onToggle={sel.toggle}
                    onOpen={(uid, e) => {
                      if (sel.wasDragging()) return;
                      if (selection.length > 0 || e.shiftKey || e.ctrlKey || e.metaKey) sel.toggle(uid, e);
                      else onOpenPhoto(uid);
                    }}
                    onContext={(uid, e) => setMenu({ x: e.clientX, y: e.clientY, uid })}
                  />
                )}
              />
            </section>
          )}
        </>
      )}

      <Marquee rect={sel.marquee} />
      <SelectionBar
        count={selection.length}
        busy={busy}
        onCancel={() => setSelected(new Set())}
        onUnhide={clearAfter(onUnhidePhotos)}
        onEditDate={onEditDate && clearAfter(onEditDate)}
        onEditPlace={onEditPlace && clearAfter(onEditPlace)}
        onDownload={onDownload && (() => onDownload(selection))}
        onOfflineAdd={onOffline && !allOffline ? () => onOffline(selection, true) : undefined}
        onOfflineRemove={onOffline && allOffline ? () => onOffline(selection, false) : undefined}
        onTrash={onTrash && (() => onTrash(selection))}
      />

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          actions={
            menu.album
              ? [
                  {
                    key: "unhide",
                    label: t("hidden.unhideAlbum"),
                    icon: <VisibilityIcon />,
                    onSelect: () => onUnhideAlbum(menu.album!),
                  },
                ]
              : menu.uid
                ? photoActions(menu.uid)
                : []
          }
        />
      )}
    </div>
  );
}
