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

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import DOMPurify from "dompurify";
import { MARKDOWN_MAX, PURIFY_CONFIG, markdownDrawable, markdownHtml } from "../lib/markdown";
import { addBlock, caretFor, definitions, enterEndsBlock, joinBlock, openBlock, splitBlocks, type BlockEdit, type MdPiece } from "../lib/markdownBlocks";

const purify = DOMPurify(window);

/** The block open for editing, with the source as it was before a block added here, and where the caret starts. */
type Open = BlockEdit & { kind: string; caret: number; origin: string; id: number };

/** How many characters into `el`'s text a click at `x`,`y` landed. */
function clickOffset(el: HTMLElement, x: number, y: number): number {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  let node: Node | null = null;
  let offset = 0;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) {
    node = pos.offsetNode;
    offset = pos.offset;
  } else {
    const range = document.caretRangeFromPoint?.(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || !el.contains(node)) return el.textContent?.length ?? 0;
  const before = document.createRange();
  before.setStart(el, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

/**
 * A Markdown file drawn as it reads, where the one block clicked into turns into its source to be
 * edited and is drawn again once left. Every change is handed up as the whole file at once.
 */
export default function MarkdownEditor({ source, onChange, onSave }: { source: string; onChange: (source: string) => void; onSave: () => void }) {
  const [open, setOpen] = useState<Open | null>(null);
  const latest = useRef(source);
  latest.current = source;
  const area = useRef<HTMLTextAreaElement>(null);
  const opened = useRef(0);

  const drawable = useMemo(() => markdownDrawable(source), [source]);
  const whole = useMemo(() => (drawable ? splitBlocks(source) : []), [drawable, source]);
  const defs = useMemo(() => definitions(whole), [whole]);
  // Each block is drawn with every link definition, so a file past this budget is edited as plain text.
  const byBlock = drawable && whole.length * defs.length <= 2 * MARKDOWN_MAX;
  const before = useMemo(() => (open && byBlock ? splitBlocks(open.before) : []), [open?.before, byBlock]);
  const after = useMemo(() => (open && byBlock ? splitBlocks(open.after) : []), [open?.after, byBlock]);

  useEffect(() => {
    if (!byBlock) setOpen(null);
  }, [byBlock]);

  const close = (current: Open | null) => {
    if (current?.added && !current.text.trim()) onChange(current.origin);
    setOpen(null);
  };

  const openAt = (start: number, caret: number | null) => {
    const full = latest.current;
    const piece = splitBlocks(full).find((p) => p.block && p.start === start);
    if (!piece) return;
    const edit = openBlock(full, piece);
    setOpen({ ...edit, kind: piece.kind, caret: caret ?? edit.text.length, origin: full, id: ++opened.current });
  };

  const addAt = (at: number) => {
    const full = latest.current;
    setOpen({ ...addBlock(full, at), kind: "paragraph", caret: 0, origin: full, id: ++opened.current });
  };

  useLayoutEffect(() => {
    const el = area.current;
    if (!el || (!open && byBlock)) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  });

  // The caret is put once per opened block, where the click landed.
  const placed = useRef(0);
  useEffect(() => {
    const el = area.current;
    if (!el || !open || placed.current === open.id) return;
    placed.current = open.id;
    el.focus({ preventScroll: true });
    el.setSelectionRange(open.caret, open.caret);
  }, [open]);

  const type = (text: string) => {
    if (!open) return;
    const next = { ...open, text };
    setOpen(next);
    onChange(next.added && !text.trim() ? open.origin : joinBlock(next));
  };

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      onSave();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(open);
      return;
    }
    const el = e.currentTarget;
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey && atEnd && enterEndsBlock(open.kind, open.text)) {
      e.preventDefault();
      const text = open.text.replace(/\n+$/, "");
      if (open.added && !text.trim()) return;
      const full = open.before + text + open.after;
      onChange(full);
      setOpen({ ...addBlock(full, open.before.length + text.length), kind: "paragraph", caret: 0, origin: full, id: ++opened.current });
    }
  };

  const block = (piece: MdPiece, base: number) => (
    <Block
      key={`${base + piece.start}:${piece.raw.length}`}
      piece={piece}
      defs={defs}
      onOpen={(e) => {
        e.preventDefault();
        const el = e.currentTarget;
        const shown = el.textContent ?? "";
        const caret = caretFor(piece.raw.replace(/\n+$/, ""), shown, clickOffset(el, e.clientX, e.clientY));
        // An empty block added here goes, so what follows it moves back to where it was.
        const shift = open?.added && !open.text.trim() && base > 0 ? joinBlock(open).length - open.origin.length : 0;
        openAt(base + piece.start - shift, caret);
      }}
    />
  );

  if (!byBlock) {
    return (
      <div className="dv-md dv-mdedit">
        <textarea
          ref={area}
          className="dv-blockedit is-code"
          value={source}
          spellCheck={false}
          rows={1}
          onChange={(e) => onChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
              e.preventDefault();
              onSave();
            }
          }}
        />
      </div>
    );
  }

  const afterBase = open ? open.before.length + open.text.length : 0;
  return (
    <div className="dv-md dv-mdedit">
      {open ? (
        <>
          {before.map((p) => block(p, 0))}
          <textarea
            ref={area}
            className={`dv-blockedit ${editLook(open.kind, open.text)}`}
            value={open.text}
            spellCheck={false}
            rows={1}
            onChange={(e) => type(e.currentTarget.value)}
            onKeyDown={keys}
            onBlur={() => close(open)}
          />
          {after.map((p) => block(p, afterBase))}
        </>
      ) : (
        whole.map((p) => block(p, 0))
      )}
      <div
        className="dv-mdtail"
        onMouseDown={(e) => {
          e.preventDefault();
          if (open?.added && !open.text.trim()) return;
          addAt(latest.current.length);
        }}
      />
    </div>
  );
}

/** The class that gives the source being edited the same type, spacing and colour as the block drawn. */
function editLook(kind: string, text: string): string {
  if (kind === "heading") return `is-h${/^#{1,6}/.exec(text)?.[0].length ?? (/\n-+\s*$/.test(text) ? 2 : 1)}`;
  return `is-${kind}`;
}

function Block({ piece, defs, onOpen }: { piece: MdPiece; defs: string; onOpen: (e: MouseEvent<HTMLDivElement>) => void }) {
  const html = useMemo(
    () => (piece.block && piece.kind !== "def" && purify.isSupported ? purify.sanitize(markdownHtml(`${piece.raw.replace(/\n+$/, "")}\n\n${defs}`), PURIFY_CONFIG) : ""),
    [piece.raw, piece.block, piece.kind, defs],
  );
  if (!piece.block) return null;
  if (piece.kind === "def") {
    return (
      <div className="dv-mdblock dv-mddef" onMouseDown={onOpen}>
        {piece.raw.replace(/\n+$/, "")}
      </div>
    );
  }
  return <div className="dv-mdblock" onMouseDown={onOpen} dangerouslySetInnerHTML={{ __html: html }} />;
}
