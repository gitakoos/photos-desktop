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

import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { BAD_XML, XML_TAG_MAX, parseXml, readAttrs } from "./xml";
import { ZIP_REFUSED, openZip, partName } from "./zip";
import { CELLS_MAX, SHEETS_MAX, columnWidths, columnWindow, readWorkbook, rowWindow } from "./sheet";
import { TEXT_MAX, readOdt } from "./odt";
import { readOdp, readPptx } from "./slides";
import { DOCX_REFUSED, checkDocx, declaresDtd } from "./docxCheck";

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(files)) zip.file(path, body);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** How long `work` takes, in milliseconds. */
async function timed(work: () => unknown): Promise<number> {
  const start = performance.now();
  await work();
  return performance.now() - start;
}

describe("the XML reader on hostile input", () => {
  it("reads a tag full of attribute garbage in linear time", async () => {
    let doc: ReturnType<typeof parseXml> | undefined;
    const ms = await timed(() => (doc = parseXml(`<a ${"b".repeat(60_000)} c="1"/>`)));

    expect(ms).toBeLessThan(1000);
    expect(doc?.attrs).toEqual({ c: "1" });
  });

  it("refuses a tag longer than the tag cap", async () => {
    const ms = await timed(() => expect(() => parseXml(`<a ${"b".repeat(XML_TAG_MAX)}/>`)).toThrow(BAD_XML));
    expect(ms).toBeLessThan(1000);
  });

  it("refuses elements nested past the depth cap", () => {
    expect(() => parseXml("<a>".repeat(300) + "</a>".repeat(300))).toThrow(BAD_XML);
  });

  it("reads attributes in order, with prefixes, both quotes and a > inside a value", () => {
    const doc = parseXml(`<r:x id="1" r:id='rId2' t="a > b"/>`);
    expect(Object.entries(doc.attrs)).toEqual([
      ["id", "1"],
      ["r:id", "rId2"],
      ["t", "a > b"],
    ]);
  });

  it("steps over attributes with no value or no quotes", () => {
    expect(readAttrs(` a b= c=x d="4" == "e"`)).toEqual({ d: "4" });
  });
});

describe("the zip entry names", () => {
  it("lists every file by its normalised name", async () => {
    const zip = await openZip(await zipOf({ "word\\document.xml": "<a/>", "/root.xml": "<b/>", "dir/x.bin": "x" }));

    expect(zip.names().sort()).toEqual(["dir/x.bin", "root.xml", "word/document.xml"]);
    expect(await zip.text("word/document.xml")).toBe("<a/>");
  });

  it("keeps a name that climbs out of the zip inside it", async () => {
    const bytes = await zipOf({ "a/QQ/evil.xml": "<a/>" });
    for (let at = 0; at + 1 < bytes.length; at++) if (bytes[at] === 0x51 && bytes[at + 1] === 0x51) bytes.set([0x2e, 0x2e], at);

    expect((await openZip(bytes)).names()).toEqual(["evil.xml"]);
  });

  it("refuses two entries that name the same part", async () => {
    await expect(openZip(await zipOf({ "a/b.xml": "<a/>", "a\\b.xml": "<b/>" }))).rejects.toThrow(ZIP_REFUSED);
  });

  it("normalises a part name and refuses drives and NUL", () => {
    expect(partName("\\word\\a.xml")).toBe("word/a.xml");
    expect(partName("C:/x")).toBeNull();
    expect(partName("a\0b")).toBeNull();
    expect(partName("a/../../b")).toBeNull();
  });
});

