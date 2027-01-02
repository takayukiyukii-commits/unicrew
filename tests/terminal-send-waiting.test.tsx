import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// 端末への書き込みを、どのペインに・何を送ったかで数える。画面は本物の xterm に文字を流して作る
const pty = vi.hoisted(() => ({
  written: [] as { pane: string; text: string }[],
  opened: [] as string[],
  feed: new Map<string, (bytes: Uint8Array) => void>(),
  exit: new Map<string, () => void>(),
  /** 描き終わりの知らせが来ない（画面を読み切れない） */
  stuck: false,
  onWrite: undefined as ((pane: string, text: string) => void) | undefined,
}));
vi.mock("@/lib/pty", async (original) => ({
  ...await original<typeof import("@/lib/pty")>(),
  ptyOpen: async ({ id }: { id: string }) => { pty.opened.push(id.replace("term-", "")); return 1; },
  ptyWriteText: async (id: string, text: string) => {
    const pane = id.replace("term-", "");
    pty.written.push({ pane, text });
    pty.onWrite?.(pane, text);
  },
  ptyKill: async () => {}, ptyResize: async () => {},
  onPtyData: async (id: string, cb: (bytes: Uint8Array) => void) => { pty.feed.set(id.replace("term-", ""), cb); return () => {}; },
  onPtyExit: async (id: string, cb: (info: { code: number | null; success: boolean | null }) => void) => {
    pty.exit.set(id.replace("term-", ""), () => cb({ code: 0, success: true }));
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (name: string) => name === "default_shell" ? { program: "powershell.exe", args: [], label: "PowerShell" } : undefined }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows", version: () => "10.0.26200" }));
vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, pathExists: async () => true, defaultWorkspacePath: async () => "D:/work",
}));
vi.mock("@xterm/xterm", async (original) => {
  const real = await original<typeof import("@xterm/xterm")>();
  return { ...real, Terminal: class extends real.Terminal {
    open() {}
    write(data: string | Uint8Array, done?: () => void) { super.write(data, pty.stuck ? undefined : done); }
  } };
});
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } } }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { constructor() { throw new Error("試験では使わない"); } } }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));
vi.mock("@/components/RunPane", () => ({ default: () => null }));
vi.mock("@/components/WorkGuards", () => ({
  useWorkGuards: () => ({ crashedKeys: ["a"], dismissCrash() {}, dismissCrashKey() {} }),
  CrashBanner: ({ onPick }: { onPick: (key: string) => void }) => <button data-pick onClick={() => onPick("a")}>前の会話を選ぶ</button>,
}));

import { TerminalPanes } from "@/components/TerminalPanes";
import type { SelectTerminal } from "@/lib/staff-terminal";
import { setLocale } from "@/lib/i18n";
import { getNotices, resetNoticesForTest } from "@/lib/notices";
import { deliverPtt, focusPtt, resetPttTargetsForTest } from "@/lib/push-to-talk";
import { requestResumePane } from "@/lib/office/run-resume";

/** 行を、1行ずつ場所を指定して描く（全画面の CLI の描き方） */
const draw = (...lines: string[]) => "\x1b[2J" + lines.map((line, i) => `\x1b[${i + 2};1H${line}`).join("");
const CODEX_ASK = draw(
  "  Would you like to run the following command?", "", "  Reason: test", "", "  $ Set-Content -Path made.txt -Value x", "", "",
  "\x1b[36;1m› 1. Yes, proceed (y)\x1b[0m",
  "  2. Yes, and don't ask again for commands that start with `Set-Content` (p)",
  "  3. No, and tell Codex what to do differently (esc)", "", "  Press enter to confirm or esc to cancel",
);
const CODEX_IDLE = draw("✔ You approved codex to run Set-Content -Path made.txt -Value x this time", "", "• 作りました", "", "› Ask Codex to do anything");
const CLAUDE_ASK = draw(" Do you want to create made.txt?", " \x1b[36m❯ 1. Yes\x1b[0m", "   2. Yes, allow all edits during this session (shift+tab)", "   3. No", "", " Esc to cancel · Tab to amend");
const QUESTION = draw("どちらにしますか？", "", "\x1b[36m❯ 1. 全部消して作り直す\x1b[0m", "  2. 残して直す", "  3. Type something.", "", "Enter to select · ↑/↓ to navigate · Esc to cancel");
const CLAUDE_IDLE = draw("● できました", "", "─".repeat(80), "❯ ", "─".repeat(80), "  ⏸ manual mode on");

