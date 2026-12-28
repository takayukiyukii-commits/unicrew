// 起動時の案内が、会話の無い人に必ず出る「プロジェクトを始める」の窓に負けないか。そこから AI の準備へ行けるか。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const off = vi.hoisted(() => () => null);
vi.mock("@/components/ExplorerPanel", () => ({ ExplorerPanel: off, useExplorerOverlay: () => false }));
vi.mock("@/lib/worktree-window", () => ({ registerWindow: (ready: () => void) => { ready(); return () => {}; } }));
vi.mock("@/components/useStarPrompt", () => ({ useStarPrompt: () => {} }));
vi.mock("@/components/CommandPalette", () => ({ CommandPalette: off }));
vi.mock("@/components/AddonsSection", () => ({ AddonsSection: off }));
vi.mock("@/components/SettingsModal", () => ({
  SettingsModal: ({ open, forceOpenCategory }: { open: boolean; forceOpenCategory?: string | null }) =>
    open ? <div data-testid="settings" data-category={forceOpenCategory ?? ""} /> : null,
}));
vi.mock("@/components/FreeModeWizard", () => ({ FreeModeWizard: ({ open }: { open: boolean }) => open ? <div data-testid="free" /> : null }));
vi.mock("@/components/Walkthrough", () => ({ Walkthrough: off }));
vi.mock("@/components/WhatsNewModal", () => ({ WhatsNewModal: off }));
vi.mock("@/components/LanguagePickerModal", () => ({ LanguagePickerModal: off }));
vi.mock("@/components/TrustPromptModal", () => ({ TrustPromptModal: off }));
vi.mock("@/components/UniMcpModal", () => ({ UniMcpModal: off }));
vi.mock("@/components/RoutinesModal", () => ({ RoutinesModal: off }));
vi.mock("@/components/RemoteControlModal", () => ({ RemoteControlModal: off }));
vi.mock("@/components/FeedbackCard", () => ({ FeedbackCard: off }));
vi.mock("@/components/PushToTalk", () => ({ PushToTalk: off }));
vi.mock("@/components/AiGuardModal", () => ({ AiGuardModal: off }));
vi.mock("@/components/TerminalPanes", () => ({ TerminalPanes: off }));
vi.mock("@/components/RunnerView", () => ({ default: off }));
// 会話が0件の画面：本物の「プロジェクトを始める」の窓だけを出す。
vi.mock("@/components/office/OfficeView", async () => {
  const { OfficeSetup } = await import("@/components/office/OfficeDialogs");
  type Props = { shortcutsBlocked?: boolean; onPrepareAi?: (id?: import("@/lib/types").Provider) => void; onFreeAi?: () => void };
  return { default: ({ shortcutsBlocked, onPrepareAi, onFreeAi }: Props) =>
    <OfficeSetup canCancel={false} onCreate={() => {}} onCancel={() => {}} covered={shortcutsBlocked} onPrepareAi={onPrepareAi} onFreeAi={onFreeAi} /> };
});
vi.mock("@/lib/telemetry", () => ({ sendLaunchPing: vi.fn() }));
vi.mock("@/lib/app-version", () => ({ useAppVersion: () => "0.10.0" }));
vi.mock("@/lib/walkthrough", () => ({ isWalkthroughDone: () => true, resetWalkthrough: vi.fn() }));

const native = vi.hoisted(() => ({
  ready: "", release: () => {}, hold: undefined as Promise<void> | undefined,
  access: undefined as Promise<void> | undefined,
}));
const invoke = async (name: string) => {
  if (name === "desktop_access") {
    await native.access;
    return { mode: "active", remainingMs: 600_000 };
  }
  if (name === "threads_load_all") return { threads: [], broken: [] };
  if (name.endsWith("_status")) {
    await native.hold;
    return { installed: native.ready === name, logged_in: native.ready === name, version: "9.9.9", hint: "" };
  }
  return null;
};
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: async () => null }));

import Page from "@/app/page";
import { setLocale } from "@/lib/i18n";
import { resetNoticesForTest } from "@/lib/notices";
import { updateSettings } from "@/lib/settings-store";
import { __resetThreadStoreForTest } from "@/lib/storage";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
window.matchMedia ??= (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = { invoke };
  localStorage.clear();
  __resetThreadStoreForTest(null);
  setLocale("ja");
  resetNoticesForTest();
  native.ready = "";
  native.hold = undefined;
  native.access = undefined;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
  document.querySelectorAll("[data-other]").forEach((el) => el.remove());
});

const rest = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
const mount = async () => { await act(async () => root.render(<Page />)); await rest(); };
const settings = () => document.querySelector<HTMLElement>("[data-testid=settings]");
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;

it("新しいPCでは本人の確認が終わるまで初期設定を開かない", async () => {
  let allow!: () => void;
  native.access = new Promise<void>(resolve => { allow = resolve; });
  await mount();
  expect(document.querySelector("[data-office-setup]")).toBeNull();
  expect(settings()).toBeNull();
  await act(async () => allow());
  await rest();
  expect(document.querySelector("[data-office-setup]")).not.toBeNull();
  expect(settings()).not.toBeNull();
});

it("AI が1つも無い人には、「プロジェクトを始める」の窓が出ていても AI の準備を開く", async () => {
  await mount();
  expect(document.querySelector("[data-office-setup]")).not.toBeNull();
  expect(settings()).not.toBeNull();
});

it("使える AI があれば開かない", async () => {
  native.ready = "codex_status";
  await mount();
  expect(settings()).toBeNull();
});

it("調べている間に書き始めた人と、ほかの窓を見ている人には開かない", async () => {
  native.hold = new Promise((resolve) => { native.release = resolve; });
  await mount();
  await act(async () => { document.querySelector("[data-office-setup] input")!.dispatchEvent(new Event("input", { bubbles: true })); native.release(); });
  await rest();
  expect(settings()).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  const other = document.body.appendChild(document.createElement("div"));
  other.setAttribute("role", "dialog");
  other.dataset.other = "";
  await mount();
  expect(settings()).toBeNull();
});

it("窓の上の案内から、AI の設定と、無料で使える AI の準備へ行ける。使えない AI の「準備する」は、その AI の欄を開く", async () => {
  const other = document.body.appendChild(document.createElement("div"));
  other.setAttribute("role", "dialog");
  other.dataset.other = "";
  await mount();
  await act(async () => button("無料で使える AI を準備する").click());
  expect(document.querySelector("[data-testid=free]")).not.toBeNull();
  await act(async () => button("準備する").click());
  expect(settings()!.dataset.category).toBe("claude_family");
  await act(async () => button("AI を準備する").click());
  expect(settings()!.dataset.category).toBe("");
});
it("WSL の Codex だけを使う人には、起動のたびに AI の準備を開かない", async () => {
  updateSettings({ codexWsl: "Ubuntu" });
  await mount();
  expect(settings()).toBeNull();
  expect(document.querySelector<HTMLSelectElement>("[data-office-setup] select")!.value).toBe("codex");
});
