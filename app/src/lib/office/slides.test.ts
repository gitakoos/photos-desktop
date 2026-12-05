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
import { hexColor, lengthPt, partPath, readOdp, readPptx } from "./slides";

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(files)) zip.file(path, body);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const NS = `xmlns:p="p" xmlns:a="a" xmlns:r="r"`;
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const slideXml = (body: string, extra = "") => `<p:sld ${NS}${extra}><p:cSld>${body}<p:spTree>`;

const PPTX = {
  "ppt/presentation.xml": `<p:presentation ${NS}><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${REL}/slide" Target="slides/slide2.xml"/><Relationship Id="rId4" Type="${REL}/slide" Target="slides/slide3.xml"/></Relationships>`,
  "ppt/slides/slide1.xml": `${slideXml(`<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:bgPr></p:bg>`)}
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="127000" y="254000"/><a:ext cx="1270000" cy="635000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1" sz="2400"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:rPr><a:t>Bold</a:t></a:r><a:br/><a:r><a:rPr i="1"/><a:t>tilted</a:t></a:r></a:p>
      <a:p><a:pPr lvl="1"><a:buChar char="-"/></a:pPr><a:r><a:t>point</a:t></a:r></a:p></p:txBody></p:sp>
    <p:pic><p:blipFill><a:blip r:embed="rId9"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12700" cy="25400"/></a:xfrm></p:spPr></p:pic>
    <p:pic><p:blipFill><a:blip r:embed="rId10"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12700" cy="25400"/></a:xfrm></p:spPr></p:pic>
  </p:spTree></p:cSld></p:sld>`,
  "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId9" Type="${REL}/image" Target="../media/image1.png"/><Relationship Id="rId10" Type="${REL}/image" Target="https://example.invalid/x.png" TargetMode="External"/></Relationships>`,
  "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="254000" y="127000"/><a:ext cx="2540000" cy="508000"/></a:xfrm></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>`,
  "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
  "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree/></p:cSld></p:sldMaster>`,
  "ppt/slideMasters/_rels/slideMaster1.xml.rels": `<Relationships><Relationship Id="rId1" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`,
  "ppt/theme/theme1.xml": `<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:srgbClr val="FAFAFA"/></a:lt1></a:clrScheme></a:themeElements></a:theme>`,
  "ppt/slides/slide2.xml": `${slideXml("")}
    <p:grpSp><p:grpSpPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="2540000" cy="2540000"/><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="1270000"/></a:xfrm></p:grpSpPr>
      <p:sp><p:spPr><a:xfrm><a:off x="127000" y="127000"/><a:ext cx="127000" cy="127000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>In a group</a:t></a:r></a:p></p:txBody></p:sp>
    </p:grpSp></p:spTree></p:cSld></p:sld>`,
  "ppt/slides/_rels/slide2.xml.rels": `<Relationships><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
  "ppt/slides/slide3.xml": `${slideXml("", ` show="0"`)}</p:spTree></p:cSld></p:sld>`,
  "ppt/media/image1.png": PNG,
};

describe("a PowerPoint presentation", () => {
  it("reads the slide size and the slides in the presentation's order, leaving hidden ones out", async () => {
    const deck = await readPptx(await zipOf(PPTX));

    expect(deck.widthPt).toBe(960);
    expect(deck.heightPt).toBe(540);
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0].items[0]).toMatchObject({ kind: "text", paragraphs: [{ runs: [{ text: "In a group" }] }] });
  });

  it("places a group's shapes by the group's own box", async () => {
    const deck = await readPptx(await zipOf(PPTX));

    expect(deck.slides[0].items[0]).toMatchObject({ x: 120, y: 120, w: 20, h: 20 });
  });

  it("reads a slide's background, falling back to the master's theme colour", async () => {
    const deck = await readPptx(await zipOf(PPTX));

    expect(deck.slides[1].background).toBe("#ff0000");
    expect(deck.slides[0].background).toBe("#fafafa");
  });

  it("places a title with no box of its own where its layout puts it", async () => {
    const [title] = (await readPptx(await zipOf(PPTX))).slides[1].items;

    expect(title).toEqual({ kind: "text", paragraphs: [{ runs: [{ text: "Title" }] }], x: 20, y: 10, w: 200, h: 40 });
  });

  it("reads runs with their formatting, line breaks, alignment and bullets", async () => {
    const text = (await readPptx(await zipOf(PPTX))).slides[1].items[1];

    expect(text).toEqual({
      kind: "text",
      x: 10,
      y: 20,
      w: 100,
      h: 50,
      paragraphs: [
        { align: "center", runs: [{ text: "Bold", bold: true, sizePt: 24, color: "#00ff00" }, { lineBreak: true }, { text: "tilted", italic: true }] },
        { runs: [{ text: "point" }], bullet: true, level: 1 },
      ],
    });
  });

  it("shows a picture kept in the file and never one it links to outside", async () => {
    const images = (await readPptx(await zipOf(PPTX))).slides[1].items.filter((i) => i.kind === "image");

    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ kind: "image", x: 0, y: 0, w: 1, h: 2 });
    expect((images[0] as { src: string }).src.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("refuses a file that is not a presentation", async () => {
    await expect(readPptx(await zipOf({ "word/document.xml": "<w:document/>" }))).rejects.toThrow("NOT_A_PRESENTATION");
  });
});

const ODP_CONTENT = `<office:document-content xmlns:office="o" xmlns:style="s" xmlns:fo="f" xmlns:draw="d" xmlns:svg="v" xmlns:text="t" xmlns:xlink="x" xmlns:presentation="pr">
<office:automatic-styles>
  <style:style style:name="dp1" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#0000ff"/></style:style>
  <style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-size="24pt" fo:color="#112233"/></style:style>
  <style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/></style:style>
</office:automatic-styles>
<office:body><office:presentation>
  <draw:page draw:name="one" draw:style-name="dp1" draw:master-page-name="Default">
    <draw:frame svg:x="2.54cm" svg:y="1in" svg:width="72pt" svg:height="10mm"><draw:text-box><text:p text:style-name="P1"><text:span text:style-name="T1">Hello</text:span> world</text:p><text:list><text:list-item><text:p>first</text:p></text:list-item></text:list></draw:text-box></draw:frame>
    <draw:frame svg:x="0cm" svg:y="0cm" svg:width="1in" svg:height="1in"><draw:image xlink:href="Pictures/a.png"/></draw:frame>
    <draw:frame svg:x="0cm" svg:y="0cm" svg:width="1in" svg:height="1in"><draw:image xlink:href="../outside.png"/></draw:frame>
  </draw:page>
  <draw:page draw:name="two" draw:master-page-name="Default"/>
</office:presentation></office:body></office:document-content>`;

const ODP_STYLES = `<office:document-styles xmlns:office="o" xmlns:style="s" xmlns:fo="f" xmlns:draw="d">
<office:styles/>
<office:automatic-styles>
  <style:page-layout style:name="PM1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="21cm"/></style:page-layout>
  <style:style style:name="Mdp1" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#ffeedd"/></style:style>
</office:automatic-styles>
<office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1" draw:style-name="Mdp1"/></office:master-styles>
</office:document-styles>`;

describe("an OpenDocument presentation", () => {
  const odp = () => zipOf({ "content.xml": ODP_CONTENT, "styles.xml": ODP_STYLES, "Pictures/a.png": PNG });

  it("reads the page size from the masters' layout", async () => {
    const deck = await readOdp(await odp());

    expect(deck.widthPt).toBeCloseTo(793.7, 1);
    expect(deck.heightPt).toBeCloseTo(595.3, 1);
    expect(deck.slides).toHaveLength(2);
  });

  it("reads a page's own background, else its master's", async () => {
    const deck = await readOdp(await odp());

    expect(deck.slides.map((s) => s.background)).toEqual(["#0000ff", "#ffeedd"]);
  });

  it("reads a text frame's place, runs, alignment and list", async () => {
    const [text] = (await readOdp(await odp())).slides[0].items;

    expect(text.kind).toBe("text");
    expect(text.x).toBeCloseTo(72);
    expect(text.y).toBeCloseTo(72);
    expect(text.w).toBeCloseTo(72);
    expect(text.h).toBeCloseTo(28.35, 1);
    expect((text as { paragraphs: unknown }).paragraphs).toEqual([
      { align: "center", runs: [{ text: "Hello", bold: true, sizePt: 24, color: "#112233" }, { text: " world" }] },
      { runs: [{ text: "first" }], bullet: true },
    ]);
  });

  it("shows a picture kept in the file and never one outside it", async () => {
    const images = (await readOdp(await odp())).slides[0].items.filter((i) => i.kind === "image");

    expect(images).toHaveLength(1);
  });
});

describe("the values a presentation names", () => {
  it("turns ODF lengths into points", () => {
    expect(lengthPt("1in")).toBe(72);
    expect(lengthPt("2.54cm")).toBeCloseTo(72);
    expect(lengthPt("10mm")).toBeCloseTo(28.35, 2);
    expect(lengthPt("12pt")).toBe(12);
    expect(lengthPt("16px")).toBe(12);
    expect(lengthPt("wide")).toBeNaN();
  });

  it("takes only a plain six-digit colour", () => {
    expect(hexColor("FF00aa")).toBe("#ff00aa");
    expect(hexColor("#123456")).toBe("#123456");
    expect(hexColor("red;background:url(x)")).toBeUndefined();
    expect(hexColor("12345")).toBeUndefined();
  });

  it("keeps a part's path inside the file", () => {
    expect(partPath("ppt/slides/slide1.xml", "../media/a.png")).toBe("ppt/media/a.png");
    expect(partPath("ppt/presentation.xml", "/ppt/slides/s.xml")).toBe("ppt/slides/s.xml");
    expect(partPath("content.xml", "../../etc/passwd")).toBeNull();
    expect(partPath("content.xml", "https://example.invalid/a.png")).toBeNull();
    expect(partPath("content.xml", "file:///c:/a.png")).toBeNull();
  });
});