let root: Root;
let host: HTMLDivElement;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label*="${label}"]`)!;
const sentTo = (pane: string) => pty.written.filter((w) => w.pane === pane).map((w) => w.text);
const settle = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
/** 画面の描き直しは act を抜けたときに起きるので、細かく区切って待つ */
const until = async (check: () => boolean) => {
  for (let i = 0; i < 300 && !check(); i++) await settle(30);
  expect(check()).toBe(true);
};
const bytes = (text: string) => new TextEncoder().encode(text);
/** 届いた文を、すぐ入力欄に出す AI。Enter で入力欄が空く */
const echo = (pane: string, text: string) => pty.feed.get(pane)?.(bytes(`\x1b[22;1H\x1b[2K${text === "\r" ? "" : text}`));
/**
 * 届いた文を少しずつ描く AI（Codex）。描き終わる前と、描いた直後（0.12秒）に届いた Enter は改行になり、始まらない。
 * 戻り値：始まった文と、改行になった Enter の数
 */
const slowAi = (pane: string, perTick: number) => {
  const got = { started: [] as string[], newlines: 0 };
  let box = "", left = "", lastAt = 0;
  const timer = setInterval(() => {
    if (!left) return;
    const part = left.slice(0, perTick);
    left = left.slice(perTick);
    box += part;
    lastAt = Date.now();
    pty.feed.get(pane)?.(bytes(part));
  }, 20);
  stops.push(() => clearInterval(timer));
  const before = pty.onWrite!;
  pty.onWrite = (to, text) => {
    if (to !== pane) return before(to, text);
    if (text !== "\r") left += text;
    else if (left || Date.now() - lastAt < 120) got.newlines += 1;
    else { got.started.push(box); box = ""; pty.feed.get(pane)?.(bytes("\r\n\r\n")); }
  };
  return got;
};
const stops: (() => void)[] = [];
/** 端末の出力を届けて、画面に描き終わるまで待つ */
const show = async (pane: string, ...chunks: string[]) => {
  await act(async () => { for (const chunk of chunks) pty.feed.get(pane)!(bytes(chunk)); });
  await settle(60);
};
const open = async (...panes: { key: string; kind: "claude" | "shell"; cliId?: string }[]) => {
  localStorage.setItem("unicrew.terminal.layout.v1", JSON.stringify({ pages: [{ id: "p1", panes }], activePageId: "p1" }));
  await act(async () => root.render(<TerminalPanes workspace="D:/work" />));
  await act(async () => { await vi.waitFor(() => expect([...pty.opened].sort()).toEqual(panes.map((p) => p.key).sort()), 4000); });
};
const box = () => host.querySelector<HTMLInputElement>('input[placeholder*="同時に送る内容"]')!;
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), text);
  box().dispatchEvent(new Event("input", { bubbles: true }));
});
const pressEnter = () => act(async () => { box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
/** 送り終わると、送信のボタンがまた押せるようになる */
const sent = () => until(() => !sendButton().disabled);
const enter = async () => { await pressEnter(); await sent(); };
const broadcast = async (text: string) => {
  if (!box()) await act(async () => button("一斉送信").click());
  await type(text);
  await enter();
};
const sendButton = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => /件へ送信/.test(b.textContent ?? ""))!;
/** もう一度送るときの案内（欄の下に出る） */
const left = () => host.querySelector("[data-broadcast-note]")?.textContent ?? "";
const notice = () => [...getNotices().map((n) => n.body), left()].filter(Boolean).join("\n");
/** 右下の知らせだけ */
const toast = () => getNotices().map((n) => n.body).join("\n");
/** 送り先の選び（欄の下のボタン） */
const chip = (n: number) => act(async () => [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) => b.textContent?.startsWith(`${n}. `))!.click());
/** ターミナルごと隠れている・ほかの画面が重なっている */
let hidden = false;
const closePane = async (key: string) => {
  localStorage.setItem("unicrew.settings.v2", JSON.stringify({ confirmTerminalClose: false }));
  const before = host.querySelectorAll("[data-pane-key]").length;
  await act(async () => host.querySelector<HTMLButtonElement>(`[data-close-pane="${key}"]`)!.click());
  expect(host.querySelectorAll("[data-pane-key]")).toHaveLength(before - 1);
};

beforeEach(() => {
  hidden = false;
  document.elementFromPoint = () => hidden ? document.body : box();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
  localStorage.clear();
  setLocale("ja");
  resetNoticesForTest();
  resetPttTargetsForTest();
  pty.written = [];
  pty.opened = [];
  pty.feed.clear();
  pty.exit.clear();
  pty.stuck = false;
  pty.onWrite = echo;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const CODEX = { key: "b", kind: "shell" as const, cliId: "codex" };

it.each([["Codex の許可の確認", CODEX_ASK], ["Claude の許可の確認", CLAUDE_ASK], ["番号つきの質問", QUESTION]])(
  "一斉送信は、%s が出ている端末に1文字も送らず、もう1枚には文と Enter を分けて送る", async (_name, asking) => {
    await open({ key: "a", kind: "claude" }, CODEX);
    await show("a", CLAUDE_IDLE);
    await show("b", asking);
    await broadcast("copyの文を直して");
    expect(sentTo("b")).toEqual([]);
    expect(sentTo("a")).toEqual(["copyの文を直して", "\r"]);
    expect(notice()).toContain("1件のターミナルへ送信しました");
    expect(notice()).toContain("確認待ちの 1 件（2番）には送っていません");
  });

it("細いペインで言葉の途中で折り返していても、パスワードの問いかけと、手の空いたシェルを見分ける", async () => {
  await open({ key: "a", kind: "shell" }, { key: "b", kind: "shell" });
  // 80桁の端末で、「passw｜ord:」と、フォルダーの名前の途中で折り返す
  const host80 = `taro@${"a".repeat(80 - "taro@.example.org's passw".length)}.example.org`;
  await show("a", `PS D:\\work> ssh ${"x".repeat(20)}\r\n${host80}'s password: `);
  await show("b", `Approve the change?\r\n  1. Yes\r\n  2. No\r\nPS D:\\${"長い名前のフォルダー\\".repeat(5)}> `);
  await broadcast("ls");
  expect(sentTo("a")).toEqual([]);
  expect(sentTo("b")).toEqual(["ls", "\r"]);
  expect(notice()).toContain("確認待ちの 1 件（1番）には送っていません");
});

