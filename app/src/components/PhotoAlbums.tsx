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

import { useEffect, useMemo, useRef, useState } from "react";
import { rpc } from "../lib/rpc";
import { useT } from "../lib/i18n";
import { albumsToAsk, memberAlbums } from "../lib/photoAlbums";
import { useThumbnails } from "../hooks/useThumbnails";
import type { Album } from "../views/Albums";
import { DetailsSection } from "./DetailsSections";
import { PlusIcon, RemoveIcon } from "./icons";

/** The reader's albums, read once per viewer and again only for an album not held yet. */
export function useAlbumList(albumUids: string[] | null): Album[] | null {
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const asked = useRef(new Set<string>());
  const latest = useRef(0);
  const key = albumUids?.join(",") ?? "";

  useEffect(() => {
    if (!albumUids) return;
    const ask = albumsToAsk(albums, albumUids, asked.current);
    if (ask.length === 0) return;
    for (const uid of ask) asked.current.add(uid);
    const n = ++latest.current;
    rpc<Album[]>("getAlbums").then(
      (list) => {
        if (n === latest.current) setAlbums(list);
      },
      () => {
        for (const uid of ask) asked.current.delete(uid);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, albums]);

  return albums;
}

/** The photo's albums in the details: covers that open, a badge that removes, a tile that adds. */
export function PhotoAlbums({
  albumUids,
  albums,
  busy,
  onOpen,
  onRemove,
  onAdd,
}: {
  albumUids: string[];
  /** The reader's albums, null until read. */
  albums: Album[] | null;
  busy: boolean;
  onOpen: (album: Album) => void;
  onRemove: (album: Album) => void;
  onAdd: () => void;
}) {
  const t = useT();
  const entries = useMemo(
    () => (albumUids.length === 0 ? [] : albums ? memberAlbums(albums, albumUids) : null),
    [albums, albumUids],
  );
  const covers = useThumbnails(
    useMemo(() => (entries ?? []).map((a) => a.coverUid).filter((u): u is string => !!u), [entries]),
  );

  return (
    <DetailsSection id="albums" title={t("viewer.albums")}>
      {entries?.length === 0 ? (
        <div className="chips">
          <button className="chip add" onClick={onAdd}>
            <PlusIcon size={14} />
            {t("selection.addToAlbum")}
          </button>
        </div>
      ) : (
        <div className="pa-row">
          {entries === null
            ? albumUids.map((uid) => (
                <div className="pa-tile" key={uid}>
                  <span className="pa-cover" />
                </div>
              ))
            : entries.map((album) => {
                const name = album.name || t("albums.untitled");
                const cover = album.coverUid ? covers[album.coverUid] : null;
                return (
                  <div className="pa-tile" key={album.uid}>
                    <button className="pa-open" onClick={() => onOpen(album)} title={name}>
                      <span className="pa-cover">{cover && <img src={cover} alt="" draggable={false} />}</span>
                      <span className="pa-name">{name}</span>
                    </button>
                    <button
                      className="pa-remove"
                      disabled={busy}
                      onClick={() => onRemove(album)}
                      title={t("selection.removeFromAlbum")}
                      aria-label={t("selection.removeFromAlbum")}
                    >
                      <RemoveIcon size={14} />
                    </button>
                  </div>
                );
              })}
          <button className="pa-add-tile" onClick={onAdd} title={t("selection.addToAlbum")}>
            <span className="pa-add">
              <PlusIcon size={20} />
            </span>
            <span className="pa-name">{t("details.addLabel")}</span>
          </button>
        </div>
      )}
    </DetailsSection>
  );
}
