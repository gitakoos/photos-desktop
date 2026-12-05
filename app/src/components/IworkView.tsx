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

import { useEffect, useState } from "react";
import { parseOffThread } from "../lib/office/parseClient";
import { DocOpening } from "./DocLoading";

/** A Pages, Numbers or Keynote file shown by the picture of its first page it keeps; `onNoPreview` when it keeps none. */
export default function IworkView({ bytes, zoom, onNoPreview }: { bytes: Uint8Array; zoom: number; onNoPreview: () => void }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    let made: string | null = null;
    setUrl(null);
    parseOffThread({ kind: "iwork", bytes }, stop.signal)
      .then((blob) => {
        if (stop.signal.aborted) return;
        if (!blob) return onNoPreview();
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => !stop.signal.aborted && onNoPreview());
    return () => {
      stop.abort();
      if (made) URL.revokeObjectURL(made);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes]);

  if (!url) return <DocOpening />;
  return (
    <div className="dv-scroll">
      <div className="dv-sheet dv-iwork" style={{ zoom }}>
        <img src={url} alt="" draggable={false} />
      </div>
    </div>
  );
}