it("確認待ちで送らなかった端末には、答えた後にもう一度押すだけで、そこにだけ届く", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  await broadcast("copyの文を直して");
  expect(box().value).toBe("copyの文を直して");
  expect(sendButton().textContent).toContain("1件へ送信");
  expect(notice()).toContain("画面で答えてから、このページでもう一度送信を押すと、そこにだけ届きます。");
  // まだ答えていなければ、もう一度押しても何も届かない
  await enter();
  expect(pty.written.map((w) => w.pane)).toEqual(["a", "a"]);
  await show("b", CODEX_IDLE);
  await enter();
  expect(sentTo("b")).toEqual(["copyの文を直して", "\r"]);
  expect(sentTo("a")).toHaveLength(2);
  // 全部に届いたら文は消え、送り先は全部に戻る
  expect(box().value).toBe("");
  expect(sendButton().textContent).toContain("2件へ送信");
});

it("もう一度送るときの案内は、送信のボタンに重ならない欄の下に、文を変えるか送るまで出しておく", async () => {
  await open({ key: "a", kind: "claude" }, CODEX, { key: "c", kind: "claude" });
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  await show("c", CLAUDE_IDLE);
  const GUIDE = "確認待ちの 1 件（2番）には送っていません。画面で答えてから、このページでもう一度送信を押すと、そこにだけ届きます。";
  await broadcast("1つ目");
  expect(left()).toBe("2件のターミナルへ送信しました。 " + GUIDE);
  expect(getNotices()).toEqual([]);
  // まだ答えていなければ、押しても同じ案内が残る
  await enter();
  expect(left()).toBe(GUIDE);
  // 文を変えると全部へ送り直すので、「そこにだけ届く」とは言わない
  await type("2つ目");
  expect(left()).toBe("");
  await enter();
  expect(left()).toContain(GUIDE);
  // 番号は並びの順。並びが変わったら出さない
  await closePane("c");
  expect(left()).toBe("");
  await show("b", CODEX_IDLE);
  await enter();
  expect(sentTo("b")).toEqual(["2つ目", "\r"]);
  expect(left()).toBe("");
  expect(notice()).toBe("1件のターミナルへ送信しました。");
  // 送る相手を自分で選び直したら、「そこにだけ届く」とは言わない
  await show("b", CODEX_ASK);
  await broadcast("3つ目");
  expect(left()).toContain(GUIDE);
  await chip(2);
  expect(sendButton().textContent).toContain("0件へ送信");
  expect(left()).toBe("");
});

