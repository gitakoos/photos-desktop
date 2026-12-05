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

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ContextMenu, type MenuAction } from "./ContextMenu";
import { TooltipLayer } from "./Tooltip";
import {
  ChevronDownIcon,
  CloseIcon,
  ContentCopyIcon,
  DownloadIcon,
  FileTypeIcon,
  FolderIcon,
  InfoIcon,
  MoreHorizIcon,
  OfflinePinIcon,
  PencilIcon,
  PlayArrowIcon,
  ShareIcon,
  SwapHorizIcon,
  TrashIcon,
} from "./icons";
import { fileIconOf, fileTypeLabel, hasPicture, mediaTypeShown } from "../lib/filePreview";
import { isVideoEntry, ROLE_LABELS, type MyFilesEntry } from "../lib/myFiles";
import { formatBytes, formatDate } from "../lib/format";
import { useT, type TFunc } from "../lib/i18n";
import { useActionFit } from "../hooks/useActionFit";
import { myFilesApi } from "../lib/myFilesApi";
import { authorShown, signatureState, type NodeDetails } from "../lib/nodeDetails";
import { AdvancedRows, SignatureBanner } from "./NodeDetailsParts";
import "../styles/Confirm.css";
import "../styles/AlbumDialogs.css";
import "../styles/MyFiles.css";
import "../styles/MyFilesPanes.css";

type Tn = (key: string, n: number, vars?: Record<string, string | number>) => string;

/** What can be done with the item from the pane; a button shows only for the ones given. */
export type DetailsActions = {
  onOpen?: () => void;
  onDownload?: () => void;
  onRename?: () => void;
  onMove?: () => void;
  onCopy?: () => void;
  onTrash?: () => void;
  onShare?: () => void;
  /** Keeps the item on this computer, or lets it go when it already is. */
  onOffline?: () => void;
};

/** The details last read of each item, so the pane shows them at once when it comes back to one. */
const detailsSeen = new Map<string, NodeDetails>();
/** A folder's item count last shown, held while it is counted again. */
const countsSeen = new Map<string, number>();
const SEEN_MAX = 300;

function remember<T>(seen: Map<string, T>, uid: string, value: T): void {
  seen.delete(uid);
  seen.set(uid, value);
  if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
}

/**
 * What Drive proves about the item: the last read at once, then read again in the background
 * and swapped in only when it changed. Null until the first read, or when none can be made.
 */
function useNodeDetails(uid: string | undefined, offline: boolean): NodeDetails | null {
  const [details, setDetails] = useState<NodeDetails | null>(() => (uid ? (detailsSeen.get(uid) ?? null) : null));
  const shown = details && details.uid === uid ? details : uid ? (detailsSeen.get(uid) ?? null) : null;
  useEffect(() => {
    if (!uid) return;
    const kept = detailsSeen.get(uid) ?? null;
    setDetails((d) => (d?.uid === uid ? d : kept));
    if (offline) return;
    const stop = new AbortController();
    myFilesApi
      .details(uid, stop.signal)
      .then((d) => {
        if (stop.signal.aborted || d.uid !== uid) return;
        const before = detailsSeen.get(uid);
        remember(detailsSeen, uid, d);
        if (!before || JSON.stringify(before) !== JSON.stringify(d)) setDetails(d);
      })
      .catch(() => {});
    return () => stop.abort();
  }, [uid, offline]);
  return shown;
}

/** Whether the advanced details were left open, kept for the session so the next item opens the same way. */
let advancedWasOpen = false;

/** Keeps a key on a control of the pane from also reaching the page's own keys behind it. */
const keepKeys = (e: ReactKeyboardEvent) => {
  if (e.key === "Enter" || e.key === " " || e.key === "Delete" || e.key === "Backspace" || e.key === "F2") e.stopPropagation();
};

/**
 * The one item selected in My files, at the side of the list: a bigger picture of it, what it
 * is, where it is, its versions, and what can be done with it.
 */
