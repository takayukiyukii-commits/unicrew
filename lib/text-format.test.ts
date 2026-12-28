// @vitest-environment node
import { describe, expect, it } from "vitest";
import { forEdit, restoreText } from "./text-format";

describe("編集欄の文とファイルの形", () => {
  const files = ["", "\uFEFF", "一行", "a\nb\n", "a\r\nb\r\n", "a\rb\r", "\uFEFF# 題\r\n\r\n文",
    "a\r\nb\nc\r\nd", "a\nb\r\n\r\nc\r", "\r\r\n\n", "\uFEFF\uFEFFa\nb\r\n"];
  it("何も変えなければ、BOM も改行も1文字ずつ同じに戻る", () => {
    for (const raw of files) {
      expect(restoreText(raw, forEdit(raw))).toBe(raw);
      expect(forEdit(raw)).not.toContain("\r");
    }
    expect(forEdit("\uFEFFa\r\nb\rc\n")).toBe("a\nb\nc\n");
  });
  it("1種類の改行なら、足した行もそれに揃える。改行の無いファイルは LF", () => {
    expect(restoreText("\uFEFFa\r\nb", "a\nx\nb\n")).toBe("\uFEFFa\r\nx\r\nb\r\n");
    expect(restoreText("a\rb", "a\nb\nc")).toBe("a\rb\rc");
    expect(restoreText("a", "a\nb")).toBe("a\nb");
    expect(restoreText("a\r\nb", "")).toBe("");
    // 編集欄が OS の改行を入れても、ファイルの改行に合わせる
    expect(restoreText("a\nb", "a\r\nb\r\nc")).toBe("a\nb\nc");
  });
  it("混ざっているときは、変えた所だけ多い方にして、ほかの行は元の改行を残す", () => {
    const raw = "a\r\nb\nc\r\nd\ne\r\nf";
    expect(restoreText(raw, "a\nb\nC\nd\ne\nf")).toBe("a\r\nb\nC\r\nd\ne\r\nf");
    expect(restoreText(raw, "a\nb\nc\nx\ny\nd\ne\nf")).toBe("a\r\nb\nc\r\nx\r\ny\r\nd\ne\r\nf");
    expect(restoreText(raw, "a\nb\ne\nf")).toBe("a\r\nb\ne\r\nf");
    expect(restoreText(raw, "b\nc\nd\ne\nf\n")).toBe("b\r\nc\r\nd\r\ne\r\nf\r\n");
    expect(restoreText("x\r\nx\nx\r\n", "x\nx\nx\nx\n")).toBe("x\r\nx\nx\r\nx\r\n");
  });
});
