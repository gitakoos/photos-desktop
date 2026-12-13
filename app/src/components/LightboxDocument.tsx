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

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ViewerShell, type ViewerItem, type ViewerList, type ViewerStage } from "./ViewerShell";
import { ContextMenu, type MenuAction } from "./ContextMenu";
import { Confirm } from "./Confirm";
import { DetailsSection } from "./DetailsSections";
import { ArrowBackIcon, CheckIcon, DownloadIcon, FileTypeIcon, PencilIcon, SpinnerIcon, TrashIcon } from "./icons";
import { myFilesApi, type FileContent, type FileVersion } from "../lib/myFilesApi";
import { VersionList } from "./VersionHistory";
import { PreviewBoundary } from "./PreviewBoundary";
import { DocumentBody } from "./DocumentBody";
import { DocLoading, DocOpenContext, DocOpening, type DocStep } from "./DocLoading";
import { finished, nextProgress, type Progress } from "../lib/progress";
import { errorKey, itemRights, type MyFilesEntry } from "../lib/myFiles";
import {
  contentKindOf,
  decodeText,
  editable,
  encodeText,
  fileIconOf,
  fileTypeLabel,
  opensInBrowser,
  fromBase64,
  previewKindOf,
  readsWhole,
  toBase64,
  tooLarge,
  type DecodedText,
} from "../lib/filePreview";
import { formatBytes, formatDate } from "../lib/format";
import type { ZipListing } from "../../../sidecar/proton/zipListing.ts";
import { useT, useTn } from "../lib/i18n";
import "../styles/Editor.css";
import "../styles/DocumentViewer.css";

const MarkdownEditor = lazy(() => import("./MarkdownEditor"));

