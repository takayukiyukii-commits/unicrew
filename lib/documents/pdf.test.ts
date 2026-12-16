import { describe, expect, it } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist";
import { pdfAsset, pdfSize, pdfText } from "./pdf";
import { pdfFindIncludes, pdfFindMatchRuns, pdfPageText } from "./pdf-find";
import { documentType } from "./format";
import { kindOf } from "../turn-artifacts";

describe("PDF内の検索", () => {
  it("改行、引用符、ギリシャ語の語末や、分かれた単語の両側を探す", () => {
    const runs = ["Ｃ", "Design  “map”", "\n", "テスト", "\n", "con-\n", "nection", "ΟΣ"];
    for (const [query, indexes] of [
      ["design \"map\" テスト", [1, 2, 3]],
      ["connection", [5, 6]],
      ["οσ", [7]],
      ["Ｃde", [0, 1]],
      [" ", []], ["別の言葉", []], ["signing", []],
    ] as const) {
      expect(pdfFindIncludes(runs.join(""), query)).toBe(indexes.length > 0);
      expect(pdfFindMatchRuns(runs, query).flatMap((hit, i) => hit ? [i] : [])).toEqual(indexes);
    }
    expect(pdfPageText([{ str: "確認", hasEOL: true }, { type: "beginMarkedContent" }, { str: "OK", hasEOL: false }])).toBe("確認\nOK");
    expect(pdfFindMatchRuns(["😀", "🌸", "と", "空"], "🌸と")).toEqual([false, true, true, false]);
  });

  it("読み取れる文字の上限で処理を終了する", async () => {
    let canceled = false;
    const page = {
      streamTextContent: () => new ReadableStream({
        start(controller) { controller.enqueue({ items: [{ str: "x".repeat(131072), hasEOL: true }] }); },
        pull(controller) { controller.error(new Error("over-read")); },
        cancel() { canceled = true; },
      }, { highWaterMark: 0 }),
    } as PDFPageProxy;
    await expect(pdfText(page, new AbortController().signal)).rejects.toThrow("REVIEW_SIZE");
    expect(canceled).toBe(true);
  });
});

it("PDFの同梱データと書類の拡張子だけを選ぶ", () => {
  expect(documentType("校正.PDF")).toBe("pdf");
  expect(kindOf("企画.pdf")).toBe("doc");
  expect(documentType("校正.PDF.js")).toBeNull();
  expect(pdfAsset("cMapUrl", "UniJIS-UCS2-H.bcmap")).toBe("/unicrew-readers/pdf/cmaps/UniJIS-UCS2-H.bcmap");
  expect(pdfAsset("wasmUrl", "jbig2.wasm")).toMatch(/\/wasm\/jbig2.wasm$/);
  expect(pdfAsset("standardFontDataUrl", "LiberationSans-Bold.ttf")).toMatch(/\/standard_fonts\//);
  expect(() => pdfAsset("wasmUrl", "quickjs-eval.wasm")).toThrow();
  expect(() => pdfAsset("cMapUrl", "../other.bcmap")).toThrow();
  expect(() => pdfAsset("cMapUrl", "https://example.test/x.bcmap")).toThrow();
  expect(() => pdfAsset("image", "x.ttf")).toThrow();
});

it("用紙の幅と画素数を、倍率を含めて制限する", () => {
  const fit = pdfSize(600, 900, 300, 0, 2);
  expect(fit).toEqual({ width: 600, height: 900, ratio: 2, scale: 0.5 });
  for (const [width, height] of [[5000, 5000], [3000, 500], [4000, 3900], [400, 200000]]) {
    const result = pdfSize(width, height, 512, 3, 3);
    expect(result.height * result.width).toBeLessThanOrEqual(16_000_000);
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(8192);
  }
  expect(() => pdfSize(Infinity, 300, 200, 1, 1)).toThrow();
  expect(() => pdfSize(0, 0, 300, 0, 1)).toThrow();
});