describe("a Word file checked before it is previewed", () => {
  it("passes a plain document", async () => {
    await expect(checkDocx(await zipOf({ "word/document.xml": "<w:document/>", "[Content_Types].xml": "<Types/>" }))).resolves.toBeUndefined();
  });

  it("refuses a part with a DTD, in any letter case", async () => {
    await expect(checkDocx(await zipOf({ "word/document.xml": `<!doctype a [<!ENTITY x "y">]><a/>` }))).rejects.toThrow(DOCX_REFUSED);
    expect(declaresDtd(new TextEncoder().encode("<a/><!ENTITY x>"))).toBe(true);
    expect(declaresDtd(new TextEncoder().encode("<!-- doctype --><a/>"))).toBe(false);
  });

  it("refuses an XML part that inflates past its cap, fast", async () => {
    const bomb = await zipOf({ "word/document.xml": `<a>${"0".repeat(24 * 1024 * 1024)}</a>` });
    const ms = await timed(() => expect(checkDocx(bomb)).rejects.toThrow(ZIP_REFUSED));
    expect(ms).toBeLessThan(1000);
  });

  it("refuses a zip whose headers claim huge sizes", async () => {
    const bytes = await zipOf({ "word/document.xml": "<a/>", "word/styles.xml": "<b/>" });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 0; at + 46 <= bytes.length; at++) {
      if (view.getUint32(at, true) === 0x02014b50) view.setUint32(at + 24, 0xfffffff0, true);
      if (view.getUint32(at, true) === 0x04034b50) view.setUint32(at + 22, 0xfffffff0, true);
    }
    const ms = await timed(() => expect(checkDocx(bytes)).rejects.toThrow());
    expect(ms).toBeLessThan(1000);
  });

  it("refuses a zip with more entries than the cap", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 3001; i++) files[`f${i}.xml`] = "";
    await expect(checkDocx(await zipOf(files))).rejects.toThrow(ZIP_REFUSED);
  });
});

describe("a hostile workbook", () => {
  it("reads at most the sheet cap and the cell budget of a workbook with many full sheets", async () => {
    const row = `<table:table-row table:number-rows-repeated="5000"><table:table-cell table:number-columns-repeated="200"><text:p>x</text:p></table:table-cell></table:table-row>`;
    const tables = Array.from({ length: 150 }, (_, i) => `<table:table table:name="S${i}">${row}</table:table>`).join("");
    const content = `<office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x"><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`;
    const bytes = await zipOf({ "content.xml": content });

    let book: Awaited<ReturnType<typeof readWorkbook>> | undefined;
    const ms = await timed(async () => (book = await readWorkbook("ods", bytes)));

    const cells = book!.sheets.reduce((n, s) => n + s.rows.length * (s.rows[0]?.length ?? 0), 0);
    expect(cells).toBeLessThanOrEqual(CELLS_MAX);
    expect(book!.sheets.length).toBeLessThanOrEqual(SHEETS_MAX);
    expect(book!.sheets[book!.sheets.length - 1].capped).toBe(true);
    expect(ms).toBeLessThan(2000);
  });

  it("stops at the sheet cap for an Excel file listing many sheets", async () => {
    const n = 150;
    const sheets = Array.from({ length: n }, (_, i) => `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("");
    const rels = Array.from({ length: n }, (_, i) => `<Relationship Id="rId${i + 1}" Type="ws" Target="worksheets/sheet1.xml"/>`).join("");
    const bytes = await zipOf({
      "xl/workbook.xml": `<workbook xmlns:r="r"><sheets>${sheets}</sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships>${rels}</Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
    });

    const book = await readWorkbook("xlsx", bytes);

    expect(book.sheets).toHaveLength(SHEETS_MAX);
  });

  it("spends the whole budget on one far cell and reads no further sheet", async () => {
    const sheet = `<worksheet><sheetData><row r="5000"><c r="GR5000"><v>1</v></c></row></sheetData></worksheet>`;
    const bytes = await zipOf({
      "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="A" r:id="rId1"/><sheet name="B" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": sheet,
    });

    const book = await readWorkbook("xlsx", bytes);

    expect(book.sheets).toHaveLength(1);
    expect(book.sheets[0].rows).toHaveLength(5000);
    expect(book.sheets[0].capped).toBe(true);
  });
});

