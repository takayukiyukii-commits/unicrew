import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async (_command: string) => {}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/toast", () => ({ showToast: toast }));
vi.mock("@/lib/tauri", async (original) => ({ ...(await original<typeof import("@/lib/tauri")>()), isTauri: () => true }));
vi.mock("@/lib/voice-transcribe", async (original) => ({
  ...(await original<typeof import("@/lib/voice-transcribe")>()),
  findVoiceEngine: async () => ({ kind: "cloud", route: "openaiAudio" }),
}));
vi.mock("@/components/VoiceDialog", () => ({ VoiceDialog: () => <div data-testid="local-dialog" /> }));

import { ChatPane } from "@/components/ChatPane";
import { PushToTalk } from "@/components/PushToTalk";
import { VoiceInputButton } from "@/components/VoiceInputButton";
import { setLocale } from "@/lib/i18n";
import { registerPttTarget, resetPttTargetsForTest, type PttFocus, type PttTargetKind } from "@/lib/push-to-talk";
import { SETTINGS_KEY } from "@/lib/storage";
import type { Thread } from "@/lib/types";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
let agent: { mockReturnValue: (value: string) => unknown; mockRestore: () => void };
// 試験ではマイクを使わない（開こうとした回数だけを見る）
const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => {}));
let host: HTMLDivElement;
let root: Root;
let mark = "a";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const focusBox = () => { $("box").focus(); return document.activeElement === $("box"); };
const target = (focus: () => PttFocus = focusBox, kind: PttTargetKind = "office") => registerPttTarget("office", kind, () => true, () => mark, () => "会話", undefined, focus);

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  setLocale("ja");
  localStorage.clear();
  agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  mark = "a";
  document.body.innerHTML = `<div id="screen"><div data-ptt-id="office"><input id="inner"><textarea id="box"></textarea></div></div><input id="other"><div id="app"></div>`;
  host = $<HTMLDivElement>("app");
  root = createRoot(host);
  await act(async () => root.render(<><PushToTalk /><VoiceInputButton focusTarget={focusBox} setDraft={() => {}} /></>));
  $("box").focus();
});
afterEach(async () => {
  await act(async () => root.unmount());
  agent.mockRestore();
  resetPttTargetsForTest();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const key = (type: string, code: string, more: KeyboardEventInit = {}) =>
  act(async () => { window.dispatchEvent(new KeyboardEvent(type, { code, key: code === "AltRight" ? "Alt" : code, cancelable: true, ...more })); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tap = async (ms = 100, between?: () => void | Promise<void>) => {
  await key("keydown", "AltRight");
  await wait(ms);
  await between?.();
  await key("keyup", "AltRight");
  await wait(0);
};
const badge = () => host.querySelector('[data-testid="ptt-badge"]')?.textContent ?? "";
const opened = () => invoke.mock.calls.filter(([command]) => command === "start_voice_typing").length;

describe("右Alt の短押し", () => {
  it("送り先にカーソルを置いて、OS の音声入力を開く。マイクは開かず、札も出さない", async () => {
    target();
    $("box").blur();
    await tap(100, () => expect(badge()).toBe(""));
    expect(opened()).toBe(1);
    expect(document.activeElement).toBe($("box"));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(badge()).toContain("音声入力を始めました");
  });

  it.each<[PttTargetKind, boolean]>([["terminal", true], ["office", false], ["run", false]])(
    "「送信」と言うと送れる、と案内するのはターミナルだけ（%s）", async (kind, says) => {
      target(focusBox, kind);
      await tap();
      expect(opened()).toBe(1);
      expect(badge().includes("「送信」と言うと送ります")).toBe(says);
      expect(badge().includes("自分で送ってください")).toBe(!says);
    });

  it("499ms までは短押し、500ms からは今までどおり録音", async () => {
    target();
    await tap(499);
    expect(opened()).toBe(1);
    getUserMedia.mockClear();
    await tap(500);
    expect(opened()).toBe(1);
    expect(getUserMedia).toHaveBeenCalled();
  });

  it.each([
    ["ほかのキー", () => key("keydown", "Tab")],
    ["Esc", () => key("keydown", "Escape")],
    ["窓が外れた", () => act(async () => { window.dispatchEvent(new Event("blur")); })],
  ])("押している間に %s があれば開かない", async (_name, between) => {
    target();
    await tap(100, between);
    expect(opened()).toBe(0);
  });

  it("Ctrl と一緒（AltGr）では開かない", async () => {
    target();
    await key("keydown", "AltRight", { ctrlKey: true });
    await key("keyup", "AltRight");
    await wait(0);
    expect(opened()).toBe(0);
  });

  it.each([["pttTap を切った", WINDOWS, { pttTap: false }], ["Mac", MAC, {}]])("%s ときは、今までどおり何もしない", async (_name, os, saved) => {
    agent.mockReturnValue(os);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(saved));
    target();
    await tap();
    expect(opened()).toBe(0);
    expect(badge()).toBe("");
  });

  it.each([["local", '{"voiceInput":"local"}'], ["知らない値", '{"voiceInput":"cloud"}'], ["壊れた設定", "{"]])(
    "声を外へ出さない設定（%s）では、短押しでもマイクのボタンでも開かない", async (_name, saved) => {
      localStorage.setItem(SETTINGS_KEY, saved);
      target();
      await tap();
      expect(badge()).toContain("声は外へ送りません");
      await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="voice-input"]')!.click());
      await wait(0);
      expect(opened()).toBe(0);
    });

  it("「この端末で文字にする」の案内は、最初の1回だけ出す", async () => {
    localStorage.setItem(SETTINGS_KEY, '{"voiceInput":"local"}');
    target();
    await tap();
    expect(badge()).toContain("声は外へ送りません");
    await wait(7000);
    await tap();
    expect(badge()).toBe("");
    expect(opened()).toBe(0);
  });

  it("押した後、離す前に「この端末で文字にする」へ変えても開かない", async () => {
    target();
    await tap(100, () => localStorage.setItem(SETTINGS_KEY, '{"voiceInput":"local"}'));
    expect(opened()).toBe(0);
  });

  it("隠れた送り先・開いた窓の裏・許可の確認を待つ相手・送り先なしでは開かない", async () => {
    const off = target();
    await tap(100, () => { $("screen").className = "hidden"; });
    expect(badge()).toContain("いまはここに入れられません");
    $("screen").className = "";
    document.body.insertAdjacentHTML("beforeend", '<div id="dlg" role="dialog"></div>');
    await tap();
    $("dlg").remove();
    await tap(100, () => document.body.insertAdjacentHTML("beforeend", '<div id="dlg" role="dialog"></div>'));
    $("dlg").remove();
    off();
    const offWaiting = target(() => "waiting");
    await tap();
    expect(badge()).toContain("許可の確認");
    offWaiting();
    await tap();
    expect(badge()).toContain("入れる所が決まっていません");
    expect(opened()).toBe(0);
  });

  it("別の入力欄へ移った・同じ画面の別の欄で打っていた・相手が変わったときは、カーソルを動かさず開かない", async () => {
    target();
    const left = vi.fn();
    $("other").addEventListener("blur", left);
    await tap(100, () => $("other").focus());
    expect(badge()).toContain("別の欄に移っていた");
    expect(document.activeElement).toBe($("other"));
    expect(left).not.toHaveBeenCalled();
    $("inner").focus();
    await tap();
    expect(document.activeElement).toBe($("inner"));
    $("box").focus();
    await tap(100, () => { mark = "b"; });
    expect(badge()).toContain("入れる所が変わった");
    expect(opened()).toBe(0);
  });

  it("開けなかった理由を出す", async () => {
    target();
    invoke.mockRejectedValueOnce("窓を前に出せませんでした");
    await tap();
    expect(badge()).toContain("窓を前に出せませんでした");
  });
});

describe("マイクのボタン", () => {
  const press = async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="voice-input"]')!.click());
    await wait(0);
  };
  it("AI が許可の確認を待っている間は、開かずに理由を出す", async () => {
    await act(async () => root.render(<VoiceInputButton focusTarget={() => "waiting"} name="2番のターミナル" />));
    await press();
    expect(opened()).toBe(0);
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/許可の確認.*2番のターミナル/), "error");
  });
  it("設定が無ければ OS の音声入力、「この端末で文字にする」なら録音の窓を開く", async () => {
    await press();
    expect(opened()).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("自分で送ってください"));
    expect(host.querySelector('[data-testid="local-dialog"]')).toBeNull();
    localStorage.setItem(SETTINGS_KEY, '{"voiceInput":"local"}');
    await press();
    expect(opened()).toBe(1);
    expect(host.querySelector('[data-testid="local-dialog"]')).not.toBeNull();
  });

  it("前のチャットでは「送信」と言うと送れる、と案内する", async () => {
    const thread = {
      id: "t", title: "t", characterId: "", model: "sonnet", workspace: null, messages: [], createdAt: 1, updatedAt: 1,
      splitMode: false, conferenceMode: false, conferenceMaxRounds: 3,
    } as unknown as Thread;
    await act(async () => root.render(<ChatPane thread={thread} isStreaming={false} threadDrafts={{}} onSend={() => {}} onAbort={() => {}} />));
    await press();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("「送信」と言うと送ります"));
  });
});
