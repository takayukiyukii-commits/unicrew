import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// 会話の削除と、ほかの画面からの前のチャットの操作（app/page.tsx とのつなぎ目）を見る。
vi.mock("@/components/ExplorerPanel", () => ({ ExplorerPanel: () => null, useExplorerOverlay: () => false }));
vi.mock("@/lib/worktree-window", () => ({ registerWindow: (ready: () => void) => { ready(); return () => {}; } }));
vi.mock("@/components/useStarPrompt", () => ({ useStarPrompt: () => {} }));
vi.mock("@/components/CommandPalette", () => ({ CommandPalette: ({ open, commands }: { open: boolean; commands: import("@/lib/commands").Command[] }) => open
  ? <div data-testid="palette">{commands.map((item) => <button key={item.id} type="button" data-id={item.id} onClick={() => void item.run()}>{item.label}</button>)}</div> : null }));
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
vi.mock("@/components/PermissionPromptModal", () => ({ PermissionPromptModal: ({ pending }: { pending: { requestId: string } | null }) => pending ? <div data-testid="permission">{pending.requestId}</div> : null }));
vi.mock("@/components/PushToTalk", () => ({ PushToTalk: () => <div data-testid="push-to-talk" /> }));
vi.mock("@/components/AiGuardModal", () => ({ AiGuardModal: () => null }));
vi.mock("@/components/RestoreCheckpointModal", () => ({ RestoreCheckpointModal: () => null }));
vi.mock("@/components/ConversationSearchModal", () => ({ ConversationSearchModal: () => null }));
vi.mock("@/components/PaneResizer", () => ({ PaneResizer: () => null }));
vi.mock("@/components/TerminalPanes", () => ({ TerminalPanes: () => <div data-testid="terminal" /> }));
vi.mock("@/components/RunnerView", () => ({ default: () => <div data-testid="runner" /> }));
vi.mock("@/components/WelcomeLanding", () => ({ WelcomeLanding: () => <div data-testid="chat-welcome" /> }));
vi.mock("@/components/ChatPane", () => ({
  ChatPane: ({ thread, isStreaming, onSend, onAbort }: {
    thread: import("@/lib/types").Thread | null; isStreaming: boolean; onSend: (text: string) => void; onAbort: () => void;
  }) => <div data-testid="chat-thread" data-streaming={isStreaming}>
    <h2>{thread?.title}</h2>
    {thread?.messages.map((message) => <p key={message.id} data-role={message.role} data-failed={message.failed}>{message.content}</p>)}
    <button type="button" onClick={() => onSend("お願いします")}>送る</button>
    <button type="button" onClick={onAbort}>止める</button>
  </div>,
}));
vi.mock("@/components/office/OfficeView", () => ({ default: () => <div data-testid="office" /> }));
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
  forceAgentStop: vi.fn(async () => {}),
  listenAgentEvents: vi.fn(async (receive: typeof events.receive) => {
    events.receive = receive;
    return () => { events.receive = null; };
  }),
}));

import Page from "@/app/page";
import { STOP_SLOW_MS } from "@/lib/classic-sessions";
import { agentSend, agentStop, forceAgentStop } from "@/lib/tauri";
import { __resetThreadStoreForTest, createThread } from "@/lib/storage";
import { setLocale } from "@/lib/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
window.matchMedia ??= (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
const STORE = "unicrew.threads.v2";
let container: HTMLDivElement;
let root: Root;
let thread: ReturnType<typeof createThread>;

beforeEach(async () => {
  localStorage.clear();
  __resetThreadStoreForTest(null);
  setLocale("ja");
  thread = { ...createThread({}), title: "動いている相談" };
  localStorage.setItem(STORE, JSON.stringify([thread]));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<Page />); });
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  __resetThreadStoreForTest(null);
  vi.clearAllMocks();
});
const dialog = () => document.querySelector('[role="dialog"]');
function button(...names: string[]) {
  const found = [...document.querySelectorAll("button")].filter((item) => !item.closest(".hidden") &&
    names.some((name) => item.textContent === name || item.getAttribute("aria-label") === name || item.title === name));
  return found.find((item) => dialog()?.contains(item)) ?? found[0];
}
async function click(...names: string[]) {
  const found = button(...names);
  expect(found, names[0]).toBeDefined();
  await act(async () => found!.click());
}
async function startAndDelete() {
  await click("サイドバーを広げる");
  await click("前のチャット");
  await click("送る");
  expect(agentSend).toHaveBeenCalledTimes(1);
  await act(async () => document.querySelector<HTMLButtonElement>("[data-thread-actions]")!.click());
  await click("会話を削除");
  vi.useFakeTimers();
  await click("会話を削除");
}
const saved = () => localStorage.getItem(STORE) ?? "";

it("AI が止まるのを待つ間も取りやめられ、後から止まっても会話を消さない", async () => {
  let finish = () => {};
  vi.mocked(agentStop).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  await startAndDelete();
  expect(dialog()).not.toBeNull();
  await click("キャンセル");
  expect(dialog()).toBeNull();
  await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0); });
  expect(saved()).toContain(thread.id);
  // 取りやめた会話は、そのまま使える
  await click("送る");
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(agentSend).toHaveBeenCalledTimes(2);
});

it("止まらないときは窓の中に理由と強制停止を出し、強制停止を確かめてから消す", async () => {
  vi.mocked(agentStop).mockImplementationOnce(() => new Promise<void>(() => {}));
  await startAndDelete();
  expect(button("強制停止して削除", "classic.deleteForce")).toBeUndefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(STOP_SLOW_MS); });
  expect(dialog()?.querySelector('[role="status"]')?.textContent).toMatch(/確かめられない|classic\.deleteStuck/);
  expect(saved()).toContain(thread.id);
  await click("強制停止して削除", "classic.deleteForce");
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(forceAgentStop).toHaveBeenCalledWith(thread.id);
  expect(saved()).not.toContain(thread.id);
  expect(dialog()).toBeNull();
});

it("受け取る場所の外にファイルを落としても、画面をそのファイルに切り替えない", () => {
  const drop = (types: string[]) => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types, files: [] } });
    container.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(drop(["Files"])).toBe(true);
  expect(drop(["text/plain"])).toBe(false);
});

it("一度開いた前のチャットの操作は、中心の画面のパレットにも出る", async () => {
  const palette = () => act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true })); });
  const item = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="palette"] [data-id="${id}"]`);
  await palette();
  expect(item("view.office")).not.toBeNull();
  expect(item("abort.all")).toBeNull();
  await palette();
  await click("サイドバーを広げる");
  await click("前のチャット");
  await click("送る");
  await click("チャットに戻る");
  await palette();
  await act(async () => item("abort.all")!.click());
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  expect(document.querySelector('[data-testid="office"]')!.closest(".hidden")).toBeNull();
  await act(async () => item("conversation.search")!.click());
  expect(document.querySelector('[data-testid="office"]')!.closest(".hidden")).not.toBeNull();
});