/** 1番がゆっくり描いている間に何かをして、送り終わるまで待つ（2番は確認待ち） */
const whileSending = async (act_: () => Promise<unknown>) => {
  slowAi("a", 6);
  if (!box()) await act(async () => button("一斉送信").click());
  await type(LONG);
  await pressEnter();
  await settle(200);
  await act_();
  await until(() => notice() !== "");
};
it("送っている間に送り先を増やしたら、「そこにだけ届く」とは言わない", async () => {
  await open({ key: "a", kind: "claude" }, CODEX, { key: "c", kind: "claude" });
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  await show("c", CLAUDE_IDLE);
  await act(async () => button("一斉送信").click());
  await chip(3);
  expect(sendButton().textContent).toContain("2件へ送信");
  await whileSending(() => chip(3));
  expect(box().value).toBe(LONG);
  expect(sendButton().textContent).toContain("2件へ送信");
  expect(notice()).toContain("確認待ちの 1 件（2番）には送っていません。");
  expect(notice()).not.toContain("そこにだけ");
}, 20_000);

it("送っている間にターミナルを閉じたら、番号はいまの並びで言う", async () => {
  await open({ key: "x", kind: "claude" }, { key: "a", kind: "claude" }, CODEX);
  await show("x", CLAUDE_IDLE);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  await act(async () => button("一斉送信").click());
  await chip(1);
  await whileSending(() => closePane("x"));
  expect(left()).toContain("確認待ちの 1 件（2番）には送っていません。画面で答えてから、このページでもう一度送信を押すと、そこにだけ届きます。");
  expect(sendButton().textContent).toContain("1件へ送信");
}, 20_000);

it("送り終わったときに欄が見えていなければ（ターミナルを隠した・ほかの画面が重なった）、右下には送っていないことだけを知らせる", async () => {
  await open({ key: "a", kind: "claude" }, CODEX, { key: "c", kind: "claude" });
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  await show("c", CLAUDE_IDLE);
  await act(async () => button("一斉送信").click());
  await chip(3);
  await whileSending(async () => { hidden = true; });
  expect(toast()).toBe("1件のターミナルへ送信しました。\n確認待ちの 1 件（2番）には送っていません。");
  // もう一度押してもらう案内は、戻ると欄の下にある。送り先を増やすと、どこにも残らない
  hidden = false;
  expect(left()).toContain("（2番）には送っていません。画面で答えてから、このページでもう一度送信を押すと、そこにだけ届きます。");
  await chip(3);
  expect(sendButton().textContent).toContain("2件へ送信");
  expect(notice()).not.toContain("そこにだけ");
}, 20_000);

