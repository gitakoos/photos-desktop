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
import { BAD_XML, parseXml, textOf } from "./xml";
import { ZIP_REFUSED, openZip } from "./zip";
import { columnIndex, columnName, formatNumber, numberLook, readWorkbook, separatedRows } from "./sheet";
import { pictureType, readOdt } from "./odt";

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(files)) zip.file(path, body);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const XLSX_WORKBOOK = `<?xml version="1.0"?><workbook xmlns:r="r"><workbookPr/><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const XLSX_RELS = `<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>`;
const XLSX_STRINGS = `<sst><si><t>Item</t></si><si><r><t>Rich </t></r><r><t>text</t></r></si></sst>`;
const XLSX_STYLES = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="10"/><xf numFmtId="4"/></cellXfs></styleSheet>`;
const XLSX_SHEET = `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>inline &amp; more</t></is></c></row>
<row r="2"><c r="A2"><v>42</v></c><c r="B2" s="1"><v>45000</v></c><c r="C2" s="2"><v>45000.5</v></c><c r="D2" s="3"><v>0.1234</v></c><c r="E2" s="4"><v>1234567.891</v></c></row>
<row r="4"><c r="A4" t="b"><v>1</v></c><c r="C4" t="str"><f>A1</f><v>cached</v></c></row>
</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>`;

describe("the XML reader", () => {
  it("reads elements, attributes, text and entities", () => {
    const doc = parseXml(`<?xml version="1.0"?><a x="1 &lt; 2"><b>one &amp; two</b><![CDATA[<raw>]]></a>`);
    expect(doc.attrs.x).toBe("1 < 2");
    expect(textOf(doc)).toBe("one & two<raw>");
  });

  it("refuses a file with a DTD, so no entity of its own can expand", () => {
    expect(() => parseXml(`<!DOCTYPE a [<!ENTITY x "xxxx">]><a>&x;</a>`)).toThrow(BAD_XML);
  });

  it("refuses tags that do not close", () => {
    expect(() => parseXml("<a><b></a>")).toThrow(BAD_XML);
  });
});

describe("the zip of an office file", () => {
  it("refuses a part that inflates past its cap, whatever it claims", async () => {
    const bomb = await zipOf({ "content.xml": "0".repeat(4 * 1024 * 1024) });
    const zip = await openZip(bomb, { entries: 10, part: 1024 * 1024, total: 8 * 1024 * 1024 });

    await expect(zip.text("content.xml")).rejects.toThrow(ZIP_REFUSED);
  });

  it("refuses parts that together inflate past the total", async () => {
    const two = await zipOf({ a: "0".repeat(600_000), b: "0".repeat(600_000) });
    const zip = await openZip(two, { entries: 10, part: 1024 * 1024, total: 1024 * 1024 });

    await zip.text("a");
    await expect(zip.text("b")).rejects.toThrow(ZIP_REFUSED);
  });

  it("refuses a zip of too many entries", async () => {
    const many = await zipOf(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, "x"])));
    await expect(openZip(many, { entries: 10, part: 1024, total: 1024 })).rejects.toThrow(ZIP_REFUSED);
  });

  it("refuses bytes that are no zip", async () => {
    await expect(openZip(new TextEncoder().encode("not a zip"))).rejects.toThrow(ZIP_REFUSED);
  });
});

describe("an Excel workbook", () => {
  const book = async () =>
    readWorkbook(
      "xlsx",
      await zipOf({
        "xl/workbook.xml": XLSX_WORKBOOK,
        "xl/_rels/workbook.xml.rels": XLSX_RELS,
        "xl/sharedStrings.xml": XLSX_STRINGS,
        "xl/styles.xml": XLSX_STYLES,
        "xl/worksheets/sheet1.xml": XLSX_SHEET,
      }),
    );

  it("names its sheets", async () => {
    expect((await book()).sheets.map((s) => s.name)).toEqual(["Budget"]);
  });

  it("shows shared, rich and inline strings", async () => {
    expect((await book()).sheets[0].rows[0]).toEqual(["Item", "Rich text", "inline & more", "", ""]);
  });

  it("shows numbers, dates, percentages and grouped decimals as formatted", async () => {
    expect((await book()).sheets[0].rows[1]).toEqual(["42", "2023-03-15", "2023-03-15", "12.34%", "1,234,567.89"]);
  });

  it("keeps an empty row and empty cells, and shows a formula's saved value and a boolean", async () => {
    const rows = (await book()).sheets[0].rows;
    expect(rows[2]).toEqual(["", "", "", "", ""]);
    expect(rows[3]).toEqual(["TRUE", "", "cached", "", ""]);
  });

  it("shows a merged range's value once, in its first cell", async () => {
    expect((await book()).sheets[0].rows[0].slice(0, 2)).toEqual(["Item", "Rich text"]);
  });
});

