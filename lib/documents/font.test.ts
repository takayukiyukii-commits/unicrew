import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fontSample, fontType } from "./font";
import { documentType } from "./format";

it("拡張子、書体の形式、圧縮前後の長さを照合する", () => {
  for (const ext of ["ttf", "otf", "woff", "woff2"]) {
    const name = ext === "otf" ? "src/fonts/lib/Extra.otf" : "dist/fonts/KaTeX_Main-Regular." + ext;
    const data = new Uint8Array(readFileSync("node_modules/katex/" + name)).buffer;
    expect(fontType("ABC." + ext.toUpperCase(), data)).toBe("font/" + ext);
    expect(documentType("ABC." + ext)).toBe("font");
    expect(() => fontType("wrong.txt", data)).toThrow();
    if (ext.startsWith("woff")) {
      new DataView(data).setUint32(16, 32 * 1024 * 1024 + 1);
      expect(() => fontType(name, data)).toThrow("REVIEW_SIZE");
    }
  }
  expect(() => fontType("big.ttf", new ArrayBuffer(10 * 1024 * 1024 + 1))).toThrow("REVIEW_SIZE");
  expect(() => fontType("missing.woff", new ArrayBuffer(8))).toThrow("REVIEW_FILE");
});

it("見本の文は文字のままにし、フォント以外の読み込みを許可しない", () => {
  const html = fontSample("data:font/ttf;base64,AA==", "<b>文字 & 数字</b>", "Heading", "ja", true);
  expect(html).toContain("&lt;b&gt;文字 &amp; 数字&lt;/b&gt;");
  expect(html).not.toContain("<b>文字");
  expect(html).toContain("default-src 'none'");
  expect(html).toContain("font-src data:");
  expect(html).toContain("color-scheme:dark");
  expect(html).toContain("64 px");
  expect(() => fontSample("https://example.test/f.woff2", "abc", "Title", "en", false)).toThrow();
});