/** The viewer over the documents of a My files folder, and what can be done with them there. */
export type DocumentSource = {
  /** The files of the folder that are not photos or videos, in the order the page shows them. */
  items: MyFilesEntry[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onDownload: (entry: MyFilesEntry) => void;
  /** Rejects with the refusal, so the name being typed stays. */
  onRename: (entry: MyFilesEntry, name: string) => Promise<void>;
  /** Whether it went to the Drive trash. */
  onTrash: (entry: MyFilesEntry) => Promise<boolean>;
  /** An older version shown in place of the current one, read only; null for the current one. */
  version?: FileVersion | null;
  onVersion: (entry: MyFilesEntry, version: FileVersion | null) => void;
  /** An older version was made the current one. */
  onRestored: (entry: MyFilesEntry, revisionUid: string) => void;
  /** A text was saved as the file's next revision. */
  onSaved: (entry: MyFilesEntry, saved: { revisionUid: string; size: number; modifiedMs: number }) => void;
  /** The pictures of the files by uid, as the folder's tiles show them. */
};

type Loaded =
  | { uid: string; state: "loading"; at: DocStep }
  | { uid: string; state: "failed"; key: string }
  | { uid: string; state: "none"; head?: Uint8Array }
  | { uid: string; state: "text"; decoded: DecodedText; revisionUid: string }
  | { uid: string; state: "bytes"; bytes: Uint8Array }
  | { uid: string; state: "audio" }
  | { uid: string; state: "zip"; listing: ZipListing };

/** How long a read runs before its progress is shown, so a quick one never flashes it. */
const LOADING_DELAY_MS = 250;
/** Once shown, how long the progress stays at least, so it never blinks. */
const LOADING_MIN_MS = 300;
/** How long the full bar is seen before the file takes its place. */
const LOADING_FULL_MS = 120;

/** How much of what this viewer read it holds on to; the first read go first. */
const READ_KEPT_BYTES = 48 * 1024 * 1024;

function remember(kept: Map<string, FileContent>, uid: string, content: FileContent): void {
  kept.delete(uid);
  kept.set(uid, content);
  let total = 0;
  for (const c of kept.values()) total += c.base64.length;
  for (const [key, c] of kept) {
    if (total <= READ_KEPT_BYTES || key === uid) break;
    kept.delete(key);
    total -= c.base64.length;
  }
}

/** A file of My files that is not a photo or video: drawn if it can be, edited if it is a text. */
export function LightboxDocument({ source }: { source: DocumentSource }) {
  const t = useT();
  const tn = useTn();
  const { items, index, onIndex, onClose } = source;
  const entry = items[index];
  const uid = entry?.uid ?? "";
  const kind = entry ? previewKindOf(entry) : null;

  const [loaded, setLoaded] = useState<Loaded>({ uid: "", state: "loading", at: { step: "download", done: 0, total: 0 } });
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  /** What waits on the answer to "discard your changes?". */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const suppressCloseUntil = useRef(0);
  /** How far the document is zoomed: 1 fits a PDF's width, and is a text's own size. */
  const [zoom, setZoom] = useState(1);
  const version = source.version ?? null;
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!note) return;
    const gone = setTimeout(() => setNote(""), 4000);
    return () => clearTimeout(gone);
  }, [note]);

  /** The files read in this viewer, by uid, so going back to one reads nothing again. */
  const read = useRef(new Map<string, FileContent>());
  /** Revisions Drive named newer than the listing's, by uid. */
  const fresher = useRef(new Map<string, string>());
  /** The reads under way, by file and revision: the open and the read-ahead share one. */
  const inflight = useRef(new Map<string, { promise: Promise<FileContent>; listeners: Set<(p: Progress) => void> }>());
  /** What the stage last showed of a file, kept up while the next one comes in. */
  const lastStage = useRef<ViewerStage | null>(null);

  const revisionFor = (target: MyFilesEntry) => fresher.current.get(target.uid) ?? target.revisionUid;

  /** Kept bytes shown before Drive was asked: a newer revision there reads the file again. */
  const checkKept = async (content: FileContent) => {
    content.checked = true;
    const shownUid = uid;
    const current = await myFilesApi.revision(shownUid).catch(() => null);
    if (!current || current === content.revisionUid) return;
    fresher.current.set(shownUid, current);
    read.current.delete(shownUid);
    setAttempt((n) => n + 1);
  };

  /** One read per file and revision at a time; it runs to the end and lands in `read` whoever still waits. */
  const readOnce = (target: MyFilesEntry, k: "text" | "document", listen?: (p: Progress) => void) => {
    const known = revisionFor(target);
    const key = `${target.uid}@${known ?? ""}`;
    let job = inflight.current.get(key);
    if (!job) {
      const listeners = new Set<(p: Progress) => void>();
      const promise = myFilesApi
        .content(target.uid, k, known, (p) => listeners.forEach((l) => l(p)))
        .then((content) => {
          remember(read.current, target.uid, content);
          return content;
        })
        .finally(() => inflight.current.delete(key));
      job = { promise, listeners };
      inflight.current.set(key, job);
    }
    const listeners = job.listeners;
    if (listen) listeners.add(listen);
    return { promise: job.promise, leave: () => listen && listeners.delete(listen) };
  };
  const [attempt, setAttempt] = useState(0);
  const [loadingSeen, setLoadingSeen] = useState(false);
  /** When the bytes came in, until the view has drawn them; for the log. */
  const drawFrom = useRef<number | null>(null);
  const drawingNow = useRef(0);

  /** The bytes as the view takes them, or what it shows when it cannot. */
  const show = useCallback(
    (content: FileContent) => {
      if (!kind) return;
      const bytes = fromBase64(content.base64);
      drawFrom.current = performance.now();
      if (contentKindOf(kind) === "document") {
        setLoaded({ uid, state: "bytes", bytes });
        return;
      }
      const decoded = decodeText(bytes);
      setLoaded(decoded ? { uid, state: "text", decoded, revisionUid: content.revisionUid } : { uid, state: "none", head: bytes.subarray(0, 4096) });
    },
    [uid, kind, version],
  );

  useEffect(() => {
    setError("");
    setConfirming(false);
    setDraft(null);
    setZoom(1);
    setLoadingSeen(false);
    if (!entry) return;
    if (!kind || opensInBrowser(kind) || (version && !readsWhole(kind))) {
      setLoaded({ uid, state: "none" });
      return;
    }
    if (kind === "audio") {
      setLoaded({ uid, state: "audio" });
      return;
    }
    if (kind === "zip") {
      const stop = new AbortController();
      setLoaded({ uid, state: "loading", at: { step: "download", done: 0, total: 0 } });
      const reveal = setTimeout(() => setLoadingSeen(true), LOADING_DELAY_MS);
      myFilesApi
        .zip(uid, stop.signal)
        .then((listing) => !stop.signal.aborted && setLoaded({ uid, state: "zip", listing }))
        .catch((e) => {
          if (stop.signal.aborted) return;
          const unreadable = String((e as { message?: unknown })?.message ?? e).includes("NOT_A_ZIP");
          setLoaded({ uid, state: "failed", key: unreadable ? "myFilesView.zipUnreadable" : errorKey(e) });
        })
        .finally(() => clearTimeout(reveal));
      return () => {
        stop.abort();
        clearTimeout(reveal);
      };
    }
    if (tooLarge(kind, entry.size)) {
      setLoaded({ uid, state: "failed", key: "myFilesView.errorTooLarge" });
      return;
    }
    const wanted = revisionFor(entry);
    const known = version ? undefined : read.current.get(uid);
    if (known && (!wanted || known.revisionUid === wanted)) {
      show(known);
      if (known.checked === false) void checkKept(known);
      return;
    }
    let bar: Progress = { done: 0, total: 0 };
    const showBar = () => setLoaded({ uid, state: "loading", at: { step: "download", ...bar } });
    bar = nextProgress(bar, { done: 0, total: entry.size ?? 0 });
    showBar();
    const stop = new AbortController();
    // Shown only past a moment, so a quick read never flashes it; once shown, held long enough to read.
    let seenAt: number | null = null;
    const reveal = setTimeout(() => {
      seenAt = performance.now();
      setLoadingSeen(true);
    }, LOADING_DELAY_MS);
    let hold: ReturnType<typeof setTimeout> | undefined;
    const progress = (p: Progress) => {
      if (stop.signal.aborted) return;
      bar = nextProgress(bar, p);
      showBar();
    };
    const land = (content: FileContent) => {
      clearTimeout(reveal);
      if (seenAt === null) {
        show(content);
        return;
      }
      bar = finished(bar);
      showBar();
      hold = setTimeout(() => !stop.signal.aborted && show(content), Math.max(LOADING_FULL_MS, LOADING_MIN_MS - (performance.now() - seenAt)));
    };
    const shared = version ? null : readOnce(entry, contentKindOf(kind), progress);
    (shared ? shared.promise : myFilesApi.versionContent(uid, version!.uid, contentKindOf(kind), progress, stop.signal))
      .then((content) => {
        if (stop.signal.aborted) return;
        land(content);
        if (content.checked === false) void checkKept(content);
      })
      .catch((e) => {
        clearTimeout(reveal);
        if (!stop.signal.aborted) setLoaded({ uid, state: "failed", key: errorKey(e) });
      });
    return () => {
      stop.abort();
      shared?.leave();
      clearTimeout(reveal);
      clearTimeout(hold);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, attempt, version?.uid]);

  /** Reads a file of the folder ahead when it can be shown here and is not read yet. */
  const readAhead = (near: MyFilesEntry | undefined) => {
    const nearKind = near ? previewKindOf(near) : null;
    if (!near || !nearKind || !readsWhole(nearKind) || tooLarge(nearKind, near.size) || read.current.has(near.uid)) return null;
    return readOnce(near, contentKindOf(nearKind)).promise.catch(() => null);
  };
  const ahead = useRef(readAhead);
  ahead.current = readAhead;
  const prefetch = useCallback((i: number) => void ahead.current(items[i]), [items]);

  // The files on either side are read behind the one shown, so stepping to them opens at once.
  useEffect(() => {
    if (loaded.uid !== uid || (loaded.state !== "bytes" && loaded.state !== "text")) return;
    const stop = new AbortController();
    void (async () => {
      for (const near of [items[index + 1], items[index - 1]]) {
        if (stop.signal.aborted) return;
        await readAhead(near);
      }
    })();
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const opening = useMemo(
    () => ({
      icon: entry ? (
        <span className={`mfv-ico ${fileIconOf(entry)}`}>
          <FileTypeIcon kind={fileIconOf(entry)} size={40} />
        </span>
      ) : null,
      name: entry?.name ?? "",
      drawing: (on: boolean) => {
        drawingNow.current += on ? 1 : -1;
        if (on) return;
        // A view that swaps one placeholder for another is still drawing; only none left means done.
        setTimeout(() => {
          if (drawingNow.current > 0 || drawFrom.current === null || !kind) return;
          myFilesApi.opened(contentKindOf(kind), performance.now() - drawFrom.current);
          drawFrom.current = null;
        }, 0);
      },
      atOnce: loadingSeen,
    }),
    [entry, kind, loadingSeen],
  );

  // A text has nothing to draw past its bytes: it is open once shown.
  useEffect(() => {
    if (loaded.uid !== uid || loaded.state !== "text" || drawFrom.current === null) return;
    myFilesApi.opened("text", performance.now() - drawFrom.current);
    drawFrom.current = null;
  }, [loaded, uid]);

  const current: Loaded = loaded.uid === uid ? loaded : { uid, state: "loading", at: { step: "download", done: 0, total: 0 } };
  const text = current.state === "text" ? current : null;
  const editing = draft !== null;
  const dirty = !!text && draft !== null && draft !== text.decoded.text;

  /** Runs `go` at once, or once the unsaved changes are let go of. */
  const unlessDirty = useCallback(
    (go: () => void) => {
      if (dirty) setLeaving(() => go);
      else go();
    },
    [dirty],
  );

  async function save() {
    if (!text || draft === null || saving) return;
    setSaving(true);
    setError("");
    try {
      const bytes = encodeText(draft, text.decoded);
      const saved = await myFilesApi.saveText(uid, toBase64(bytes), text.revisionUid);
      setLoaded({ uid, state: "text", decoded: { ...text.decoded, text: draft }, revisionUid: saved.revisionUid });
      source.onSaved(entry, saved);
    } catch (e) {
      setError(t(errorKey(e)));
    } finally {
      setSaving(false);
    }
  }

  const failed = useCallback(() => setLoaded({ uid, state: "failed", key: "myFilesView.errorFailed" }), [uid]);

  // ---- The strip ----
  // A document has no picture: its strip tile shows its icon.
  const thumb = useCallback(() => () => {}, []);
  const at = useCallback(
    (i: number): ViewerItem | undefined => {
      const item = items[i];
      return (
        item && {
          key: item.uid,
          name: item.name,
          size: item.size ?? null,
          icon: (
            <span className={`mfv-ico ${fileIconOf(item)}`}>
              <FileTypeIcon kind={fileIconOf(item)} size={26} />
            </span>
          ),
        }
      );
    },
    [items],
  );
  const go = useCallback((i: number) => unlessDirty(() => onIndex(i)), [unlessDirty, onIndex]);
  const list = useMemo<ViewerList | null>(
    () => (items.length > 1 ? { count: items.length, index, at, thumb, go, prefetch } : null),
    [items.length, index, at, thumb, go, prefetch],
  );

  if (!entry) return null;

  const download = (
    <button className="mfv-btn primary" onClick={() => source.onDownload(entry)}>
      <DownloadIcon size={16} />
      <span>{t("selection.download")}</span>
    </button>
  );
  const loading = <DocOpening />;
  let node: ReactNode = null;
  let stage: ViewerStage;
  if (current.state === "none") {
    stage = { kind: "message", icon: opening.icon, text: t("myFilesView.noPreview"), detail: fileTypeLabel(entry, t, current.head), action: download };
  } else if (current.state === "failed") {
    stage = {
      kind: "message",
      text: t(current.key),
      action: (
        <span className="dv-actions">
          <button className="mfv-btn" onClick={() => setAttempt((n) => n + 1)}>
            <span>{t("myFilesView.retry")}</span>
          </button>
          {download}
        </span>
      ),
    };
  } else if (current.state === "loading") {
    stage = loadingSeen
      ? { kind: "document", node: <DocLoading icon={opening.icon} name={opening.name} at={current.at} /> }
      : (lastStage.current ?? { kind: "document", node: null });
  } else {
    if (current.state === "audio" || current.state === "zip" || current.state === "bytes") {
      node = (
        <DocumentBody
          kind={kind!}
          uid={uid}
          name={entry.name}
          icon={opening.icon}
          shown={current}
          zoom={zoom}
          onFailed={failed}
          onNoPreview={() => setLoaded({ uid, state: "none" })}
          zipOpens={!version}
        />
      );
    } else if (editing && kind !== "markdown") {
      node = (
        <div className="dv-edit">
          <textarea
            className="dv-editor"
            style={{ zoom }}
            value={draft ?? ""}
            spellCheck={false}
            autoFocus
            aria-label={entry.name}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
                e.preventDefault();
                void save();
              }
            }}
          />
        </div>
      );
    } else if (editing) {
      node = (
        <div className="dv-scroll">
          <div className="dv-sheet" style={{ zoom }}>
            <MarkdownEditor source={draft ?? ""} onChange={setDraft} onSave={() => void save()} />
          </div>
        </div>
      );
    } else {
      node = <DocumentBody kind={kind!} uid={uid} name={entry.name} icon={opening.icon} shown={{ state: "text", text: current.decoded.text }} zoom={zoom} onFailed={failed} onNoPreview={() => setLoaded({ uid, state: "none" })} />;
    }
    stage = {
      kind: "document",
      node: (
        <DocOpenContext.Provider value={opening}>
          <PreviewBoundary key={`${uid}:${attempt}`} onFailed={failed}>
            <Suspense fallback={loading}>{node}</Suspense>
          </PreviewBoundary>
        </DocOpenContext.Provider>
      ),
      zoom: current.state === "audio" ? undefined : { scale: zoom, set: setZoom },
    };
    lastStage.current = stage;
  }

  // ---- The actions ----
  const shown = entry;
  async function rename(name: string) {
    setBusy(true);
    setError("");
    try {
      await source.onRename(shown, name);
    } catch (e) {
      setError(t(errorKey(e)));
      throw e;
    } finally {
      setBusy(false);
    }
  }
  async function trash() {
    setConfirming(false);
    setBusy(true);
    setError("");
    const ok = await source.onTrash(shown).catch(() => false);
    setBusy(false);
    if (!ok) setError(tn("myFilesView.trashFailed", 1));
  }

  const rights = itemRights(entry);
  const canEdit = !!text && editable(kind) && text.decoded.canSave && !version && rights.content;
  const menuActions: MenuAction[] = [
    { key: "download", label: t("selection.download"), icon: <DownloadIcon />, disabled: busy, onSelect: () => source.onDownload(shown) },
    ...(!rights.place
      ? []
      : [{ key: "trash", label: t("selection.trash"), icon: <TrashIcon />, danger: true, separator: true, disabled: busy, onSelect: () => setConfirming(true) }]),
  ];

  return (
    <ViewerShell
      itemKey={uid}
      name={entry.name}
      fileSize={entry.size ?? null}
      stage={stage}
      error={error}
      busy={busy || saving}
      hasPrev={index > 0}
      hasNext={index < items.length - 1}
      onPrev={() => go(index - 1)}
      onNext={() => go(index + 1)}
      list={list}
      onClose={() => {
        if (Date.now() < suppressCloseUntil.current) return;
        unlessDirty(onClose);
      }}
      onRename={editing || !rights.place ? undefined : rename}
      onKey={(e) => {
        if (e.key === "Delete" && rights.place) setConfirming(true);
      }}
      onContextMenu={(e) => setMenuAt({ x: e.clientX, y: e.clientY })}
      editBar={
        editing
          ? {
              start: (
                <button
                  className="ed-bubble"
                  onClick={() => unlessDirty(() => setDraft(null))}
                  disabled={saving}
                  title={t("editor.back")}
                  aria-label={t("editor.back")}
                >
                  <ArrowBackIcon size={20} />
                </button>
              ),
              end: (
                <button
                  className="ed-save"
                  onClick={() => void save()}
                  disabled={!dirty || saving}
                  title={`${t("editor.save")} (Ctrl+S)`}
                  aria-label={t("editor.save")}
                >
                  {saving ? (
                    <span className="ed-spin">
                      <SpinnerIcon size={16} />
                    </span>
                  ) : (
                    <CheckIcon size={20} />
                  )}
                </button>
              ),
            }
          : undefined
      }
      toolbar={
        <>
          {canEdit && (
            <button className="lbx-tbtn" disabled={busy} onClick={() => setDraft(text.decoded.text)} title={t("editor.edit")}>
              <PencilIcon size={15} />
              {t("editor.edit")}
            </button>
          )}
          <button className="lbx-ibtn" disabled={busy} onClick={() => source.onDownload(shown)} title={t("selection.download")} aria-label={t("selection.download")}>
            <DownloadIcon size={17} />
          </button>
          {rights.place && (
            <button
              className="lbx-ibtn danger"
              disabled={busy || saving}
              onClick={() => setConfirming(true)}
              title={`${t("selection.trash")} (Del)`}
              aria-label={t("selection.trash")}
            >
              <TrashIcon size={17} />
            </button>
          )}
        </>
      }
      details={
        <DetailsSection id="file" title={t("details.file")}>
          <dl>
            <dt>{t("viewer.name")}</dt>
            <dd>{entry.name || "\u2014"}</dd>
            <dt>{t("viewer.type")}</dt>
            <dd>{fileTypeLabel(entry, t)}</dd>
            <dt>{t("viewer.modified")}</dt>
            <dd>{formatDate(entry.modifiedMs ?? null)}</dd>
            <dt>{t("viewer.size")}</dt>
            <dd>{formatBytes(entry.size ?? null)}</dd>
          </dl>
        </DetailsSection>
      }
      detailsExtra={
        !rights.place ? undefined : (
          <DetailsSection id="versions" title={t("versions.title")}>
            <VersionList
              entry={entry}
              onOpen={(v) => source.onVersion(entry, v)}
              onRestored={(revisionUid) => source.onRestored(entry, revisionUid)}
              onNote={setNote}
            />
          </DetailsSection>
        )
      }
    >
      {menuAt && (
        <ContextMenu
          x={menuAt.x}
          y={menuAt.y}
          actions={menuActions}
          onClose={() => {
            suppressCloseUntil.current = Date.now() + 350;
            setMenuAt(null);
          }}
        />
      )}
      {confirming && (
        <Confirm
          title={t("myFilesView.trashTitle")}
          message={tn("myFilesView.trashMessage", 1)}
          confirmLabel={t("selection.trash")}
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => void trash()}
        />
      )}
      {error ? null : version ? (
        <div className="lbx-notice vh-banner" onClick={(e) => e.stopPropagation()}>
          <span>{t("versions.banner", { date: formatDate(version.createdMs) })}</span>
          <button className="mfv-link" onClick={() => source.onVersion(entry, null)}>
            {t("versions.backToCurrent")}
          </button>
        </div>
      ) : (
        note && (
          <div className="lbx-notice" onClick={(e) => e.stopPropagation()}>
            {note}
          </div>
        )
      )}
      {leaving && (
        <Confirm
          title={t("editor.discardTitle")}
          message={t("editor.discardBody")}
          confirmLabel={t("editor.discardConfirm")}
          danger
          onCancel={() => setLeaving(null)}
          onConfirm={() => {
            const go = leaving;
            setLeaving(null);
            setDraft(null);
            go();
          }}
        />
      )}
    </ViewerShell>
  );
}
