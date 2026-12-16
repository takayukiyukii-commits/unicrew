import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyResets, plannedResets } from "../settings-registry";
import { searchSettings } from "../settings-search";
import { saveChanges } from "../settings-store";
import { loadSettings } from "../storage";
import type { AppSettings } from "../types";
import {
  checkedModel, formatSpeech, insertSpeech, normalizeSpeechTerm, speechLanguage, spellings,
  terminalSpeech, validTranscript, voiceError, type VoiceInventory,
} from "./local";
import { encodeSpeech } from "./capture";
import { registerTerminalVoice, terminalVoiceTarget } from "./terminal";
import { localVoice, replyParts } from "./reader";

const prefs: AppSettings = { authMode: "subscription", showActivity: false, advancedMode: false, beginnerMode: true };
const inventory: VoiceInventory = {
  ffmpeg: true, whisper: true,
  models: [{ model: "base", bytes: 145262807, present: true, canDownload: false }],
};
const local: AppSettings = { ...prefs, voiceInput: "local" };
beforeEach(() => localStorage.clear());

describe("端末内の文字起こし", () => {
  it("標準の入力から本人が変更した時だけ使う。選んだモデルを勝手に変えない", () => {
    expect(() => checkedModel(loadSettings(), inventory)).toThrow("changed");
    expect(checkedModel(local, inventory)).toBe("base");
    expect(() => checkedModel({ ...local, voiceModel: "small" }, inventory)).toThrow("missing");
    expect(() => checkedModel(local, { ...inventory, ffmpeg: false })).toThrow("tools");
    expect(() => checkedModel(local, { ...inventory, whisper: false })).toThrow("tools");
    expect(() => checkedModel({ ...local, voiceModel: "base.en" as never }, inventory)).toThrow("invalid");
    expect(speechLanguage(local, "ja")).toBe("ja");
    expect(speechLanguage({ ...local, voiceLanguage: "auto" }, "ja")).toBe("auto");
    expect(speechLanguage({ ...local, voiceLanguage: "translate" }, "en")).toBe("translate");
    expect(() => speechLanguage({ ...local, voiceLanguage: "other" as never }, "en")).toThrow("invalid");
    expect(voiceError("secret text")).toBe("voice.error.recognize");
  });

  it("単語の区切り、長い読みの優先、記号と置き換えの連鎖を確認", () => {
    const voiceDictionary = [
      { from: "ユニ", to: "uni" }, { from: "ユニクルー", to: "UNICREW" },
      { from: "uni", to: "other" }, { from: "unit", to: "kg" },
      { from: "x.y", to: "$&" }, { from: "c++", to: "C++" },
    ];
    expect(formatSpeech("ユニクルーのユニ、Unitとunit unit42 reunion x.y xay c++", { ...local, voiceDictionary }))
      .toBe("UNICREWのuni、kgとkg unit42 reunion $& xay C++");
    // 語の途中で始まる物は飛ばし、その中から始まる別の読みは見つける。
    expect(formatSpeech("xfoo bar foo bar", { ...local, voiceDictionary: [{ from: "foo bar", to: "A" }, { from: "bar", to: "B" }] })).toBe("xfoo B A");
    expect(spellings([{ from: "  A  B ", to: "C" }, { from: "a b", to: "D" }, {}, null]))
      .toEqual([{ from: "A B", to: "C" }]);
    expect(spellings(Array(101).fill(voiceDictionary[0]))).toEqual([]);
    expect(normalizeSpeechTerm("た\u3099")).toBe("だ");
    expect(normalizeSpeechTerm("a\u200bb")).toBe("");
    expect(normalizeSpeechTerm("a\nb")).toBe("");
    expect(normalizeSpeechTerm("X".repeat(65))).toBe("");
  });

  it("言いよどみと明示した言い直しだけを対象にする。全部消えてしまうときは原文を残す", () => {
    const voiceFillers = true;
    expect(formatSpeech("あのー、見積り えーと、えーとですね", { ...local, voiceFillers })).toBe("見積り えーとですね");
    expect(formatSpeech("Um, a number uh, in summer", { ...local, voiceFillers })).toBe("a number in summer");
    expect(formatSpeech("um", { ...local, voiceFillers })).toBe("um");
    expect(formatSpeech("Um, hello", local)).toBe("Um, hello");
    expect(formatSpeech("昨日。訂正、今日", { ...local, voiceCue: "訂正" })).toBe("今日");
    expect(formatSpeech("今日は訂正しない", { ...local, voiceCue: "訂正" })).toBe("今日は訂正しない");
    expect(formatSpeech("before x.y, after", { ...local, voiceCue: "x.y" })).toBe("after");
    expect(formatSpeech("before xay, after", { ...local, voiceCue: "x.y" })).toBe("before xay, after");
  });

  it("入力の選択と前後を保ち、別の原稿、隠れた操作、改行の自動確定を拒む", () => {
    const before = { value: "A元の文B", start: 1, end: 4 };
    expect(insertSpeech(before, before.value, "送信")).toEqual({ value: "A送信B", cursor: 3 });
    expect(() => insertSpeech(before, "別の原稿", "TEST")).toThrow("changed");
    expect(terminalSpeech("送信\n行末\r\n続き\t終わり")).toBe("送信 行末 続き 終わり");
    for (const text of ["", " \n ", "\u0003", "x\u001by", "a\u202eb", "x\u200by", "a".repeat(8001)]) {
      expect(validTranscript(text)).toBe(false);
      expect(() => insertSpeech(before, before.value, text)).toThrow("invalid");
      expect(() => terminalSpeech(text)).toThrow("invalid");
    }
  });

  it("同じ位置の端末でも、再接続・終了した後は前の音声入力を流さない", () => {
    const target = document.createElement("textarea");
    document.body.append(target);
    const first = vi.fn(() => true);
    const second = vi.fn(() => true);
    const release = registerTerminalVoice(target, first);
    const old = terminalVoiceTarget(target)!;
    const discard = registerTerminalVoice(target, second);
    release();
    expect(old("old")).toBe(false);
    expect(terminalVoiceTarget(target)?.("new")).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second.mock.calls).toEqual([["new"]]);
    discard();
    expect(terminalVoiceTarget(target)).toBeUndefined();
    target.remove();
  });

  it("設定検索、保存、別窓からの保護、辞書を消さない一括初期化", () => {
    for (const [term, id] of [["翻訳", "voiceLanguage"], ["辞書", "voiceDictionary"], ["Whisper", "voiceModel"],
      ["訂正", "voiceCue"], ["post processing", "voicePolish"], ["tts", "readAloud"], ["filler", "voiceFillers"]]) {
      expect(searchSettings(term, (item) => [item.id]).map((r) => r.def.id)).toContain(id);
    }
    const words = [{ from: "ゆに", to: "UNI" }];
    const next: AppSettings = { ...local, voiceDictionary: words, voiceLanguage: "ja", voiceFillers: true,
      voiceModel: "small", voicePolish: true, voiceCue: "訂正", voiceSilence: false, readAloud: true };
    expect(saveChanges(prefs, next).ok).toBe(true);
    expect(loadSettings()).toEqual(next);
    expect(saveChanges(prefs, { ...prefs, voiceDictionary: [{ from: "old", to: "word" }] }).ok).toBe(false);
    expect(loadSettings()).toEqual(next);
    expect(applyResets(next, plannedResets(next, "audio"))).toEqual({ ...prefs, voiceDictionary: words });
  });
});