export function MyFilesDetailsPane({
  t,
  tn,
  entry,
  loading = false,
  thumb,
  location,
  itemCount,
  folderSize,
  versions,
  actions,
  busy = false,
  offline = false,
  bare = false,
  onClose,
}: {
  t: TFunc;
  tn: Tn;
  /** The item shown; null while the pane waits for one. */
  entry: MyFilesEntry | null;
  /** The item's facts are still being read: placeholders stand in for them. */
  loading?: boolean;
  /** The picture of a photo or video as the grid has it: a URL, null when it has none, undefined while it is asked for. */
  thumb?: string | null;
  /** The folders the item is in, from the top of My files, as words. */
  location?: string;
  /** For a folder, how many items it holds, once known. */
  itemCount?: number;
  /** For a folder, the size of everything in it, once known. */
  folderSize?: number;
  /** The file's version history, drawn by the caller (`VersionList`); left out for a folder. */
  versions?: ReactNode;
  actions: DetailsActions;
  /** A change is under way: the actions wait. */
  busy?: boolean;
  /** Open with Proton out of reach: what needs it is turned off. */
  offline?: boolean;
  /** Sits under a preview in a pane that has its own head, close and actions: only the facts and versions show. */
  bare?: boolean;
  onClose: () => void;
}) {
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpenState] = useState(advancedWasOpen);
  const setAdvancedOpen = (open: boolean) => {
    advancedWasOpen = open;
    setAdvancedOpenState(open);
  };
  const unavailable = t("offlineMode.unavailable");
  const root = useRef<HTMLElement>(null);
  const isFolder = entry?.kind === "folder";
  const pending = loading || entry === null;
  const details = useNodeDetails(entry?.uid, offline);
  if (entry && itemCount !== undefined) remember(countsSeen, entry.uid, itemCount);
  const count = itemCount ?? (entry ? countsSeen.get(entry.uid) : undefined);
  /** The details may still come: rows that wait for them hold their place. */
  const awaiting = !details && !offline;

  const picture = () => {
    if (pending) return <span className="g-skel mfp-skelpic" />;
    if (isFolder) return <EntryIcon entry={entry} size={72} />;
    if (hasPicture(entry) && thumb) {
      return (
        <>
          <img src={thumb} alt="" draggable={false} />
          {isVideoEntry(entry) && (
            <span className="mf-video mfp-play" aria-hidden>
              <PlayArrowIcon size={18} />
            </span>
          )}
        </>
      );
    }
    if (hasPicture(entry) && thumb === undefined) return <span className="g-skel mfp-skelpic" />;
    return <EntryIcon entry={entry} size={72} />;
  };

  const fact = (label: string, value: ReactNode) => (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
  const factNode = (label: ReactNode, value: ReactNode) => (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
  const skelFact = (label: string, short = false) => fact(label, <span className={`g-skel mfp-skelline${short ? " short" : ""}`} />);

  const facts = () => {
    if (pending) {
      return (
        <dl className="mfp-facts" aria-hidden>
          {skelFact(t("myFilesPanes.type"), true)}
          {skelFact(t("myFilesPanes.size"), true)}
          {skelFact(t("myFilesPanes.modified"))}
          {skelFact(t("myFilesPanes.location"))}
        </dl>
      );
    }
    const yesNo = (v: boolean) => t(v ? "nodeDetails.yes" : "nodeDetails.no");
    // A row waiting for the details keeps its line empty, so nothing moves when they arrive.
    const later = (value: ReactNode | undefined): ReactNode => value ?? (awaiting ? "\u00a0" : "\u2014");
    const sizeLabel = (
      <>
        {t("myFilesPanes.size")}
        <span className="nd-tip" data-tip={t("nodeDetails.sizeTip")} aria-label={t("nodeDetails.sizeTip")}>
          <InfoIcon size={13} />
        </span>
      </>
    );
    const modifiedMs = details?.claimedModificationTime ?? entry.modifiedMs;
    const createdBy = details ? authorShown(details.keyAuthor) : null;
    const mediaType = mediaTypeShown({ name: entry.name, mediaType: details?.mediaType ?? entry.mediaType });
    const sized = (n: number | undefined) => (n === undefined ? undefined : formatBytes(n));
    const withDetails = details || awaiting;
    return (
      <>
        <SignatureBanner t={t} state={details && signatureState(details, isFolder)} folder={isFolder} holdPlace={awaiting} />
        <dl className="mfp-facts">
          {fact(t("myFilesPanes.type"), isFolder ? t("myFilesView.folder") : fileTypeLabel(entry, t))}
          {!isFolder && fact(t("nodeDetails.mediaType"), mediaType ?? (details ? t("nodeDetails.mediaTypeUnknown") : later(undefined)))}
          {isFolder &&
            fact(
              t("myFilesPanes.contains"),
              count === undefined ? <span className="g-skel mfp-skelline short" /> : tn("myFilesView.selectedCount", count),
            )}
          {!isFolder &&
            (withDetails
              ? factNode(sizeLabel, later(sized(details?.storageSize)))
              : fact(t("myFilesPanes.size"), formatBytes(entry.size ?? null)))}
          {!isFolder && withDetails && fact(t("nodeDetails.originalSize"), later(sized(details?.claimedSize)))}
          {isFolder && folderSize !== undefined && fact(t("myFilesPanes.size"), formatBytes(folderSize))}
          {(!isFolder || modifiedMs !== undefined) && fact(t("myFilesPanes.modified"), modifiedMs !== undefined ? formatDate(modifiedMs) : "\u2014")}
          {withDetails && fact(t("nodeDetails.uploaded"), later(details && details.creationTime > 0 ? formatDate(details.creationTime) : undefined))}
          {withDetails && fact(t("nodeDetails.createdBy"), later(createdBy ?? undefined))}
          {location !== undefined && fact(t("myFilesPanes.location"), location || t("myFilesView.title"))}
          {withDetails && fact(t("viewer.shared"), later(details ? yesNo(details.isShared) : undefined))}
          {entry.sharedBy && fact(t("myFilesShared.sharedBy"), entry.sharedBy)}
          {entry.role && fact(t("myFilesShared.access"), t(ROLE_LABELS[entry.role]))}
        </dl>
      </>
    );
  };

  const button = (label: string, icon: ReactNode, run: (() => void) | undefined, opts: { danger?: boolean; needsOnline?: boolean } = {}) =>
    run && (
      <button
        key={label}
        className={`mfp-act${opts.danger ? " danger" : ""}`}
        data-tip={label}
        title={opts.needsOnline !== false && offline ? unavailable : undefined}
        aria-label={label}
        disabled={busy || pending || (opts.needsOnline !== false && offline)}
        onClick={run}
        onKeyDown={keepKeys}
      >
        {icon}
      </button>
    );

  const offlineLabel = t(entry?.offline ? "myFilesView.offlineRemove" : "myFilesView.offlineAdd");

  return (
    <aside
      ref={root}
      className="mfp-details"
      aria-label={entry?.name ?? t("myFilesPanes.details")}
      aria-busy={pending}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
    >
      <TooltipLayer within={root} />
      {!bare && (
        <div className="mfp-head">
          <h3 className="mfp-title">{t("myFilesPanes.details")}</h3>
          <button className="ad-close" data-tip={t("common.close")} aria-label={t("common.close")} onClick={onClose} onKeyDown={keepKeys}>
            <CloseIcon size={18} />
          </button>
        </div>
      )}

      {!bare && (
        <>
      <div className={`mfp-preview${!pending && entry && hasPicture(entry) && thumb ? " pic" : ""}`}>{picture()}</div>

      {pending ? (
        <p className="mfp-name" aria-hidden>
          <span className="g-skel mfp-skelline" />
        </p>
      ) : (
        <p className="mfp-name">{entry.name}</p>
      )}

      {actions.onOpen && (
        <button className="cf-btn primary mfp-open" disabled={busy || pending} onClick={actions.onOpen} onKeyDown={keepKeys}>
          {t("myFilesView.open")}
        </button>
      )}
      <div className="mfp-acts" role="toolbar" aria-label={t("myFilesPanes.actions")}>
        {button(t("share.title"), <ShareIcon size={18} />, actions.onShare)}
        {button(t("selection.download"), <DownloadIcon size={18} />, actions.onDownload)}
        {button(t("myFilesView.rename"), <PencilIcon size={18} />, actions.onRename)}
        {button(t("myFilesPanes.moveTo"), <SwapHorizIcon size={18} />, actions.onMove)}
        {button(t("myFilesPanes.copyTo"), <ContentCopyIcon size={18} />, actions.onCopy)}
        {button(offlineLabel, <OfflinePinIcon size={18} filled={!!entry?.offline} />, actions.onOffline, {
          needsOnline: !entry?.offline,
        })}
        {button(t("selection.trash"), <TrashIcon size={18} />, actions.onTrash, { danger: true })}
      </div>
        </>
      )}

      <section className="mfp-sec">{facts()}</section>

      {!pending && details && (
        <section className="mfp-sec">
          <button
            className={`mfp-sech mfp-expand${advancedOpen ? " open" : ""}`}
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen(!advancedOpen)}
            onKeyDown={keepKeys}
          >
            <span>{t("nodeDetails.advanced")}</span>
            <ChevronDownIcon size={16} />
          </button>
          {advancedOpen && (
            <dl className="mfp-facts" onKeyDown={keepKeys}>
              <AdvancedRows
                t={t}
                item={{ name: entry?.name ?? details.name, folder: isFolder }}
                facts={isFolder ? { uid: details.uid, imported: details.imported } : details}
                save={(path, sensitive) => myFilesApi.saveDetails(details.uid, path, sensitive)}
              />
            </dl>
          )}
        </section>
      )}

      {!isFolder && versions && (
        <section className="mfp-sec">
          <button
            className={`mfp-sech mfp-expand${versionsOpen ? " open" : ""}`}
            aria-expanded={versionsOpen}
            onClick={() => setVersionsOpen((o) => !o)}
            onKeyDown={keepKeys}
          >
            <span>{t("versions.title")}</span>
            <ChevronDownIcon size={16} />
          </button>
          {versionsOpen && versions}
        </section>
      )}
    </aside>
  );
}

