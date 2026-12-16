// @vitest-environment node
import { expect, it } from "vitest";
import { bookReader } from "./epub";
import { documentType } from "./format";
import { readerError } from "./reader";
import type { Archive } from "./zip";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture(first: string, second = "読書", navigation = false, count = 1): Archive {
  const html = (content: string) => bytes(`<!DOCTYPE html><html><head><title>本</title></head><body>${content}</body></html>`);
  return new Map([
    ["mimetype", bytes("application/epub+zip")],
    ["META-INF/container.xml", bytes('<container><rootfiles><rootfile full-path="Book/package.opf"/></rootfiles></container>')],
    ["Book/package.opf", bytes(`<package><manifest>
      <item id="a" media-type="application/xhtml+xml" href="z.xhtml"/>
      <item id="b" media-type="application/xhtml+xml" href="a.xhtml"/>
      <item id="alt" media-type="example/audio" href="audio" fallback="a"/>
      <item id="missing" media-type="other" href="none" fallback="missing"/>
      <item id="nav" media-type="application/xhtml+xml" href="nav.xhtml" properties="${navigation ? "nav" : ""}"/>
      <item id="ncx" media-type="application/x-dtbncx+xml" href="toc.ncx"/>
      </manifest><spine toc="ncx">${'<itemref idref="alt"/>'.repeat(count)}<itemref idref="missing"/><itemref idref="b"/></spine></package>`)],
    ["Book/nav.xhtml", html('<nav role="doc-toc"><a href="z.xhtml#top"><em>第一</em>章</a><a href="a.xhtml">第二章</a></nav>')],
    ["Book/toc.ncx", bytes('<ncx><navMap><navPoint><navLabel><text>はじめに</text></navLabel><content src="z.xhtml"/></navPoint></navMap></ncx>')],
    ["Book/z.xhtml", html(first)],
    ["Book/a.xhtml", html(second)],
  ]);
}

it("EPUB 2の目次とEPUB 3の読み順を使い、参照の循環で別の章にずれない", () => {
  expect(documentType("本.EPUB")).toBe("epub");
  const book = bookReader(fixture("<h1>雨上がり</h1>", "おわり"));
  expect(book.index.items.map((item) => item.name)).toEqual(["はじめに", "2", "a.xhtml"]);
  expect(book.read(0, 0)).toMatchObject({ blocks: [{ type: "heading", text: "雨上がり" }] });
  expect(book.read(1, 0)).toEqual({ type: "notice", message: "epub.unavailable" });
  expect(book.read(2, 0)).toMatchObject({ blocks: [{ text: "おわり" }] });
  expect(bookReader(fixture("本文", "", true)).index.items.map((item) => item.name)).toEqual(["第一章", "2", "第二章"]);
  expect(() => book.read(3, 0)).toThrow();
});

it("改行・引用・表を残し、フォームや非表示の文、外へのリンクは動かさない", () => {
  const source = `<p>冬<a href="https://never.test/">景色</a><br/>朝</p>
    <iframe>frame</iframe><script>script</script><style>style</style><p aria-hidden="true">hidden</p>
    <p style="display:none">hidden</p><form><p>form</p></form>
    <img src="https://never.test/spring.jpg" alt="風景"/><blockquote><p>川</p></blockquote>
    <table><tr><td>朝</td><td>昼</td></tr></table><pre> a\n b</pre>`;
  const first = bookReader(fixture(source)).read(0, 0);
  expect(first).toEqual({ type: "article", clipped: true, blocks: [
    { type: "paragraph", text: "冬景色\n朝" }, { type: "paragraph", text: "風景" },
    { type: "quote", text: "川" }, { type: "table", rows: [["朝", "昼"]] }, { type: "code", text: " a\n b" },
  ] });
});

it("保護された本と数の上限を案内し、壊れた章があっても次へ移動できる", () => {
  const files = fixture("<p>閉じ忘れ", "次");
  const reader = bookReader(files);
  expect(() => reader.read(0, 0)).toThrow();
  expect(reader.read(2, 0)).toMatchObject({ blocks: [{ text: "次" }] });
  files.set("META-INF/license.lcpl", bytes("protected"));
  expect(() => bookReader(files)).toThrow("epub-protected");
  expect(readerError(Error("epub-protected"), "epub")).toBe("epub.protected");
  expect(() => bookReader(fixture("本", "", false, 499))).toThrow("document-too-large");
  expect(() => bookReader(fixture("<p>行</p>".repeat(5001))).read(0, 0)).toThrow("document-too-large");
  expect(() => bookReader(fixture("t".repeat(1024 * 1024 + 1))).read(0, 0)).toThrow("document-too-large");
});