it("送っている間に一斉送信の欄を閉じたら、確認待ちで送らなかったことは右下に知らせる", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  slowAi("a", 6);
  await act(async () => button("一斉送信").click());
  await type(LONG);
  await pressEnter();
  await settle(200);
  await act(async () => button("一斉送信").click());
  expect(box()).toBeNull();
  await until(() => getNotices().length > 0);
  expect(toast()).toBe("1件のターミナルへ送信しました。\n確認待ちの 1 件（2番）には送っていません。");
  // 開き直すと、文も、もう一度押してもらう案内も残っている
  await act(async () => button("一斉送信").click());
  expect(box().value).toBe(LONG);
  expect(left()).toContain("確認待ちの 1 件（2番）には送っていません。画面で答えてから、このページでもう一度送信を押すと、そこにだけ届きます。");
  expect(sendButton().textContent).toContain("1件へ送信");
}, 20_000);

it("送らなかった端末があっても、文を書き換えれば、次は全部の端末に送る", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  await broadcast("1つ目");
  await show("b", CODEX_IDLE);
  await broadcast("2つ目");
  expect(sentTo("a")).toEqual(["1つ目", "\r", "2つ目", "\r"]);
  expect(sentTo("b")).toEqual(["2つ目", "\r"]);
});

it("一斉送信は、開いたらそのまま書ける。担当のページから戻ったときは、打っていた所から移さない", async () => {
  const select = React.createRef<SelectTerminal>();
  await open({ key: "a", kind: "claude" }, CODEX);
  await act(async () => root.render(<TerminalPanes workspace="D:/work" selectTerminal={select} />));
  const press = () => act(async () => { button("一斉送信").focus(); button("一斉送信").click(); });
  await press();
  expect(document.activeElement).toBe(box());
  await type("書きかけ");
  await press();
  expect(box()).toBeNull();
  await press();
  expect(document.activeElement).toBe(box());
  expect(box().value).toBe("書きかけ");

  // 担当のページでは欄が消え、戻ると出直す
  await act(async () => { select.current!({ staffId: "s", staffName: "担当", createdAt: 1, target: { id: "chat", name: "試し", workspace: "D:/A", root: null, branch: null } }); });
  expect(box()).toBeNull();
  const outside = document.createElement("textarea");
  document.body.append(outside);
  stops.push(() => outside.remove());
  outside.focus();
  await act(async () => { select.current!(null); });
  expect(box().value).toBe("書きかけ");
  expect(document.activeElement).toBe(outside);
  expect(pty.written).toEqual([]);
});

it("送っている間に打ち始めた次の文は消えず、次は全部の端末に送る", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  if (!box()) await act(async () => button("一斉送信").click());
  await type("1つ目");
  await pressEnter();
  await type("2");
  await sent();
  expect(box().value).toBe("2");
  expect(sendButton().textContent).toContain("2件へ送信");
  // もう一度押しても前の文は届かないので、そうは案内しない
  expect(notice()).toContain("確認待ちの 1 件（2番）には送っていません。次の文を書き始めていたので、送った文は欄に戻していません。");
});

it("全部の端末が確認待ちなら、どこにも送らず、送ったとも言わない", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_ASK);
  await show("b", CODEX_ASK);
  await broadcast("copyの文を直して");
  expect(pty.written).toEqual([]);
  expect(notice()).toContain("確認待ちの 2 件（1, 2番）には送っていません");
  expect(notice()).not.toContain("送信しました");
});

it("文を入れた直後に確認が出たら、Enter を押さずに知らせる", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_IDLE);
  pty.onWrite = (pane, text) => pane === "b" ? pty.feed.get("b")!(bytes(CODEX_ASK)) : echo(pane, text);
  await broadcast("copyの文を直して");
  expect(sentTo("a")).toEqual(["copyの文を直して", "\r"]);
  expect(sentTo("b")).toEqual(["copyの文を直して"]);
  expect(notice()).toContain("2番は、文を入れた直後に確認が出たので、Enter を押していません");
  expect(box().value).toBe("");
});

