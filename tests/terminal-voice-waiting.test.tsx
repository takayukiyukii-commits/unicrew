import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const pty = vi.hoisted(() => ({ written: [] as string[], opened: 0 }));
vi.mock("@/lib/pty", async (original) => ({
  ...await original<typeof import("@/lib/pty")>(),
  ptyOpen: async () => { pty.opened++; return 1; },
  ptyWriteText: async (_id: string, text: string) => { pty.written.push(text); },
  ptyKill: async () => {}, ptyResize: async () => {}, onPtyData: async () => () => {}, onPtyExit: async () => () => {},
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => undefined }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows", version: () => "10.0.26200" }));
vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, pathExists: async () => true, defaultWorkspacePath: async () => "D:/work",
}));
// 端末の描画は試さない。画面の行と、端末に入った文字・押したキーの受け口だけを持つ
const term = vi.hoisted(() => ({ screen: [] as string[], data: (_d: string) => {}, key: (_e: KeyboardEvent): boolean => true }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    unicode = {};
    parser = { registerCsiHandler: () => ({ dispose() {} }) };
    buffer = {
      active: {
        type: "normal", viewportY: 0, baseY: 0, cursorX: 0, cursorY: 0, get length() { return term.screen.length; },
        getLine: (i: number) => ({ translateToString: () => term.screen[i] ?? "", getCell: () => undefined }),
      },
      onBufferChange: () => ({ dispose() {} }),
    };
    onData(fn: (d: string) => void) { term.data = fn; return { dispose() {} }; }
    attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean) { term.key = fn; }
    constructor() {
      return new Proxy(this, { get: (self, key) => key in self ? self[key as keyof typeof self] : key === "textarea" ? undefined : () => ({ dispose() {} }) });
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } } }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { constructor() { throw new Error("試験では使わない"); } } }));

import { InteractiveTerminal } from "@/components/InteractiveTerminal";
import { setLocale } from "@/lib/i18n";
import { getNotices, resetNoticesForTest } from "@/lib/notices";
import { registerPttTarget, resetPttTargetsForTest } from "@/lib/push-to-talk";
import { armVoiceSend, disarmVoiceSend, VOICE_SEND_WINDOW_MS } from "@/lib/voice-send";

const ASKING = ["Do you want to proceed?", "❯ 1. Yes", "  2. No"];
let root: Root;
let host: HTMLDivElement;
let now = 0;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
  localStorage.clear();
  setLocale("ja");
  resetNoticesForTest();
  resetPttTargetsForTest();
  registerPttTarget("pane:a", "terminal", () => true, undefined, () => "2番のターミナル");
  pty.written = [];
  pty.opened = 0;
  term.screen = [];
  term.data = () => {};
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<InteractiveTerminal workspace="D:/work" paneKey="a" kind="claude" />));
  await act(async () => { await vi.waitFor(() => expect(pty.opened).toBe(1), 4000); });
  now = performance.now() + 60_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  armVoiceSend();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  disarmVoiceSend();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const speak = (d: string) => act(async () => { now += 5000; term.data(d); });
const type = (d: string, code: string, keyCode: number) => act(async () => {
  now += 5000;
  term.key(new KeyboardEvent("keydown", { key: d === "\r" ? "Enter" : d, code, keyCode }));
  term.data(d);
});

it("確認が出ていなければ、話した文字を入れて「送信」で送る", async () => {
  await speak("見出しを直して。送信。");
  expect(pty.written).toEqual(["見出しを直して。\r"]);
  expect(getNotices()).toHaveLength(0);
});

it("許可の確認が出ている間は、話した文字も Enter も入れず、案内を1枚だけ出す", async () => {
  await speak("見出しを");
  term.screen = ASKING;
  for (const said of ["直して。送信。", "1", "送信", "\r"]) await speak(said);
  expect(pty.written).toEqual(["見出しを"]);
  expect(getNotices()).toHaveLength(1);
  expect(getNotices()[0].body).toContain("許可の確認");
  expect(getNotices()[0].body).toContain("2番のターミナル");
  // 答えて確認が消えたら、また入る。止めた言葉は混ざらない
  term.screen = ["> "];
  await speak("続けて。送信。");
  expect(pty.written.slice(1)).toEqual(["続けて。\r"]);
});

it("返事の本文に「Approve」などがあるだけなら、話した文字は入る（Enter には変えない）", async () => {
  term.screen = ["Approve で進めます。Do you want to use A or B?", "> "];
  await speak("Bで");
  await speak("送信");
  expect(pty.written).toEqual(["Bで", "送信"]);
  expect(getNotices()).toHaveLength(0);
});

it("話し続けている間は、5分を過ぎても「送信」と守りが切れない。手で打つだけなら切れる", async () => {
  let clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  armVoiceSend();
  for (let i = 0; i < 3; i++) { clock += VOICE_SEND_WINDOW_MS - 1; await speak("続き"); }
  term.screen = ASKING;
  await speak("1");
  expect(pty.written).toEqual(["続き", "続き", "続き"]);
  term.screen = ["> "];
  clock += VOICE_SEND_WINDOW_MS - 1;
  await type("a", "KeyA", 65);
  clock += 2;
  await speak("送信");
  expect(pty.written.slice(3)).toEqual(["a", "送信"]);
});

it("確認が出ている間も、手で押したキーの答えは通す", async () => {
  term.screen = ASKING;
  await type("1", "Digit1", 49);
  await type("１", "Digit1", 229);
  await type("\r", "Enter", 13);
  await act(async () => { now += 5000; term.data("\x1b[B"); term.data("\x1b"); });
  expect(pty.written).toEqual(["1", "１", "\r", "\x1b[B", "\x1b"]);
  expect(getNotices()).toHaveLength(0);
});

it("確認が出ている間も、右クリックなどの貼り付けは通す", async () => {
  term.screen = ASKING;
  const paste = Object.assign(new Event("paste"), { clipboardData: { getData: () => "いいえ、先に試験を" } });
  await act(async () => {
    now += 5000;
    host.querySelectorAll("div").forEach((el) => el.dispatchEvent(paste));
    term.data("いいえ、先に試験を");
  });
  expect(pty.written).toEqual(["いいえ、先に試験を"]);
});

it("手で「送信」と打っても、確認が出ている間は Enter に変えない", async () => {
  term.screen = ASKING;
  await type("送信", "Enter", 229);
  expect(pty.written).toEqual(["送信"]);
});

it("音声入力を使っていなければ、確認が出ていても文字を止めない", async () => {
  disarmVoiceSend();
  term.screen = ASKING;
  await speak("1");
  expect(pty.written).toEqual(["1"]);
});
