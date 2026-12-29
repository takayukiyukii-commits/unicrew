import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/ExplorerPanel", () => ({ ExplorerPanel: () => null, useExplorerOverlay: () => false }));
vi.mock("@/lib/worktree-window", () => ({ registerWindow: (ready: () => void) => { ready(); return () => {}; } }));
vi.mock("@/components/useStarPrompt", () => ({ useStarPrompt: () => {} }));
vi.mock("@/components/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("@/components/AppMenuBar", () => ({ AppMenuBar: () => null }));
vi.mock("@/components/AddonsSection", () => ({ AddonsSection: () => null }));
vi.mock("@/components/SettingsModal", () => ({ SettingsModal: ({ open }: { open: boolean }) => open ? <div data-testid="settings" /> : null }));
vi.mock("@/components/FreeModeWizard", () => ({ FreeModeWizard: () => null }));
vi.mock("@/components/Walkthrough", () => ({ Walkthrough: () => null }));
vi.mock("@/components/WhatsNewModal", () => ({ WhatsNewModal: () => null }));
vi.mock("@/components/LanguagePickerModal", () => ({ LanguagePickerModal: () => null }));
vi.mock("@/components/TrustPromptModal", () => ({ TrustPromptModal: () => null }));
vi.mock("@/components/UniMcpModal", () => ({ UniMcpModal: () => null }));
vi.mock("@/components/RoutinesModal", () => ({ RoutinesModal: () => null }));
vi.mock("@/components/RemoteControlModal", () => ({ RemoteControlModal: () => null }));
vi.mock("@/components/FeedbackCard", () => ({ FeedbackCard: () => null }));
vi.mock("@/components/PushToTalk", () => ({ PushToTalk: () => <div data-testid="push-to-talk" /> }));
vi.mock("@/components/AiGuardModal", () => ({ AiGuardModal: () => null }));
vi.mock("@/components/TerminalPanes", () => ({ TerminalPanes: () => <div data-testid="terminal" /> }));
vi.mock("@/components/RunnerView", () => ({ default: () => <div data-testid="runner" /> }));
type OfficeProps = { onHideSideTerminal: () => void; onConversationChange: (id: string | null) => void };
const office = vi.hoisted(() => ({ draw: vi.fn<(props: OfficeProps) => void>() }));
vi.mock("@/components/office/OfficeView", () => ({ default: (props: OfficeProps) => { office.draw(props); return <div data-testid="office" />; } }));
vi.mock("@/lib/telemetry", () => ({ sendLaunchPing: vi.fn() }));
vi.mock("@/lib/app-version", () => ({ useAppVersion: () => "test" }));
vi.mock("@/lib/walkthrough", () => ({ isWalkthroughDone: () => true, resetWalkthrough: vi.fn() }));
vi.mock("@/lib/attention", () => ({ applyTrayResident: vi.fn(), clearUnread: vi.fn(), reportWorkDone: vi.fn(), listenAttentionActions: async () => () => {} }));
const events = vi.hoisted(() => ({ receive: null as ((event: import("@/lib/tauri").AgentEvent) => void) | null }));
vi.mock("@/lib/tauri", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/tauri")>(),
  isTauri: () => false,
  agentStart: vi.fn(async () => {}),
  agentSend: vi.fn(async () => {}),
  agentStop: vi.fn(async () => {}),
  listenAgentEvents: vi.fn(async (receive: typeof events.receive) => {
    events.receive = receive;
    return () => { events.receive = null; };
  }),
}));

const load = vi.hoisted(() => ({ fails: false }));
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return { ...actual, loadThreadsAsync: async (desktop: boolean) => {
    if (load.fails) throw new Error("読み込めません");
    return actual.loadThreadsAsync(desktop);
  } };
});