it("届いたばかりでまだ描いていない確認も、見落とさない", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_IDLE);
  if (!box()) await act(async () => button("一斉送信").click());
  await type("copyの文を直して");
  await act(async () => {
    pty.feed.get("b")!(bytes(CODEX_ASK));
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await sent();
  expect(sentTo("b")).toEqual([]);
  expect(sentTo("a")).toHaveLength(2);
});

const LONG = "この画面の文を、初めて見る人にも分かるように直してください。".repeat(12) + "最後に、直した所を一覧にしてください。";
it("長い文をゆっくり描く端末でも、文が出切ってから Enter を押すので始まる", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  // 同じ文を前にも送っていて、画面に残っていても、いま入れた分が出切るのを待つ
  await show("b", `\x1b[2J\x1b[H› ${LONG}\r\n\r\n• 直しました\r\n\r\n› `);
  const codex = slowAi("b", 6);
  await broadcast(LONG);
  expect(codex).toEqual({ started: [LONG], newlines: 0 });
  expect(sentTo("a")).toEqual([LONG, "\r"]);
  // 続けて送っても同じ（前の文は上へ流れていく）
  await broadcast(LONG);
  expect(codex).toEqual({ started: [LONG, LONG], newlines: 0 });
});

it("長い文の途中で確認が出たら、Enter を押さない", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_IDLE);
  const codex = slowAi("b", 6);
  if (!box()) await act(async () => button("一斉送信").click());
  await type(LONG);
  await pressEnter();
  await settle(300);
  await show("b", CODEX_ASK);
  for (const stop of stops.splice(0)) stop();
  await sent();
  expect(codex).toEqual({ started: [], newlines: 0 });
  expect(sentTo("b")).toEqual([LONG]);
  expect(notice()).toContain("2番は、文を入れた直後に確認が出たので、Enter を押していません");
}, 20_000);

it("送っている間に終わって開き直された端末には、Enter を押さない", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_IDLE);
  slowAi("b", 6);
  await act(async () => button("一斉送信").click());
  await type(LONG);
  await pressEnter();
  await settle(300);
  await act(async () => pty.exit.get("b")!());
  await sent();
  expect(sentTo("a")).toEqual([LONG, "\r"]);
  expect(sentTo("b")).toEqual([LONG]);
  expect(notice()).toContain("1件へ送信、1件は届きませんでした（まだ開いていないか、途中で終わったターミナル）");
}, 20_000);

/** 終わった端末の「再起動」を押し、新しい端末が開くまで待つ */
const restart = async (pane: string) => {
  const before = pty.opened.length;
  await act(async () => pty.exit.get(pane)!());
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("再起動"))!.click());
  await until(() => pty.opened.length > before);
  expect(pty.opened.at(-1)).toBe(pane);
};
it("送っている間に再起動した端末には、前の端末へ送っていた文の Enter を押さない", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_IDLE);
  slowAi("b", 6);
  await act(async () => button("一斉送信").click());
  await type(LONG);
  await pressEnter();
  await settle(300);
  for (const stop of stops.splice(0)) stop();
  await restart("b");
  await show("b", CODEX_IDLE);
  await sent();
  await settle(500);
  expect(sentTo("a")).toEqual([LONG, "\r"]);
  expect(sentTo("b")).toEqual([LONG]);
  expect(notice()).toContain("1件へ送信、1件は届きませんでした");
}, 20_000);

