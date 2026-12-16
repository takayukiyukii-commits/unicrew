// @vitest-environment node
import { expect, it } from "vitest";
import { documentType } from "./format";
import { officeReader } from "./office";
import { isCompoundOfficeFile, readOfficeEncryptedStreams } from "./office-container";
import { presentationReader, wordReader } from "./office-pages";
import { workbookReader } from "./office-sheet";
import { localPart, xml } from "./package-xml";
import { readerError } from "./reader";
import type { Archive } from "./zip";

function archive(entries: Record<string, string>): Archive {
  return new Map(Object.entries(entries).map(([key, value]) => [key, new TextEncoder().encode(value)]));
}

it("Officeの3形式を識別し、マクロや元と異なる形式を無理に開かない", () => {
  for (const ext of ["xlsx", "pptx", "docx"]) expect(documentType("A." + ext.toUpperCase())).toBe(ext);
  for (const ext of ["xlsx.svgx", "xlsm", "doc", "ppt"]) expect(documentType("A." + ext)).toBeNull();
  const parts = archive({
    "_rels/.rels": '<Relationships><Relationship Id="a" Type="a/officeDocument" Target="word/document.xml"/></Relationships>',
    "[Content_Types].xml": '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "word/document.xml": "<document><body><p><t>OK</t></p></body></document>",
  });
  expect(officeReader("docx", parts).read(0, 0)).toMatchObject({ type: "article", blocks: [{ text: "OK" }] });
  expect(() => officeReader("pptx", parts)).toThrow("office-not-open-xml");
  expect(readerError(Error("office-not-open-xml"), "docx")).toBe("office.format");
});

it("文書からの参照を同じ資料に限定し、壊れた定義や深すぎる項目を拒否する", () => {
  const files = archive({
    "Images/春 夏.png": "ok",
    "bad": '<!DOCTYPE svg [<!ENTITY x "sample">]><svg>&x;</svg>',
    "nested": "<a>".repeat(129) + "</a>".repeat(129),
  });
  expect(localPart(files, "OEBPS/text.xhtml", "../Images/春%20夏.png#top")).toBe("Images/春 夏.png");
  for (const path of ["../Images/春 夏.png", "https://never.test/img.png", "//Images/春 夏.png", "/%2e%2e/Images/春 夏.png"]) {
    expect(localPart(files, "", path)).toBe("");
  }
  expect(() => xml(files, "bad", {})).toThrow("document-invalid");
  expect(() => xml(files, "nested", {})).toThrow("document-too-large");
});

it("Wordは本文、箇条書き、表と改ページを保ち、削除済みの文章や非表示の内容を除く", () => {
  const file = "word/document.xml";
  const r = wordReader(archive({ [file]: `<document><body>
    <p><pPr><pStyle val="Heading1"/></pPr><r><t>春</t></r></p>
    <p><r><instrText>隠す</instrText><t>旅</t><tab/><t>へ</t></r>
    <del><r><t>旧</t></r></del><r><rPr><vanish/></rPr><t>伏せ字</t></r></p>
    <p><pPr><numPr/></pPr><r><t>北</t></r></p>
    <tbl><tr><tc><p><r><t>南</t></r></p></tc></tr></tbl>
    <p><r><br type="page"/><t>西</t></r></p></body></document>` }), file);
  expect(r.index.items.map((v) => v.name)).toEqual(["春", "西"]);
  expect(r.read(0, 0).blocks).toEqual([
    { type: "heading", text: "春" }, { type: "paragraph", text: "旅\tへ" },
    { type: "bullet", text: "北" }, { type: "table", rows: [["南"]] },
  ]);
  expect(r.read(1, 0).blocks).toEqual([{ type: "paragraph", text: "西" }]);
  expect(() => r.read(-1, 0)).toThrow();
});