describe("マイクと声", () => {
  it("16ビットの上限、下限、前後の無音、短い入力、60秒の上限", () => {
    const data = new Float32Array(16000);
    data.set([-1.5, 1.5], 8000);
    const all = atob(encodeSpeech([data], false));
    expect(all.length).toBe(32000);
    expect(Array.from(all.slice(16000, 16004), (c) => c.charCodeAt(0))).toEqual([0, 128, 255, 127]);
    expect(atob(encodeSpeech([data], true)).length).toBe(19204);
    expect(() => encodeSpeech([new Float32Array(5000)], false)).toThrow("silent");
    expect(() => encodeSpeech([data.subarray(8000, 8100)], true)).toThrow("silent");
    expect(atob(encodeSpeech(Array(62).fill(data), false)).length).toBe(60 * 32000);
  });

  it("読み上げの途中で文や絵文字を不自然に切らず、外部の声を選ばない", () => {
    expect(replyParts("明日です。次の話。", 6)).toEqual(["明日です。", "次の話。"]);
    expect(replyParts("abcd\u{20bb7}e", 5)).toEqual(["abcd", "\u{20bb7}e"]);
    const cloud = { lang: "ja-JP", localService: false } as SpeechSynthesisVoice;
    const english = { lang: "en-GB", localService: true } as SpeechSynthesisVoice;
    const japanese = { lang: "ja_JP", localService: true } as SpeechSynthesisVoice;
    expect(localVoice([cloud, english], "今日は", "en")).toBeUndefined();
    expect(localVoice([cloud, english, japanese], "今日は", "en")).toBe(japanese);
    expect(localVoice([cloud, english, japanese], "Hello", "ja")).toBe(english);
  });
});
