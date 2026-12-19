import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Told = import("@/lib/tauri").LoginProgressHandlers;
const fake = vi.hoisted(() => ({ ask: vi.fn(), toast: vi.fn(), hidden: new Set<string>(), status: vi.fn(), acp: vi.fn(),
  claude: { in: true, start: vi.fn(async (_id?: string) => {}), told: null as Told | null },
  codex: { in: true, start: vi.fn(async (_id?: string) => {}), told: null as Told | null } }));
vi.mock("@/lib/ask-user", () => ({ askUser: fake.ask }));
vi.mock("@/lib/toast", () => ({ showToast: fake.toast }));
vi.mock("@/lib/types", async (original) => ({ ...(await original<typeof import("@/lib/types")>()), HIDDEN_PROVIDERS: fake.hidden }));
vi.mock("@/components/DocumentLicenses", () => ({ DocumentLicenses: () => null }));
vi.mock("@/components/MicrophoneTest", () => ({ MicrophoneTest: () => null }));
vi.mock("@/components/VoiceSettings", () => ({ VoiceSettings: () => null }));
vi.mock("@/components/CharactersSection", () => ({ CharactersSection: () => null }));
vi.mock("@/components/PaletteSettings", () => ({ PaletteSettings: () => null }));
vi.mock("@/components/SurfaceSettingsPanel", () => ({ SurfaceSettingsPanel: () => null }));
vi.mock("@/components/ReadingSettings", () => ({ ReadingSettings: () => null }));
vi.mock("@/components/GitWritingSettings", () => ({ GitWritingSettings: () => null }));
vi.mock("@/components/ShortWriterSettings", () => ({ ShortWriterSettings: () => null }));
vi.mock("@/components/ModelListSettings", () => ({ ModelListSettings: () => null }));
vi.mock("@/components/NewChatSettings", () => ({ NewChatSettings: () => null }));
vi.mock("@/components/RecentWorkspaces", () => ({ RecentWorkspaces: () => null }));
vi.mock("@/components/ConversationToolSettings", () => ({ ConversationToolSettings: () => null }));
vi.mock("@/components/McpSettings", () => ({ McpSettings: () => null }));
vi.mock("@/components/SkillSettings", () => ({ SkillSettings: () => null }));
vi.mock("@/components/ProjectSettings", () => ({ ProjectSettings: () => null }));
vi.mock("@/components/ConversationSettings", () => ({ ConversationSettings: () => null }));
vi.mock("@/components/SideTabsSettings", () => ({ SideTabsSettings: () => null }));
vi.mock("@/components/BrowserSettings", () => ({ BrowserSettings: () => null }));
vi.mock("@/components/PreviewWidth", () => ({ PreviewWidthSetting: () => null }));
vi.mock("@/components/PreferredEditorSetting", () => ({ PreferredEditorSetting: () => null }));
vi.mock("@/components/ReviewSettings", () => ({ ReviewSettings: () => null }));
vi.mock("@/components/DeviceUsage", () => ({ DeviceUsage: () => null }));
vi.mock("@/components/PriceSettings", () => ({ PriceSettings: () => null }));
vi.mock("@/components/CompactSettings", () => ({ CompactSettings: () => null }));
vi.mock("@/components/CodexSpeedSettings", () => ({ CodexSpeedSettings: () => null }));
vi.mock("@/components/ClaudeConnectionSettings", () => ({ ClaudeConnectionSettings: () => null }));
vi.mock("@/components/ShortcutSettings", () => ({ ShortcutSettings: () => null }));
vi.mock("@/components/ConversationAutomation", () => ({ ConversationAutomation: () => null }));
vi.mock("@/components/DisplayNameSettings", () => ({ DisplayNameSettings: () => null }));
vi.mock("@/components/SettingsNav", () => ({ SettingsNav: () => null }));
vi.mock("@/components/ProviderOverview", () => ({ ProviderSummary: () => null }));
vi.mock("@/components/BackgroundSettings", () => ({ BackgroundSettings: () => null }));
vi.mock("@/components/WorktreeSettings", () => ({ WorktreeSettings: () => null }));
vi.mock("@/components/Diagnostics", () => ({ Diagnostics: () => null }));
vi.mock("@/components/AndroidPreview", () => ({ androidAvailable: () => false, AndroidSettings: () => null }));
vi.mock("@/lib/tauri", async (original) => ({
  ...(await original<typeof import("@/lib/tauri")>()), isTauri: () => false, antigravityStatus: fake.status, acpCliStatus: fake.acp,
  claudeStatus: async () => ({ installed: true, version: "2.1", logged_in: fake.claude.in, hint: "" }),
  codexStatus: async () => ({ installed: true, version: "0.1", logged_in: fake.codex.in, hint: "" }),
  startClaudeLogin: fake.claude.start, startCodexLogin: fake.codex.start,
  listenLoginProgress: async (h: Told) => { fake.claude.told = h; return () => {}; },
  listenCodexLoginProgress: async (h: Told) => { fake.codex.told = h; return () => {}; },
  geminiStatus: async () => ({ installed: true, version: "0.1", logged_in: true, has_api_key_env: false, hint: "" }),
}));

