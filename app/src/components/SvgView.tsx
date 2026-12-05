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

import { useEffect, useMemo, useState } from "react";

/** Below this an SVG is drawn this wide at 100%, so a small icon is not lost on the stage. */
const SMALLEST = 320;
/** The width an SVG that names none is drawn at, at 100%. */
const UNSIZED = 800;

/** An SVG drawn as a picture: an `<img>` never runs its scripts nor loads what it links to. */
export default function SvgView({ bytes, zoom, onFailed }: { bytes: Uint8Array; zoom: number; onFailed: () => void }) {
  const url = useMemo(() => URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/svg+xml" })), [bytes]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const [natural, setNatural] = useState(0);
  const base = natural > 0 ? Math.max(natural, SMALLEST) : UNSIZED;
  return (
    <div className="dv-scroll">
      <div className="dv-svg">
        <img
          src={url}
          alt=""
          draggable={false}
          style={{ width: base * zoom, maxWidth: zoom <= 1 ? "100%" : "none" }}
          onLoad={(e) => setNatural(e.currentTarget.naturalWidth)}
          onError={onFailed}
        />
      </div>
    </div>
  );
}