/** A folder's or file's icon in place of a picture. */
export function EntryIcon({ entry, size }: { entry: MyFilesEntry; size: number }) {
  return entry.kind === "folder" ? (
    <span className="mfv-ico folder">
      <FolderIcon size={size} />
    </span>
  ) : (
    <span className={`mfv-ico ${fileIconOf(entry)}`}>
      <FileTypeIcon kind={fileIconOf(entry)} size={size} />
    </span>
  );
}

/** One action in the pane's head; with a reason it shows, turned off, for as long as that reason holds. */
export type PaneAction = { key: string; label: string; icon: ReactNode; onSelect: () => void; danger?: boolean; reason?: string };

/** The pane's actions as small icon buttons in its head, named by the tooltip; the ones that do not fit go into a More menu. */
export function PaneActionBar({ actions, busy = false }: { actions: PaneAction[]; busy?: boolean }) {
  const t = useT();
  const bar = useRef<HTMLSpanElement>(null);
  const head = useRef<HTMLElement | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    head.current = bar.current?.parentElement ?? null;
  }, []);
  const fit = useActionFit(bar, actions.map((a) => a.key + (a.reason ? "!" : "")).join(","), actions.length, {
    labels: false,
    watch: head,
    measureOn: [busy],
    least: 0,
  });
  const shown = actions.slice(0, fit.shown);
  const hidden: MenuAction[] = actions.slice(fit.shown).map((a) => ({
    key: a.key,
    label: a.label,
    icon: a.icon,
    danger: a.danger,
    disabled: busy || !!a.reason,
    reason: a.reason,
    onSelect: a.onSelect,
  }));
  return (
    <>
    <span className="mfp-hacts" role="toolbar" ref={bar}>
      {shown.map((a) => (
        <button
          key={a.key}
          className={`ad-close mfp-hact${a.danger ? " danger" : ""}`}
          data-tip={a.reason ?? a.label}
          title={a.reason}
          aria-label={a.label}
          disabled={busy || !!a.reason}
          onClick={a.onSelect}
          onKeyDown={keepKeys}
        >
          {a.icon}
        </button>
      ))}
      {hidden.length > 0 && (
        <button
          ref={more}
          className="ad-close mfp-hact"
          data-tip={t("selection.more")}
          aria-label={t("selection.more")}
          disabled={busy}
          onClick={() => {
            const r = more.current?.getBoundingClientRect();
            if (r) setMenuAt({ x: r.right, y: r.bottom + 6 });
          }}
          onKeyDown={keepKeys}
        >
          <MoreHorizIcon size={18} />
        </button>
      )}
    </span>
    {menuAt &&
      createPortal(
        <div onKeyDown={(e) => e.stopPropagation()}>
          <ContextMenu x={menuAt.x} y={menuAt.y} align="end" actions={hidden} onClose={() => setMenuAt(null)} />
        </div>,
        document.body,
      )}
    </>
  );
}