import Page from "@/app/page";
import { __resetThreadStoreForTest, createThread } from "@/lib/storage";
import { setLocale } from "@/lib/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
window.matchMedia ??= (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
const STORE = "unicrew.threads.v2";
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  load.fails = false;
  __resetThreadStoreForTest(null);
  setLocale("ja");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  __resetThreadStoreForTest(null);
  vi.clearAllMocks();
});
async function mount() {
  await act(async () => { root.render(<Page />); });
}
function visible(id: string): boolean {
  const element = document.querySelector(`[data-testid="${id}"]`);
  return !!element && !element.closest(".hidden");
}
function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((item) => !item.closest(".hidden") &&
    (item.textContent === text || item.getAttribute("aria-label") === text || item.title === text));
  expect(found, text).toBeDefined();
  return found!;
}
const click = (text: string) => act(async () => button(text).click());
function keep(title: string) {
  const thread = { ...createThread({}), title };
  localStorage.setItem(STORE, JSON.stringify([thread]));
  return thread;
}
describe("起動は中心の画面。前のチャットは無い", () => {
  it.each([undefined, "chat", "office", "terminal"])("保存された起動画面が %s でも、中心の画面で開く", async (homeView) => {
    if (homeView) localStorage.setItem("unicrew.settings.v2", JSON.stringify({ homeView }));
    await mount();
    expect(visible("office")).toBe(true);
  });
  it("一覧にも表示のメニューにも「前のチャット」は出ない", async () => {
    keep("保存した相談");
    await mount();
    await click("サイドバーを広げる");
    const labels = [...document.querySelectorAll("button")].map((item) => [item.textContent, item.title, item.getAttribute("aria-label")].join(" "));
    expect(labels.some((label) => label.includes("前のチャット"))).toBe(false);
  });
  it("一覧で、RUNner はターミナルのすぐ下にある", async () => {
    await mount();
    await click("サイドバーを広げる");
    const labels = [...document.querySelectorAll("button")].map((item) => item.textContent);
    expect(labels.indexOf("RUNner")).toBe(labels.indexOf("ターミナル") + 1);
    await click("RUNner");
    expect(visible("runner")).toBe(true);
    expect(visible("terminal")).toBe(false);
  });
  it("RUNner と押して話すは1つだけ動き続ける", async () => {
    await mount();
    expect(document.querySelectorAll('[data-testid="runner"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="push-to-talk"]')).toHaveLength(1);
  });
  it("設定のショートカットはターミナルでも使える", async () => {
    await mount();
    await click("サイドバーを広げる");
    await click("ターミナル");
    expect(visible("terminal")).toBe(true);
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true })));
    expect(visible("settings")).toBe(true);
  });
  // 毎回新しい関数を渡すと、会話の画面の useCallback が前の描画を次々に持ち続け、切り替えのたびに会話の記録が残る。
  it("会話を切り替えて描き直しても、右のターミナルを隠す関数は同じ物を渡す", async () => {
    await mount();
    const hide = office.draw.mock.lastCall![0].onHideSideTerminal;
    for (const id of ["first", "second", "first"]) {
      const drawn = office.draw.mock.calls.length;
      await act(async () => office.draw.mock.lastCall![0].onConversationChange(id));
      expect(office.draw.mock.calls.length).toBeGreaterThan(drawn);
      expect(office.draw.mock.lastCall![0].onHideSideTerminal).toBe(hide);
    }
  });
});

async function openPast(title: string) {
  await click("サイドバーを広げる");
  const toggle = [...container.querySelectorAll("button")].find((item) => item.textContent?.includes("過去の会話"));
  if (toggle && ![...container.querySelectorAll("button")].some((item) => item.textContent === title)) await act(async () => toggle.click());
}

describe("過去の会話は読むだけ。消す・空で上書きする前に止まる", () => {
  it("過去の会話を読める", async () => {
    keep("保存した相談");
    await mount();
    await openPast("保存した相談");
    const row = [...container.querySelectorAll<HTMLElement>("button")].find((item) => item.textContent === "保存した相談");
    expect(row).toBeDefined();
    await act(async () => row!.click());
    expect(container.textContent).toContain("保存した相談");
  });
  it("開いただけでは会話を書き直さず、読み込みに失敗しても空で上書きしない", async () => {
    const thread = keep("残す相談");
    const before = localStorage.getItem(STORE);
    const write = vi.spyOn(Storage.prototype, "setItem");
    load.fails = true;
    await mount();
    await openPast("残す相談");
    expect(write.mock.calls.filter(([key]) => key === STORE)).toHaveLength(0);
    write.mockRestore();
    expect(localStorage.getItem(STORE)).toBe(before);
    expect(before).toContain(thread.id);
  });
  it("削除は確認を出し、キャンセルなら残し、確かめたら消す", async () => {
    const thread = keep("消す前に確認する相談");
    await mount();
    await openPast("消す前に確認する相談");
    await click("会話を削除");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await click("キャンセル");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(localStorage.getItem(STORE)).toContain(thread.id);
    await click("会話を削除");
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1)!.click());
    expect(localStorage.getItem(STORE) ?? "").not.toContain(thread.id);
  });
});