describe("drawing only the part of a large sheet in view", () => {
  it("draws the rows in view and the overscan either side", () => {
    expect(rowWindow(2600, 520, 26, 5000, 5)).toEqual({ first: 95, last: 125 });
  });

  it("stays inside the sheet at its ends", () => {
    expect(rowWindow(0, 520, 26, 10, 5)).toEqual({ first: 0, last: 9 });
    expect(rowWindow(999_999, 520, 26, 10, 5)).toEqual({ first: 9, last: 9 });
    expect(rowWindow(0, 520, 26, 0, 5)).toEqual({ first: 0, last: -1 });
  });

  it("draws the columns in view and a margin either side", () => {
    const edges = [0, 100, 200, 300, 400, 500, 600];
    expect(columnWindow(edges, 250, 100, 0)).toEqual({ first: 2, last: 3 });
    expect(columnWindow(edges, 0, 10_000, 0)).toEqual({ first: 0, last: 5 });
  });

  it("sizes each column by its longest line, within the bounds", () => {
    expect(columnWidths([["a", "x".repeat(10_000), "one\ntwo"]], 3)).toEqual([48, 440, 48]);
  });
});

describe("text caps of documents and slides", () => {
  it("keeps a text:s bomb within the text budget, fast", async () => {
    const spaces = `<text:s text:c="1000"/>`.repeat(20_000);
    const paragraph = `<text:p>${spaces}</text:p>`;
    const content = `<office:document-content xmlns:office="o" xmlns:text="x"><office:body><office:text>${paragraph.repeat(10)}</office:text></office:body></office:document-content>`;
    const bytes = await zipOf({ "content.xml": content });

    let blocks: Awaited<ReturnType<typeof readOdt>> = [];
    const ms = await timed(async () => (blocks = await readOdt(bytes)));

    const chars = blocks.reduce((n, b) => n + (b.kind === "paragraph" ? b.runs.reduce((m, r) => m + ("text" in r ? r.text.length : 0), 0) : 0), 0);
    expect(chars).toBeLessThanOrEqual(TEXT_MAX);
    expect(ms).toBeLessThan(2000);
  });

  it("caps the paragraphs and runs of a slide's text box", async () => {
    const runs = `<a:r><a:t>x</a:t></a:r>`.repeat(6000);
    const paragraphs = `<a:p>${runs}</a:p>`.repeat(3);
    const NS = `xmlns:p="p" xmlns:a="a" xmlns:r="r"`;
    const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const bytes = await zipOf({
      "ppt/presentation.xml": `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld ${NS}><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm></p:spPr><p:txBody>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    });

    const deck = await readPptx(bytes);

    const item = deck.slides[0].items[0];
    expect(item.kind === "text" && item.paragraphs.every((p) => p.runs.length <= 5000)).toBe(true);
  });

  it("keeps a presentation's space bombs within the text budget", async () => {
    const spaces = `<text:s text:c="1000"/>`.repeat(10_000);
    const frame = `<draw:frame svg:x="0cm" svg:y="0cm" svg:width="1cm" svg:height="1cm"><draw:text-box><text:p>${spaces}</text:p></draw:text-box></draw:frame>`;
    const content = `<office:document-content xmlns:office="o" xmlns:text="x" xmlns:draw="d" xmlns:svg="s" xmlns:presentation="p"><office:body><office:presentation><draw:page>${frame.repeat(4)}</draw:page></office:presentation></office:body></office:document-content>`;

    let chars = 0;
    const ms = await timed(async () => {
      const deck = await readOdp(await zipOf({ "content.xml": content }));
      for (const item of deck.slides[0].items) if (item.kind === "text") for (const p of item.paragraphs) for (const r of p.runs) chars += "text" in r ? r.text.length : 0;
    });

    expect(chars).toBeLessThanOrEqual(TEXT_MAX);
    expect(ms).toBeLessThan(2000);
  });
});
