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

import { FileTypeIcon, FolderIcon } from "./icons";
import { fileIconOf } from "../lib/filePreview";
import { formatBytes, formatDate } from "../lib/format";
import { useT } from "../lib/i18n";
import type { ZipListing } from "../../../sidecar/proton/zipListing.ts";

/** The entries of a zip as its directory lists them: read only, nothing in it is opened. */
export default function ZipView({ listing, zoom }: { listing: ZipListing; zoom: number }) {
  const t = useT();
  return (
    <div className="dv-scroll">
      <div className="dv-zip" style={{ zoom }}>
        {listing.truncated && (
          <div className="dv-zip-note">{t("myFilesView.zipTruncated", { shown: listing.entries.length, total: listing.total })}</div>
        )}
        {listing.entries.length === 0 ? (
          <div className="dv-zip-note">{t("myFilesView.zipEmpty")}</div>
        ) : (
          <table className="dv-zip-table">
            <thead>
              <tr>
                <th>{t("viewer.name")}</th>
                <th className="num">{t("viewer.size")}</th>
                <th>{t("viewer.modified")}</th>
              </tr>
            </thead>
            <tbody>
              {listing.entries.map((entry, i) => {
                const icon = fileIconOf({ name: entry.path.replace(/\/$/, "") });
                return (
                  <tr key={i}>
                    <td className="path" title={entry.path}>
                      <span className={`mfv-ico ${entry.folder ? "folder" : icon}`}>
                        {entry.folder ? <FolderIcon size={16} /> : <FileTypeIcon kind={icon} size={16} />}
                      </span>
                      <span>{entry.path}</span>
                    </td>
                    <td className="num">{entry.folder ? "" : formatBytes(entry.size)}</td>
                    <td>{formatDate(entry.modifiedMs)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
