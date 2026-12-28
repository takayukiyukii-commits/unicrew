// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  armVoiceSend,
  cutVoiceSend,
  disarmVoiceSend,
  isHandKey,
  isVoiceSendArmed,
  stripVoiceSend,
  VOICE_SEND_WINDOW_MS,
} from "./voice-send";

describe("stripVoiceSend", () => {
  it("最後の「送信」と句読点を取り除く", () => {
    expect(stripVoiceSend("ファイルを直して。送信。")).toBe("ファイルを直して。");
    expect(stripVoiceSend("ファイルを直して 送信")).toBe("ファイルを直して");
    expect(stripVoiceSend("直して送信してください。")).toBe("直して");
    expect(stripVoiceSend("送信")).toBe("");
  });
  it("途中の「送信」では送らない", () => {
    expect(stripVoiceSend("送信ボタンを直して")).toBeNull();
    expect(stripVoiceSend("送信の仕組みを教えて。")).toBeNull();
    expect(stripVoiceSend("こんにちは")).toBeNull();
  });
});

describe("cutVoiceSend", () => {
  it("1回で届いたら本文だけ流して送る", () => {
    expect(cutVoiceSend("", "直して。送信。")).toEqual({
      forward: "直して。",
      backspaces: 0,
      send: true,
    });
  });
  it("「送」が先に届いていたら、その1文字を消してから送る", () => {
    expect(cutVoiceSend("直して。送", "信。")).toEqual({
      forward: "",
      backspaces: 1,
      send: true,
    });
  });
  it("送信でなければそのまま流す", () => {
    expect(cutVoiceSend("", "こんにちは")).toEqual({
      forward: "こんにちは",
      backspaces: 0,
      send: false,
    });
  });
});

describe("arm", () => {
  it("マイクを押してから一定時間だけ有効", () => {
    disarmVoiceSend();
    expect(isVoiceSendArmed(1000)).toBe(false);
    armVoiceSend(1000);
    expect(isVoiceSendArmed(1000 + VOICE_SEND_WINDOW_MS - 1)).toBe(true);
    expect(isVoiceSendArmed(1000 + VOICE_SEND_WINDOW_MS)).toBe(false);
    disarmVoiceSend();
  });
});

it("手で押したキーと、音声入力が付ける印を見分ける", () => {
  const key = (key: string, code: string, keyCode: number) => isHandKey({ key, code, keyCode });
  expect(key("1", "Digit1", 49)).toBe(true);
  expect(key("Enter", "Enter", 13)).toBe(true);
  // 日本語入力がオンのまま打った 1／キーの場所が付かない画面のキーボード
  expect(key("Process", "Digit1", 229)).toBe(true);
  expect(key("1", "", 49)).toBe(true);
  expect(key("Process", "", 229)).toBe(false);
  expect(key("は", "", 231)).toBe(false);
  // 右Alt（音声入力を開くキー）を押しただけでは、手で打ったことにしない
  expect(key("Alt", "AltRight", 18)).toBe(false);
});
