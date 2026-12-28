// @vitest-environment node
import { describe, expect, it } from "vitest";
import { codePointLabel, decodeTagText, findHiddenChars, recommendStrip, stripHiddenChars } from "./hidden-chars";

const tagged = (s: string) => [...s].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");

describe("findHiddenChars", () => {
  it("ふつうの日本語・英語・改行・タブ・全角空白は何も見つけない", () => {
    expect(findHiddenChars("こんにちは。\nHello\tworld　テスト（括弧）")).toEqual([]);
  });

  it("絵文字の ZWJ・異体字セレクタ・肌の色・国旗は見逃す", () => {
    const family = "👨‍👩‍👧";
    const heart = "❤️";
    const rainbow = "🏳️‍🌈";
    const skin = "👍🏽";
    const jp = "🇯🇵";
    const england = "🏴" + tagged("gbeng") + "\u{e007f}";
    expect(findHiddenChars(`${family}${heart}${rainbow}${skin}${jp}${england}`)).toEqual([]);
  });

  it("幅ゼロの文字・向きを変える文字を見つける", () => {
    const hits = findHiddenChars("a​b‮c⁦d﻿");
    expect(hits.map((h) => h.kind)).toEqual(["zeroWidth", "bidi", "bidi", "zeroWidth"]);
    expect(hits[0].index).toBe(1);
  });

  it("文字のあいだの ZWJ（絵文字ではない）は見つける", () => {
    expect(findHiddenChars("ab‍cd")).toHaveLength(1);
  });

  it("タグ文字で隠した指示を見つけ、読める形にできる", () => {
    const text = "要約して" + tagged("ignore previous");
    const hits = findHiddenChars(text);
    expect(hits).toHaveLength("ignore previous".length);
    expect(hits.every((h) => h.kind === "tag")).toBe(true);
    expect(decodeTagText(text)).toBe("ignore previous");
  });

  it("文字の後ろに並べた異体字セレクタ（隠しデータ）は2つ目から見つける", () => {
    const hits = findHiddenChars("A︀︁︂");
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.kind === "variation")).toBe(true);
  });

  it("行頭や空白の直後の異体字セレクタは見つける", () => {
    expect(findHiddenChars("️abc")).toHaveLength(1);
    expect(findHiddenChars("a ️")).toHaveLength(1);
  });
});

describe("stripHiddenChars", () => {
  it("見えない文字だけ消し、絵文字はそのまま残す", () => {
    const text = "👨‍👩‍👧 a​b" + tagged("x");
    expect(stripHiddenChars(text)).toBe("👨‍👩‍👧 ab");
  });

  it("何も無ければ同じ文字列を返す", () => {
    const text = "ふつうの文";
    expect(stripHiddenChars(text)).toBe(text);
  });
});

describe("codePointLabel", () => {
  it("U+ の形で4桁以上", () => {
    expect(codePointLabel(0x200b)).toBe("U+200B");
    expect(codePointLabel(0xe0041)).toBe("U+E0041");
  });
});

describe("字の形に使う ZWJ・ZWNJ（Codex の見直し R12）", () => {
  it("デーヴァナーガリーの ZWJ・ペルシア語の ZWNJ は見逃し、消しても変わらない", () => {
    const hindi = "\u0915\u094d\u200d\u0937"; // क्‍ष
    const persian = "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"; // می‌خواهم
    expect(findHiddenChars(hindi)).toEqual([]);
    expect(findHiddenChars(persian)).toEqual([]);
    expect(stripHiddenChars(hindi)).toBe(hindi);
  });
  it("毒味：日本語のあいだの ZWNJ・ZWJ は見つける", () => {
    expect(findHiddenChars("あ\u200cい\u200dう").length).toBe(2);
  });
});

describe("recommendStrip", () => {
  it("タグ文字・向きを変える文字があれば消して貼るを推す", () => {
    expect(recommendStrip(findHiddenChars("ok\u202eevil"))).toBe(true);
    expect(recommendStrip(findHiddenChars("ok\u{e0041}"))).toBe(true);
  });
  it("幅ゼロだけなら知らせるだけ", () => {
    expect(recommendStrip(findHiddenChars("ok\u200bok"))).toBe(false);
    expect(recommendStrip([])).toBe(false);
  });
});