it("スライド番号と発表順が違うときも、元の発表順で表示する", () => {
  const files = archive({
    "ppt/presentation.xml": '<presentation xmlns:r="test/relationships"><sldId id="3" r:id="s2"/><sldId id="4" r:id="s1"/></presentation>',
    "ppt/_rels/presentation.xml.rels": '<r><Relationship Id="s1" Type="x/slide" Target="slides/slide1.xml"/><Relationship Id="s2" Type="x/slide" Target="slides/slide2.xml"/></r>',
    "ppt/slides/slide1.xml": "<sld><spTree><p><t>冬</t></p></spTree></sld>",
    "ppt/slides/slide2.xml": "<sld><spTree><p><t>夏</t></p></spTree></sld>",
  });
  const reader = presentationReader(files, "ppt/presentation.xml");
  expect(reader.index.items).toEqual([{ name: "夏" }, { name: "冬" }]);
  expect(reader.read(0, 0).blocks).toEqual([{ type: "paragraph", text: "夏" }]);
  expect(() => reader.read(0, 1)).toThrow();
});

function workbook(rows: string, extra = "") {
  const files = archive({
    "xl/book.xml": `<workbook xmlns:r="test/relationships">${extra}<sheets><sheet name="駅" r:id="a"/><sheet name="冬" state="veryHidden" r:id="b"/></sheets></workbook>`,
    "xl/_rels/book.xml.rels": `<r><Relationship Id="a" Target="one.xml" Type="x/worksheet"/>
      <Relationship Id="b" Target="two.xml" Type="x/worksheet"/>
      <Relationship Id="s" Target="strings.xml" Type="x/sharedStrings"/>
      <Relationship Id="st" Target="styles.xml" Type="x/styles"/></r>`,
    "xl/strings.xml": "<sst><si><t>祭</t><rPh><t>まつ</t></rPh><r><t>り</t></r></si></sst>",
    "xl/styles.xml": '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/></cellXfs></styleSheet>',
    "xl/one.xml": `<worksheet><cols><col min="5" max="6" hidden="1"/></cols><sheetData>${rows}</sheetData></worksheet>`,
    "xl/two.xml": "<worksheet><sheetData/></worksheet>",
  });
  return workbookReader(files, "xl/book.xml");
}

it("Excelの抜けた行、非表示のシート・列、ふりがなと保存済みの計算値を区別する", () => {
  const book = workbook(`<row r="2"><c r="B2" t="s"><v>0</v></c><c r="C2"><f>9+9</f><v>17</v></c>
    <c r="D2"><f>1+1</f></c><c r="F2"><v>777</v></c><c r="G2" t="inlineStr"><is><t>海</t></is></c></row>
    <row r="3" hidden="1"><c r="A3"><v>777</v></c></row>`);
  expect(book.index.items).toEqual([{ name: "駅" }]);
  const grid = book.read(0, 0);
  expect(grid.missing).toBe(true);
  expect(grid.rows[1]).toEqual(["", "祭り", "17", "…", "", "", "海"]);
  expect(grid.rows[0]).toEqual(grid.rows[2]);
  expect(grid.rows.flat()).not.toContain("777");
  expect(() => book.read(1, 0)).toThrow();
});

it("1900年と1904年の基準、表計算の古い日付を考慮する", () => {
  const rows = '<row><c s="1"><v>60</v></c><c s="2"><v>61.5</v></c></row>';
  expect(workbook(rows).read(0, 0).rows).toEqual([["1900-02-29", "1900-03-01 12:00:00"]]);
  expect(workbook(rows, '<workbookPr date1904="1"/>').read(0, 0).rows[0][1]).toBe("1904-03-02 12:00:00");
});

it("Excelは500行50列とセルの上限で止め、同じ座標の重複も区別する", () => {
  const book = workbook(`<row r="500"><c r="AX500" t="inlineStr"><is><t>${"旅".repeat(4097)}</t></is></c>
    <c r="AY500"><v>3</v></c></row><row r="501"><c><v>4</v></c></row>`);
  const last = book.read(0, 9);
  expect(last.columns.at(-1)).toBe("AX");
  expect(last.rows[49][49]).toBe("旅".repeat(4096) + "…");
  expect(last.clipped).toBe(true);
  expect(() => book.read(0, 10)).toThrow();
  expect(() => workbook('<row><c r="A1"/><c r="A1"/></row>').read(0, 0)).toThrow();
});

it("暗号化文書の目次が欠けているときは再入力を促さない", () => {
  const partial = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1).buffer;
  expect(isCompoundOfficeFile(partial)).toBe(true);
  expect(() => readOfficeEncryptedStreams(partial)).toThrow("office-invalid");
  expect(readerError(Error("office-invalid"), "docx")).toBe("doc.read");
});