it("送っている間にページを切り替えたら、送った文を別のページの欄に戻さず、番号がどのページのものかを知らせる", async () => {
  localStorage.setItem("unicrew.terminal.layout.v1", JSON.stringify({
    pages: [{ id: "p1", panes: [{ key: "x", kind: "claude" }, { key: "a", kind: "claude" }, CODEX] }, { id: "p2", panes: [{ key: "c", kind: "claude" }] }], activePageId: "p1",
  }));
  await act(async () => root.render(<TerminalPanes workspace="D:/work" />));
  await until(() => pty.opened.length === 4);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_ASK);
  await show("c", CLAUDE_IDLE);
  const claude = slowAi("a", 6);
  const page = (n: number) => act(async () => host.querySelectorAll("[data-terminal-page]")[n].querySelector("button")!.click());
  await act(async () => button("一斉送信").click());
  await chip(1);
  await type(LONG);
  await pressEnter();
  await settle(200);
  // 閉じた分は詰めて数える（3番だった端末は、いまは2番）
  await closePane("x");
  await page(1);
  await until(() => notice() !== "");
  expect(claude).toEqual({ started: [LONG], newlines: 0 });
  expect(box().value).toBe("");
  expect(notice()).toContain("確認待ちの 1 件（2番）には送っていません。");
  expect(notice()).toContain("番号は、送ったときに開いていたページのものです。送った文は欄に戻していません。");
  expect(notice()).not.toContain("このページでもう一度");
  // いまのページの端末には届いていない。元のページへ戻っても、次の文は全部の端末へ送る
  expect(sentTo("c")).toEqual([]);
  await page(0);
  await type("次の文");
  expect(sendButton().textContent).toContain("2件へ送信");
}, 20_000);

it("画面を読み切れない端末には送らず、読めるようになってから押すと届く", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_IDLE);
  pty.stuck = true;
  await broadcast("copyの文を直して");
  expect(pty.written).toEqual([]);
  expect(notice()).toContain("確認待ちの 2 件（1, 2番）には送っていません");
  pty.stuck = false;
  await enter();
  expect(sentTo("a")).toEqual(["copyの文を直して", "\r"]);
  expect(sentTo("b")).toEqual(["copyの文を直して", "\r"]);
}, 20_000);

it("同じ端末への一斉送信とモデルの切り替えが重なっても、文と Enter が混ざらない", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", CODEX_IDLE);
  const claude = slowAi("a", 6);
  await act(async () => button("一斉送信").click());
  await type(LONG);
  await pressEnter();
  await settle(100);
  await act(async () => button("モデルをまとめて切り替える").click());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="terminal-model-sonnet"]')!.click());
  await until(() => sentTo("a").length > 3);
  expect(sentTo("a")).toEqual([LONG, "\r", "/model sonnet", "\r"]);
  expect(claude).toEqual({ started: [LONG, "/model sonnet"], newlines: 0 });
}, 20_000);

it("入れた文を画面に出さない端末でも、少し待って Enter を押す", async () => {
  await open({ key: "a", kind: "claude" }, CODEX);
  await show("a", CLAUDE_IDLE);
  await show("b", draw("何かを聞いています"));
  pty.onWrite = (pane, text) => { if (pane === "a") echo(pane, text); };
  await broadcast("copyの文を直して");
  expect(sentTo("b")).toEqual(["copyの文を直して", "\r"]);
});

it("モデルの一括切替は、番号つきの質問が出ている端末に送らない", async () => {
  await open({ key: "a", kind: "claude" }, { key: "b", kind: "claude" });
  await show("a", CLAUDE_IDLE);
  await show("b", QUESTION);
  await act(async () => button("モデルをまとめて切り替える").click());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="terminal-model-sonnet"]')!.click());
  await until(() => notice() !== "");
  expect(sentTo("a")).toEqual(["/model sonnet", "\r"]);
  expect(sentTo("b")).toEqual([]);
});

it("モデルの一括切替と［前の会話を選ぶ］は、文を入れた直後に確認が出たら、Enter を押していないと知らせる", async () => {
  await open({ key: "a", kind: "claude" }, { key: "b", kind: "claude" });
  await show("a", CLAUDE_IDLE);
  await show("b", CLAUDE_IDLE);
  pty.onWrite = (pane, text) => pane === "b" || text === "/resume" ? pty.feed.get(pane)!(bytes(CLAUDE_ASK)) : echo(pane, text);
  await act(async () => button("モデルをまとめて切り替える").click());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="terminal-model-sonnet"]')!.click());
  await until(() => notice() !== "");
  expect(sentTo("b")).toEqual(["/model sonnet"]);
  expect(notice()).toContain("1個の Claude に、sonnet への切り替えを送りました");
  expect(notice()).toContain("2番は、文を入れた直後に確認が出たので、Enter を押していません");
  expect(notice()).not.toContain("確認待ち");
  resetNoticesForTest();
  await act(async () => host.querySelector<HTMLButtonElement>("[data-pick]")!.click());
  await until(() => notice() !== "");
  expect(sentTo("a")).toEqual(["/model sonnet", "\r", "/resume"]);
  expect(notice()).toContain("1番は、文を入れた直後に確認が出たので、Enter を押していません");
}, 20_000);

