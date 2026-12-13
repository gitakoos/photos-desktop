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

import { lazy, type ReactNode } from "react";
import { slidesFormatOf, type PreviewKind } from "../lib/filePreview";
import type { ZipListing } from "../../../sidecar/proton/zipListing.ts";
import { langOfName } from "../lib/highlight";
import { CodeText } from "./CodeText";

const PdfView = lazy(() => import("./PdfView"));
const DocxView = lazy(() => import("./DocxView"));
const MarkdownView = lazy(() => import("./MarkdownView"));
const OdtView = lazy(() => import("./OdtView"));
const SheetView = lazy(() => import("./SheetView"));
const SlidesView = lazy(() => import("./SlidesView"));
const SvgView = lazy(() => import("./SvgView"));
const ZipView = lazy(() => import("./ZipView"));
const AudioPlayer = lazy(() => import("./AudioPlayer"));
const RtfView = lazy(() => import("./RtfView"));
const IworkView = lazy(() => import("./IworkView"));

/** A file of My files as read for showing, read only. */
export type DocumentShown =
  | { state: "audio" }
  | { state: "zip"; listing: ZipListing }
  | { state: "bytes"; bytes: Uint8Array }
  | { state: "text"; text: string };

/** The view a read file is drawn in, the same in the full viewer and in the side pane. Wrap it in `Suspense` and `PreviewBoundary`. */
export function DocumentBody({
  kind,
  uid,
  name,
  icon,
  shown,
  zoom,
  onFailed,
  onNoPreview,
  zipOpens,
}: {
  kind: PreviewKind;
  uid: string;
  name: string;
  icon: ReactNode;
  shown: DocumentShown;
  zoom: number;
  onFailed: () => void;
  /** The file holds nothing this view can draw, as a Pages file with no picture of its own. */
  onNoPreview: () => void;
  /** A zip's files open and save out of it in this view. */
  zipOpens?: boolean;
}) {
  if (shown.state === "audio") return <AudioPlayer uid={uid} name={name} icon={icon} />;
  if (shown.state === "zip") return <ZipView listing={shown.listing} zoom={zoom} source={zipOpens ? { uid, name } : undefined} />;
  if (shown.state === "text") {
    return (
      <div className="dv-scroll">
        <div className="dv-sheet" style={{ zoom }}>
          {kind === "markdown" ? <MarkdownView source={shown.text} /> : <CodeText text={shown.text} lang={langOfName(name)} />}
        </div>
      </div>
    );
  }
  const bytes = shown.bytes;
  switch (kind) {
    case "svg":
      return <SvgView bytes={bytes} zoom={zoom} onFailed={onFailed} />;
    case "pdf":
      return <PdfView bytes={bytes} zoom={zoom} onFailed={onFailed} />;
    case "odt":
      return <OdtView bytes={bytes} zoom={zoom} onFailed={onFailed} />;
    case "sheet":
      return <SheetView bytes={bytes} name={name} zoom={zoom} onFailed={onFailed} />;
    case "rtf":
      return <RtfView bytes={bytes} zoom={zoom} onFailed={onFailed} />;
    case "iwork":
      return <IworkView bytes={bytes} zoom={zoom} onNoPreview={onNoPreview} />;
    case "slides":
      return <SlidesView bytes={bytes} format={slidesFormatOf(name)} zoom={zoom} onFailed={onFailed} />;
    default:
      return <DocxView bytes={bytes} zoom={zoom} onFailed={onFailed} />;
  }
}