import { SettingsModal } from "@/components/SettingsModal";
import { setLocale } from "@/lib/i18n";
import { shareWorkingClis } from "@/lib/pane-work-state";
import { onSignOut } from "@/lib/sign-out";
import type { AppSettings } from "@/lib/types";
import type { UnicrewUpdate } from "@/lib/use-unicrew-update";

const settings: AppSettings = { authMode: "subscription", showActivity: true, advancedMode: false, beginnerMode: false };
const appUpdate: UnicrewUpdate = { info: null, checking: false, installing: false, onCheck: async () => null, onInstall: async () => {}, errorMsg: null, checkFailed: null, progress: "" };
let host: HTMLDivElement;
let root: Root;
const open = async (category: "claude_family" | "openai_family" | "google_family" | "open_local") => {
  await act(async () => root.render(<SettingsModal open appUpdate={appUpdate} settings={settings} onClose={() => {}} onSave={() => true} onOpenAiGuard={() => {}} onAddSession={() => "saved"}
    forceOpenCategory={category} forceOpenAccordionKey={1} />));
  await act(async () => {});
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  fake.hidden.clear();
  fake.ask.mockResolvedValue(true);
  fake.claude.in = fake.codex.in = true;
  fake.status.mockResolvedValue({ installed: true, version: "1.5.30", logged_in: true });
  fake.acp.mockImplementation(async (provider: string) => ({ provider, installed: provider !== "kimi", version: "1", hint: "" }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("隠している間は、欄も案内も出さず、状態も調べない", async () => {
  fake.hidden.add("antigravity");
  await open("google_family");
  expect(host.querySelector('[data-ai-row="antigravity"]')).toBeNull();
  expect(host.textContent).not.toContain("Antigravity");
  expect(fake.status).not.toHaveBeenCalled();
});

it("出すと、Gemini の上に欄が出て、個人の Google アカウントの人を案内する", async () => {
  await open("google_family");
  const row = host.querySelector('[data-ai-row="antigravity"]')!;
  expect(row.textContent).toContain("ログイン済み");
  expect(host.textContent!.indexOf("Antigravity")).toBeLessThan(host.textContent!.indexOf("@google/gemini-cli"));
  expect(host.textContent).toContain("個人の Google アカウントで使う場合は、Antigravity を選んでください。");
});

it("Gemini のログインの記録だけでは、使えると言い切らない", async () => {
  await open("google_family");
  expect(host.textContent).toContain("ログインの記録があります（使えるかは未確認）");
});

it("ログアウトは、確かな命令があって、入っている AI のカードにだけ出す", async () => {
  await open("open_local");
  expect([...host.querySelectorAll("[data-logout]")].map((b) => b.getAttribute("data-logout")).sort()).toEqual(["antigravity", "codex-acp", "grok"]);
});

it("残っている会話の欄は、探せて、入っている AI のカードにだけ閉じて出す", async () => {
  await open("open_local");
  const panels = [...host.querySelectorAll<HTMLDetailsElement>("[data-acp-sessions]")];
  expect(panels.map((p) => p.dataset.acpSessions).sort()).toEqual(["codex-acp", "fx", "goose", "grok", "kiro", "opencode", "qwen"]);
  expect(panels.every((p) => !p.open)).toBe(true);
  // 作業フォルダが無いときは押せず、理由を出す。
  expect(panels[0].querySelector<HTMLButtonElement>("[data-acp-find]")!.disabled).toBe(true);
  expect(panels[0].textContent).toContain("先に作業フォルダを選んでください。");
});

const press = (group: Element, name: string) => act(async () => buttonIn(group, name)!.click());
const buttonIn = (group: Element, name: string) => [...group.querySelectorAll("button")].find((b) => b.textContent!.trim() === name);
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it.each([["claude", "claude_family", "ログイン完了。さっそく使えます。"], ["codex", "openai_family", "Codex ログイン完了"]] as const)(
  "「ログイン済み」と出ていてもログインし直せて、終わりは CLI の知らせで決める（%s）", async (id, category, done) => {
  vi.useFakeTimers();
  const cli = fake[id];
  await open(category);
  const group = host.querySelector(`[data-ai-group="${category}"]`)!;
  await press(group, "ログインし直す");
  expect(cli.start).toHaveBeenCalledOnce();
  const first = cli.start.mock.calls[0][0]!;
  // 期限切れでも状態は「済み」のまま。それだけで完了にしない
  await pass(10_000);
  expect(group.textContent).not.toContain(done);
  expect(group.textContent).toContain("を準備中…");
  expect(buttonIn(group, "ログインし直す")).toBeUndefined();
  await act(async () => cli.told!.onBrowserOpened!("https://example.com/sign-in", first));
  expect(group.querySelector('a[href="https://example.com/sign-in"]')).not.toBeNull();
  await act(async () => cli.told!.onDone!(false, first));
  expect(group.textContent).toContain("ログインに失敗しました。");
  expect(group.textContent).not.toContain("準備OK");
  await press(group, "ログインし直す");
  expect(group.textContent).not.toContain("ログインに失敗しました。");
  await act(async () => cli.told!.onDone!(true, cli.start.mock.calls[1][0]!));
  expect(group.textContent).toContain(done);
  expect(buttonIn(group, "ログインし直す")).toBeDefined();
});

it("Codex のやり直しは、ログインが外れることを見せて、選んだ後に始める", async () => {
  await open("openai_family");
  const group = host.querySelector('[data-ai-group="openai_family"]')!;
  fake.ask.mockResolvedValueOnce(false);
  await press(group, "ログインし直す");
  expect(fake.ask.mock.calls[0][0]).toContain("途中でやめると、ログインしていない状態になります。");
  expect(fake.codex.start).not.toHaveBeenCalled();
  // 窓を出している間に、ターミナルの Codex が仕事を始めた
  let stopSharing = () => {};
  fake.ask.mockImplementationOnce(async () => { stopSharing = shareWorkingClis(() => ["codex"]); return true; });
  await press(group, "ログインし直す");
  stopSharing();
  expect(fake.codex.start).not.toHaveBeenCalled();
  expect(fake.toast).toHaveBeenLastCalledWith("作業中の Codex があります。終わってから、もう一度ログインしてください。", "error");
  // 会話の Codex が作業中なら、Rust が断る。始めていないので失敗とは出さない
  fake.codex.start.mockRejectedValueOnce("BUSY");
  await press(group, "ログインし直す");
  expect(fake.toast).toHaveBeenCalledTimes(2);
  expect(group.textContent).not.toContain("ログインに失敗しました。");
  // ブラウザが開いたところで前のログインは外れている。待っている間も「ログイン済み」と出し続けない
  await press(group, "ログインし直す");
  fake.codex.in = false;
  await act(async () => fake.codex.told!.onBrowserOpened!("https://example.com/sign-in", fake.codex.start.mock.calls[1][0]!));
  await act(async () => {});
  expect(group.textContent).toContain("ブラウザでサインインしてください…");
  expect(group.textContent).not.toContain("ログイン済み");
  expect(buttonIn(group, "ChatGPT でログイン")).toBeUndefined();
});

it("Claude のやり直しも、確かめてから始める", async () => {
  await open("claude_family");
  const group = host.querySelector('[data-ai-group="claude_family"]')!;
  fake.ask.mockResolvedValueOnce(false);
  await press(group, "ログインし直す");
  expect(fake.ask.mock.calls[0][0]).toContain("いまのログインが外れることがあります。");
  expect(fake.claude.start).not.toHaveBeenCalled();
});

it.each([
  ["claude_family", "claude", ["claude"]],
  ["openai_family", "codex", ["codex-acp", "codex"]],
] as const)("やり直しが終わったら、前のログインのままの接続を止める（%s）", async (family, name, providers) => {
  const close = vi.fn(async (_providers: readonly string[]) => true);
  const off = onSignOut(close);
  const cli = fake[name];
  await open(family);
  const group = host.querySelector(`[data-ai-group="${family}"]`)!;
  fake.ask.mockResolvedValue(true);
  await press(group, "ログインし直す");
  await act(async () => cli.told!.onDone!(false, cli.start.mock.calls[0][0]!));
  expect(close).not.toHaveBeenCalled();
  await press(group, "ログインし直す");
  await act(async () => cli.told!.onDone!(true, cli.start.mock.calls[1][0]!));
  expect(close.mock.calls).toEqual([[providers]]);
  expect(fake.toast).not.toHaveBeenCalled();
  // 仕事中で止められない物が残ったら、開き直すよう伝える
  close.mockResolvedValue(false);
  await press(group, "ログインし直す");
  await act(async () => cli.told!.onDone!(true, cli.start.mock.calls[2][0]!));
  expect(close).toHaveBeenCalledTimes(2);
  expect(fake.toast).toHaveBeenLastCalledWith(expect.stringContaining("UNICREW を開き直してください。"), "error");
  // 済んだ回の後始末は、言語を替えても、もう一度走らない
  await act(async () => setLocale("en"));
  expect(close).toHaveBeenCalledTimes(2);
  off();
});

it("片方のやり直しが済んでも、先に済んだ AI の接続には触れない。やり直しをやめて普通にログインしたときは止める", async () => {
  const close = vi.fn(async (_providers: readonly string[]) => false);
  const off = onSignOut(close);
  await open("claude_family");
  await press(host.querySelector('[data-ai-group="claude_family"]')!, "ログインし直す");
  await act(async () => fake.claude.told!.onDone!(true, fake.claude.start.mock.calls[0][0]!));
  await open("openai_family");
  const group = host.querySelector('[data-ai-group="openai_family"]')!;
  fake.codex.in = false;
  await press(group, "ログインし直す");
  await act(async () => fake.codex.told!.onDone!(false, fake.codex.start.mock.calls[0][0]!));
  await act(async () => {});
  expect(close.mock.calls).toEqual([[["claude"]]]);
  fake.toast.mockClear();
  await press(group, "ChatGPT でログイン");
  await act(async () => fake.codex.told!.onDone!(true, fake.codex.start.mock.calls[1][0]!));
  expect(close.mock.calls).toEqual([[["claude"]], [["codex-acp", "codex"]]]);
  off();
});

it("初めてのログインは、知らせが届かなくても、済んだ状態を見て完了にする", async () => {
  vi.useFakeTimers();
  fake.claude.in = false;
  await open("claude_family");
  const group = host.querySelector('[data-ai-group="claude_family"]')!;
  await press(group, "Claude にログイン");
  await pass(2_000);
  expect(group.textContent).not.toContain("ログイン完了。さっそく");
  fake.claude.in = true;
  await pass(2_000);
  expect(group.textContent).toContain("ログイン完了。さっそく");
});
