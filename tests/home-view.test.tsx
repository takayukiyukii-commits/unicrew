import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/ExplorerPanel", () => ({ ExplorerPanel: () => null }));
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
vi.mock("@/components/TaskQueuePanel", () => ({ TaskQueuePanel: () => null }));
vi.mock("@/components/FeedbackCard", () => ({ FeedbackCard: () => null }));
vi.mock("@/components/RightPane", () => ({ RightPane: () => null }));
vi.mock("@/components/CharacterPickerModal", () => ({ CharacterPickerModal: () => null }));
vi.mock("@/components/CharacterEditModal", () => ({ CharacterEditModal: () => null }));
vi.mock("@/components/PermissionPromptModal", () => ({ PermissionPromptModal: ({ pending }: { pending: unknown }) => pending ? <div data-testid="permission" /> : null }));
vi.mock("@/components/RestoreCheckpointModal", () => ({ RestoreCheckpointModal: () => null }));
vi.mock("@/components/ConversationSearchModal", () => ({ ConversationSearchModal: () => null }));
vi.mock("@/components/PaneResizer", () => ({ PaneResizer: () => null }));
vi.mock("@/components/TerminalPanes", () => ({ TerminalPanes: () => <div data-testid="terminal" /> }));
vi.mock("@/components/RunnerView", () => ({ default: () => <div data-testid="runner" /> }));
vi.mock("@/components/WelcomeLanding", () => ({ WelcomeLanding: () => <div data-testid="chat-welcome" /> }));
vi.mock("@/components/ChatPane", () => ({ ChatPane: ({ thread }: { thread: { title: string } | null }) => <div data-testid="chat-thread">{thread?.title}</div> }));
vi.mock("@/components/office/OfficeView", () => ({ default: () => <div data-testid="office" /> }));
vi.mock("@/lib/telemetry", () => ({ sendLaunchPing: vi.fn() }));
vi.mock("@/lib/app-version", () => ({ useAppVersion: () => "test" }));
vi.mock("@/lib/walkthrough", () => ({ isWalkthroughDone: () => true, resetWalkthrough: vi.fn() }));
vi.mock("@/lib/attention", () => ({ applyTrayResident: vi.fn(), clearUnread: vi.fn(), reportWorkDone: vi.fn() }));
const events = vi.hoisted(() => ({ receive: null as ((event: import("@/lib/tauri").AgentEvent) => void) | null }));
vi.mock("@/lib/tauri", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/tauri")>(),
  isTauri: () => false,
  listenAgentEvents: vi.fn(async (receive: typeof events.receive) => {
    events.receive = receive;
    return () => { events.receive = null; };
  }),
}));

import Page from "@/app/page";
import { initialHomeView } from "@/lib/home-view";
import { __resetThreadStoreForTest, createThread, loadSettings, saveSettings } from "@/lib/storage";
import { setLocale } from "@/lib/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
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
  const element = container.querySelector(`[data-testid="${id}"]`);
  return !!element && !element.closest(".hidden");
}
function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((item) => item.textContent === text || item.getAttribute("aria-label") === text);
  expect(found, text).toBeDefined();
  return found!;
}

describe("チャットを既定にし、AIオフィス表示の選択だけを記憶する", () => {
  it("初回起動は chat", async () => {
    expect(loadSettings().homeView).toBe("chat");
    await mount();
    expect(visible("chat-welcome")).toBe(true);
    expect(visible("office")).toBe(false);
  });
  it("旧版でオフィスを使っていても、更新直後は chat", async () => {
    localStorage.setItem("unicrew.settings.v2", JSON.stringify({ beginnerMode: true, mainView: "office" }));
    expect(initialHomeView(loadSettings())).toBe("chat");
    await mount();
    expect(visible("chat-welcome")).toBe(true);
  });
  it("homeView が office なら office で開く", async () => {
    saveSettings({ ...loadSettings(), homeView: "office" });
    await mount();
    expect(visible("office")).toBe(true);
    expect(visible("chat-welcome")).toBe(false);
  });
  it("AIオフィス表示から戻るボタンで chat を表示し、次の起動にも記憶する", async () => {
    saveSettings({ ...loadSettings(), homeView: "office" });
    await mount();
    await act(async () => button("いつもの画面（チャット）に戻る").click());
    expect(visible("chat-welcome")).toBe(true);
    expect(visible("office")).toBe(false);
    expect(loadSettings().homeView).toBe("chat");
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount();
    expect(visible("chat-welcome")).toBe(true);
  });
  it("サイドバーからAIオフィス表示を1回で開け、端末に移っても起動設定は保つ", async () => {
    await mount();
    await act(async () => button("AIオフィス表示").click());
    expect(visible("office")).toBe(true);
    expect(loadSettings().homeView).toBe("office");
    await act(async () => button("ターミナル").click());
    expect(visible("terminal")).toBe(true);
    expect(loadSettings().homeView).toBe("office");
  });
  it("サイドバーのターミナルの下の RUNner で、RUNner の仕事の画面を開く", async () => {
    await mount();
    const labels = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels.indexOf("RUNner")).toBe(labels.indexOf("ターミナル") + 1);
    await act(async () => button("RUNner").click());
    expect(visible("runner")).toBe(true);
    expect(visible("terminal")).toBe(false);
  });
  it("会話を押すと、AIオフィス表示からチャットへ移って続きを開く", async () => {
    const thread = { ...createThread({}), title: "保存した相談" };
    localStorage.setItem("unicrew.threads.v2", JSON.stringify([thread]));
    saveSettings({ ...loadSettings(), homeView: "office" });
    await mount();
    // Office collapses the sidebar; expanding it reveals conversation titles.
    await act(async () => button("サイドバーを広げる").click());
    const title = [...container.querySelectorAll("span")].find((item) => item.textContent === "保存した相談");
    expect(title).toBeDefined();
    await act(async () => title!.click());
    expect(visible("chat-thread")).toBe(true);
    expect(loadSettings().homeView).toBe("chat");
  });
  it("不正な起動画面の設定は chat に戻す", () => {
    localStorage.setItem("unicrew.settings.v2", JSON.stringify({ homeView: "terminal" }));
    expect(initialHomeView(loadSettings())).toBe("chat");
  });
  it("オフィスの許可要求はチャットの確認画面へ混ぜない", async () => {
    await mount();
    await act(async () => events.receive?.({ kind: "permission_request", session_id: "office.company.staff", request_id: "office-request", tool_name: "Edit", input: {} }));
    expect(visible("permission")).toBe(false);
    await act(async () => events.receive?.({ kind: "permission_request", session_id: "chat-thread", request_id: "chat-request", tool_name: "Edit", input: {} }));
    expect(visible("permission")).toBe(true);
  });
  it("設定のショートカットはターミナルでも使える", async () => {
    await mount();
    await act(async () => button("ターミナル").click());
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true })));
    expect(visible("settings")).toBe(true);
  });
  it("削除ボタンは確認画面を出し、キャンセルなら会話を残す", async () => {
    const thread = { ...createThread({}), title: "消す前に確認する相談" };
    localStorage.setItem("unicrew.threads.v2", JSON.stringify([thread]));
    await mount();
    const remove = container.querySelector<HTMLButtonElement>('button[title="会話を削除"]');
    expect(remove).not.toBeNull();
    await act(async () => remove!.click());
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(localStorage.getItem("unicrew.threads.v2")).toContain(thread.id);
    await act(async () => button("キャンセル").click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(localStorage.getItem("unicrew.threads.v2")).toContain(thread.id);
  });
});