it("モデルの一括切替は、許可の確認のまま点滅の出力が200回続いても送らない", async () => {
  await open({ key: "a", kind: "claude" }, { key: "b", kind: "claude" });
  await show("a", CLAUDE_IDLE);
  await show("b", CLAUDE_ASK, ...Array.from({ length: 200 }, (_, i) => `\x1b[1;1H\x1b[38;5;246m${i % 2 ? "●" : " "}\x1b[39m\x1b[12;1H`));
  await act(async () => button("モデルをまとめて切り替える").click());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="terminal-model-opus"]')!.click());
  await until(() => notice() !== "");
  expect(sentTo("a")).toEqual(["/model opus", "\r"]);
  expect(sentTo("b")).toEqual([]);
});

it("押して話すは、番号つきの質問が出ている端末に、言葉も Enter も入れず、カーソルも置かない", async () => {
  await open({ key: "a", kind: "claude" });
  await show("a", QUESTION);
  expect(await deliverPtt("pane:a", "テストを直して", true)).toBe("waiting");
  expect(focusPtt("pane:a")).toBe("waiting");
  expect(pty.written).toEqual([]);
  // 答えて質問が消えたら届く。画面の外へ流れた前の確認では止めない
  await show("a", CLAUDE_IDLE);
  expect(await deliverPtt("pane:a", "テストを直して", true)).toBe(true);
  expect(sentTo("a")).toEqual(["テストを直して", "\r"]);
});

it("落ちたあとの［前の会話を選ぶ］は、番号つきの質問が出ている端末に送らない", async () => {
  await open({ key: "a", kind: "claude" });
  await show("a", QUESTION);
  await act(async () => host.querySelector<HTMLButtonElement>("[data-pick]")!.click());
  await settle(3200);
  expect(pty.written).toEqual([]);
});

it("［前の会話を選ぶ］を押した後に再起動した端末には、立ち上がりきる前に /resume を入れず、もう一度押せば入る", async () => {
  const pick = () => act(async () => host.querySelector<HTMLButtonElement>("[data-pick]")!.click());
  await open({ key: "a", kind: "claude" });
  await show("a", CLAUDE_IDLE);
  await pick();
  await settle(500);
  await restart("a");
  await settle(3000);
  expect(pty.written).toEqual([]);
  expect(notice()).toContain("そのペインの Claude がまだ立ち上がっていません。ペインが開いてから、もう一度押すか、");
  await show("a", CLAUDE_IDLE);
  await pick();
  await until(() => sentTo("a").length === 2);
  expect(sentTo("a")).toEqual(["/resume", "\r"]);
}, 20_000);

it("コマンドつきで開いた端末では、シェルが先に何かを聞いていたら、コマンドを流さない", async () => {
  await open({ key: "a", kind: "claude" });
  for (const [screen, sends] of [
    ["PS D:\\work> ", true], ["Ok to proceed? (y) ", false], ["Password: ", false], ["[sudo] password for taro: ", false],
    ["Are you sure you want to continue connecting (yes/no/[fingerprint])? ", false],
  ] as const) {
    const before = pty.opened.length;
    await act(async () => { requestResumePane({ cwd: "D:/work", command: "npm run dev", label: "試し" }); });
    await until(() => pty.opened.length > before);
    const key = pty.opened[before];
    await show(key, screen);
    await settle(500);
    expect(sentTo(key), screen).toEqual(sends ? ["npm run dev\r"] : []);
  }
});