describe("number formats", () => {
  it("tells dates, times and plain numbers apart", () => {
    expect(numberLook(14, undefined).kind).toBe("date");
    expect(numberLook(164, "h:mm:ss").kind).toBe("time");
    expect(numberLook(165, "dd/mm/yyyy hh:mm").kind).toBe("dateTime");
    expect(numberLook(166, '0.00" kg"').kind).toBe("fixed");
    expect(numberLook(0, undefined).kind).toBe("general");
  });

  it("reads dates in the 1904 system", () => {
    expect(formatNumber(0, { kind: "date", decimals: 0, grouped: false }, true)).toBe("1904-01-01");
  });

  it("shortens a long fraction in the general format", () => {
    expect(formatNumber(0.1 + 0.2, { kind: "general", decimals: 0, grouped: false })).toBe("0.3");
  });
});

describe("column names", () => {
  it("turn letters into numbers and back", () => {
    expect(columnIndex("A")).toBe(0);
    expect(columnIndex("AA")).toBe(26);
    expect(columnName(27)).toBe("AB");
  });
});

describe("an OpenDocument spreadsheet", () => {
  it("shows each cell's text, repeated cells and rows spread out, and covered cells empty", async () => {
    const content = `<office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x"><office:body><office:spreadsheet>
<table:table table:name="Data">
<table:table-row><table:table-cell table:number-columns-spanned="2"><text:p>Merged</text:p></table:table-cell><table:covered-table-cell/><table:table-cell office:value-type="float" office:value="3.5"><text:p>3,50</text:p></table:table-cell></table:table-row>
<table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="2"><text:p>x</text:p></table:table-cell></table:table-row>
<table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>
</table:table></office:spreadsheet></office:body></office:document-content>`;

    const sheet = (await readWorkbook("ods", await zipOf({ "content.xml": content }))).sheets[0];

    expect(sheet.name).toBe("Data");
    expect(sheet.rows).toEqual([
      ["Merged", "", "3,50"],
      ["x", "x", ""],
      ["x", "x", ""],
    ]);
  });
});

describe("separated text", () => {
  it("reads quoted fields with commas, quotes and line ends in them", () => {
    const sheet = separatedRows('name,note\n"Doe, J","said ""hi""\nthen left"\n', false);
    expect(sheet.rows).toEqual([
      ["name", "note"],
      ["Doe, J", 'said "hi"\nthen left'],
    ]);
  });

  it("finds a semicolon separator from the first line", () => {
    expect(separatedRows("a;b;c\n1;2;3", false).rows[1]).toEqual(["1", "2", "3"]);
  });

  it("splits a tab separated file on tabs only", () => {
    expect(separatedRows("a,b\tc", true).rows[0]).toEqual(["a,b", "c"]);
  });

  it("gives an empty file no rows", () => {
    expect(separatedRows("", false).rows).toEqual([]);
  });
});

describe("an OpenDocument text", () => {
  const CONTENT = `<office:document-content xmlns:office="o" xmlns:text="x" xmlns:style="s" xmlns:fo="f" xmlns:draw="d" xmlns:xlink="l" xmlns:table="t">
<office:automatic-styles>
<style:style style:name="B"><style:text-properties fo:font-weight="bold"/></style:style>
<style:style style:name="I"><style:text-properties fo:font-style="italic"/></style:style>
<text:list-style style:name="N"><text:list-level-style-number text:level="1"/></text:list-style>
</office:automatic-styles>
<office:body><office:text>
<text:h text:outline-level="2">Title</text:h>
<text:p>Plain <text:span text:style-name="B">bold</text:span> and <text:span text:style-name="I">italic</text:span><text:s text:c="2"/>end</text:p>
<text:list text:style-name="N"><text:list-item><text:p>one</text:p></text:list-item></text:list>
<table:table><table:table-row><table:table-cell><text:p>cell</text:p></table:table-cell></table:table-row></table:table>
<text:p><draw:frame><draw:image xlink:href="Pictures/a.png"/></draw:frame><draw:frame><draw:image xlink:href="https://example.com/x.png"/></draw:frame></text:p>
</office:text></office:body></office:document-content>`;
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it("reads headings, styled runs, numbered lists and tables", async () => {
    const blocks = await readOdt(await zipOf({ "content.xml": CONTENT, "Pictures/a.png": PNG }));

    expect(blocks[0]).toEqual({ kind: "heading", level: 2, runs: [{ text: "Title" }] });
    expect(blocks[1]).toEqual({
      kind: "paragraph",
      runs: [{ text: "Plain " }, { text: "bold", bold: true }, { text: " and " }, { text: "italic", italic: true }, { text: "  " }, { text: "end" }],
    });
    expect(blocks[2]).toEqual({ kind: "list", ordered: true, items: [[{ kind: "paragraph", runs: [{ text: "one" }] }]] });
    expect(blocks[3]).toEqual({ kind: "table", rows: [[[{ kind: "paragraph", runs: [{ text: "cell" }] }]]] });
  });

  it("shows a picture kept inside the file and never one named outside it", async () => {
    const blocks = await readOdt(await zipOf({ "content.xml": CONTENT, "Pictures/a.png": PNG }));

    expect(blocks[4]).toEqual({ kind: "paragraph", runs: [{ image: `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}` }] });
  });

  it("knows a picture only by its first bytes", () => {
    expect(pictureType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(pictureType(new TextEncoder().encode("<svg onload=x>"))).toBeNull();
  });
});
