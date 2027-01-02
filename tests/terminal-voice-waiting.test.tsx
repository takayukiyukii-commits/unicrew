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
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (cmd: string) => cmd === "default_shell" ? { program: "powershell.exe", args: [], label: "PowerShell" } : undefined }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows", version: () => "10.0.26200" }));
vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, pathExists: async () => true, defaultWorkspacePath: async () => "D:/work",
}));
// 端末の描画は試さない。画面の行と、端末に入った文字・押したキーの受け口だけを持つ
const term = vi.hoisted(() => ({ screen: [] as string[], wrapped: [] as number[], data: (_d: string) => {}, title: (_t: string) => {}, key: (_e: KeyboardEvent): boolean => true }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    unicode = {};
    parser = { registerCsiHandler: () => ({ dispose() {} }) };
    buffer = {
      active: {
        type: "normal", viewportY: 0, baseY: 0, cursorX: 0, get cursorY() { return term.screen.findLastIndex(Boolean); }, get length() { return term.screen.length; },
        getLine: (i: number) => ({ isWrapped: term.wrapped.includes(i), translateToString: () => term.screen[i] ?? "", getCell: () => undefined }),
      },
      onBufferChange: () => ({ dispose() {} }),
    };
    onData(fn: (d: string) => void) { term.data = fn; return { dispose() {} }; }
    onTitleChange(fn: (t: string) => void) { term.title = fn; return { dispose() {} }; }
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
  term.wrapped = [];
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

it("返事の本文に「Approve」などがあるだけなら、話した文字は入り、「送信」で送れる", async () => {
  term.screen = ["Approve で進めます。Do you want to use A or B?", "> "];
  await speak("Bで");
  await speak("送信");
  expect(pty.written).toEqual(["Bで", "\r"]);
  expect(getNotices()).toHaveLength(0);
});

it("Codex の状態の行に「Approve for me」が出ていても「送信」で送れる。許可の画面では何も入れない", async () => {
  await act(async () => root.render(<InteractiveTerminal workspace="D:/work" paneKey="a" kind="shell" cliId="codex" />));
  const status = "  gpt-6.3 high · Approve for me · 97% left";
  term.screen = ["• Done", "", "› Ask Codex to do anything", "", status];
  await speak("続きをお願いします。送信。");
  expect(pty.written).toEqual(["続きをお願いします。\r"]);
  term.screen = ["  Would you like to run the following command?", "", "› 1. Yes, proceed (y)", "  2. No (esc)", "", "  Press enter to confirm or esc to cancel"];
  await speak("続けて、送信");
  expect(pty.written).toHaveLength(1);
  expect(getNotices()).toHaveLength(1);
});

it("止まったときの画面が許可の確認なら「確認待ち」、返事や前に送った文にそれらしい字があるだけなら「終わった」と知らせる", async () => {
  const idle = vi.fn();
  const stop = vi.fn();
  await act(async () => root.render(<InteractiveTerminal workspace="D:/work" paneKey="a" kind="claude" onClaudeIdle={idle} onClaudeStop={stop} />));
  const rule = "─".repeat(40);
  const seen: [waiting: boolean, idle: number][] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    for (const screen of [
      ["● Approve のボタンを直しました。許可しますか、の文も直しています", "", rule, "❯ ", rule],
      ["❯ 1. 見出しを直して", "  2. 本文も直して", "", "● 直しました", "", rule, "❯ ", rule],
      ASKING,
    ]) {
      idle.mockClear();
      stop.mockClear();
      term.screen = screen;
      await act(async () => { term.title("◐ 仕事"); vi.advanceTimersByTime(5_000); term.title("✳ 仕事"); vi.advanceTimersByTime(3_000); });
      seen.push([stop.mock.calls[0]?.[0].waiting, idle.mock.calls.length]);
    }
  } finally {
    vi.useRealTimers();
  }
  expect(seen).toEqual([[false, 1], [false, 1], [true, 0]]);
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
  for (const screen of [ASKING, ["どちらにしますか？", "❯ 1. 全部消して作り直す", "  2. 残して直す"]]) {
    term.screen = screen;
    pty.written = [];
    await type("送信", "Enter", 229);
    expect(pty.written).toEqual(["送信"]);
  }
});

it("返事が番号の並びで始まっていても、入力欄が出ていれば話した文字は入り、「送信」で送れる", async () => {
  term.screen = ["● 1. 見出しを直しました", "  2. 本文を直しました", "", "─".repeat(40), "❯ ", "─".repeat(40)];
  await speak("続けて。送信。");
  expect(pty.written).toEqual(["続けて。\r"]);
  expect(getNotices()).toHaveLength(0);
});

it("音声入力を使っていなければ、確認が出ていても文字を止めない", async () => {
  disarmVoiceSend();
  term.screen = ASKING;
  await speak("1");
  expect(pty.written).toEqual(["1"]);
});

it("パスワードを聞かれて打った文字は相手に届き、上の帯には出ない。ふつうの指示は出る", async () => {
  term.screen = ["> "];
  await type("ssh user@host", "KeyS", 83);
  await type("\r", "Enter", 13);
  expect(host.textContent).toContain("ssh user@host");
  // 狭い枠では、聞いている行が折り返す
  term.screen = ["Enter passphrase for key '/home/taro", "/.ssh/id_ed25519':", ""];
  term.wrapped = [1];
  for (const [d, code, key] of [["S3cret-pass!", "KeyS", 83], ["\r", "Enter", 13]] as const) await type(d, code, key);
  expect(pty.written.join("")).toBe("ssh user@host\rS3cret-pass!\r");
  expect(host.textContent).not.toContain("S3cret-pass!");
  expect(host.textContent).toContain("ssh user@host");
  // 小さい枠で場所がとても長いと、聞いている文の頭（パスフレーズの言葉）は画面の上へ流れている
  term.screen = ["PS D:\\work> ssh-add", "Enter passphrase for D:\\work", ...Array<string>(28).fill("\\prod"), "\\id_ed25519: "];
  term.wrapped = term.screen.map((_, i) => i).slice(2);
  for (const [d, code, key] of [["L0ng-path!", "KeyL", 76], ["\r", "Enter", 13]] as const) await type(d, code, key);
  expect(pty.written.join("")).toContain("L0ng-path!\r");
  expect(host.textContent).not.toContain("L0ng-path!");
  // 話した「送信」でも Enter を押さない
  await speak("送信");
  expect(pty.written.at(-1)).toBe("\r");
  expect(pty.written).toHaveLength(4 + 2);
  term.screen = ["taro@host:~$ "];
  term.wrapped = [];
  await type("ls -la\r", "KeyL", 76);
  expect(host.textContent).toContain("ls -la");
});

it("シェルのペインでは、打った文が画面に映っていなければ、聞き方の言葉によらず上の帯に出さない。AI のペインは出す", async () => {
  const pane = async (cliId?: string) => {
    await act(async () => root.render(<InteractiveTerminal key={cliId ?? "shell"} workspace="D:/work" paneKey="a" kind="shell" cliId={cliId} />));
    await act(async () => { await vi.waitFor(() => expect(pty.opened).toBe(cliId ? 3 : 2), 4000); });
  };
  const send = async (text: string) => { await type(text, "KeyA", 65); await type("\r", "Enter", 13); };
  await pane();
  term.screen = ["PS D:\\work> .\\login.ps1"];
  await send(".\\login.ps1");
  term.screen = ["PS D:\\work> .\\login.ps1", "合言葉は？ "];
  await send("S3cret-pass!");
  expect(pty.written.join("")).toContain("S3cret-pass!\r");
  expect(host.textContent).toContain(".\\login.ps1");
  expect(host.textContent).not.toContain("S3cret-pass!");
  // 映る質問の答えは出る
  term.screen = ["PS D:\\work> .\\login.ps1", "Project name: my-app"];
  await send("my-app");
  expect(host.textContent).toContain("my-app");
  // AI の入力欄は、描くのが遅れることがある
  await pane("codex");
  term.screen = ["› "];
  await send("見出しを直して");
  expect(host.textContent).toContain("見出しを直して");
});

it("画面の上へ流れた長い行は、いま打っている行のときだけ頭から読む", async () => {
  registerPttTarget("pane:a", "terminal", () => true, undefined, () => "2番のターミナル");
  // 上に流れた別の行の「Approved」は、いまの質問とは関係が無い
  term.screen = ["{\"status\":\"Approved\",", ...Array<string>(24).fill("xxxxxxxx"), "どれを直しますか"];
  term.wrapped = term.screen.map((_, i) => i).slice(1, -1);
  await speak("見出しを。送信。");
  expect(pty.written).toEqual(["見出しを。\r"]);
});
