// @vitest-environment node
import { describe, expect, it } from "vitest";
import { detectExistingUser, LOCALE_ROSTER, resolveInitialLocale, rosterCodeFromOs, selectableLocales } from "./locales";

describe("言語の名簿", () => {
  it("11言語で、選べるのは訳がある ja・en だけ", () => {
    expect(LOCALE_ROSTER.length).toBe(11);
    expect(LOCALE_ROSTER.filter((e) => e.available).map((e) => e.code).sort()).toEqual(["en", "ja"]);
  });
  it("OS の言語を名簿に寄せる", () => {
    expect(rosterCodeFromOs("ja-JP")).toBe("ja");
    expect(rosterCodeFromOs("pt-PT")).toBe("pt-BR");
    expect(rosterCodeFromOs("zh-TW")).toBe("zh");
    expect(rosterCodeFromOs("nl-NL")).toBeNull();
    expect(rosterCodeFromOs("")).toBeNull();
  });
  it("選べる言語は OS の言語が先頭", () => {
    expect(selectableLocales("ja-JP").map((e) => e.code)).toEqual(["ja", "en"]);
    expect(selectableLocales("en-US").map((e) => e.code)).toEqual(["en", "ja"]);
    // 訳の無い言語の OS でも、選べないものは出さない
    expect(selectableLocales("de-DE").map((e) => e.code)).toEqual(["en", "ja"]);
  });
});

describe("最初に出す言語（R3 の順番）", () => {
  it("保存があればそれ", () => {
    expect(resolveInitialLocale({ stored: "ja", legacy: "en", isExistingUser: false, osLang: "en-US" })).toBe("ja");
  });
  it("保存が無く古い鍵があれば古い鍵（英語の OS でも日本語のまま）", () => {
    expect(resolveInitialLocale({ stored: null, legacy: "ja", isExistingUser: true, osLang: "en-US" })).toBe("ja");
  });
  it("今まで使っている人は、今までどおり OS から推す（日本語の OS なら日本語）", () => {
    expect(resolveInitialLocale({ stored: null, legacy: null, isExistingUser: true, osLang: "ja-JP" })).toBe("ja");
    expect(resolveInitialLocale({ stored: null, legacy: null, isExistingUser: true, osLang: "ko-KR" })).toBe("ja");
  });
  it("新しく使う人は英語（日本語の OS でも、最初の画面で選ぶ）", () => {
    expect(resolveInitialLocale({ stored: null, legacy: null, isExistingUser: false, osLang: "ja-JP" })).toBe("en");
  });
  it("壊れた保存は読み飛ばす", () => {
    expect(resolveInitialLocale({ stored: "xx", legacy: null, isExistingUser: false, osLang: "ja" })).toBe("en");
  });
  it("今まで使っている人の判定：どれか1つの保存があれば", () => {
    expect(detectExistingUser((k) => k === "unicrew.walkthroughDone")).toBe(true);
    expect(detectExistingUser(() => false)).toBe(false);
    expect(detectExistingUser(() => { throw new Error("x"); })).toBe(false);
  });
});
