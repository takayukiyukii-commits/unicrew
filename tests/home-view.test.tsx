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
import { agentSend, agentStart, agentStop, type AgentEvent } from "@/lib/tauri";
import { __resetThreadStoreForTest, createThread, loadLastWorkspace, saveLastWorkspace } from "@/lib/storage";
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
// 前のチャットが重ねる画面は body に出る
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
const receive = (event: AgentEvent) => act(async () => events.receive?.(event));
function keep(title: string) {
  const thread = { ...createThread({}), title };
  localStorage.setItem(STORE, JSON.stringify([thread]));
  return thread;
}
/** 左の一覧を広げて前のチャットを開く（中心の画面では一覧が畳まれている） */
async function openClassic() {
  await click("サイドバーを広げる");
  await click("前のチャット");
}

describe("起動は中心の画面。前のチャットと RUNner は一覧から開く", () => {
  it.each([undefined, "chat", "office", "terminal"])("保存された起動画面が %s でも、中心の画面で開く", async (homeView) => {
    if (homeView) localStorage.setItem("unicrew.settings.v2", JSON.stringify({ homeView }));
    await mount();
    expect(visible("office")).toBe(true);
    expect(visible("chat-welcome")).toBe(false);
  });
  it("前のチャットを開き、上の帯で中心の画面に戻る", async () => {
    await mount();
    await openClassic();
    expect(visible("chat-welcome")).toBe(true);
    expect(visible("office")).toBe(false);
    await click("チャットに戻る");
    expect(visible("office")).toBe(true);
    expect(visible("chat-welcome")).toBe(false);
  });
  it.each(["中心の画面", "前のチャット"])("%s の一覧で、RUNner はターミナルのすぐ下にある", async (from) => {
    await mount();
    if (from === "前のチャット") await openClassic();
    else await click("サイドバーを広げる");
    const labels = [...document.querySelectorAll("button")].map((item) => item.textContent);
    expect(labels.indexOf("RUNner")).toBe(labels.indexOf("ターミナル") + 1);
    await click("RUNner");
    expect(visible("runner")).toBe(true);
    expect(visible("terminal")).toBe(false);
  });
  it("RUNner と押して話すは、どの画面でも1つだけ動き続ける", async () => {
    await mount();
    await openClassic();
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
});

describe("会話の一覧は1つ。消す・空で上書きする前に止まる", () => {
  it("過去の会話を読み、前のチャットで続きを開く", async () => {
    keep("保存した相談");
    await mount();
    await click("サイドバーを広げる");
    const title = [...container.querySelectorAll("button")].find((item) => item.textContent?.includes("過去の会話"));
    if (title && ![...container.querySelectorAll("span")].some((item) => item.textContent === "保存した相談")) await act(async () => title.click());
    const row = [...container.querySelectorAll<HTMLElement>("button, span")].find((item) => item.textContent === "保存した相談");
    expect(row).toBeDefined();
    await act(async () => row!.click());
    const next = [...container.querySelectorAll("button")].find((item) => item.textContent === "前のチャットで続ける" || item.textContent === "classic.continue");
    expect(next).toBeDefined();
    await act(async () => next!.click());
    expect(visible("chat-thread")).toBe(true);
    expect(document.querySelector('[data-testid="chat-thread"] h2')?.textContent).toBe("保存した相談");
  });
  it("開いただけでは会話を書き直さず、読み込みに失敗しても空で上書きしない", async () => {
    const thread = keep("残す相談");
    const before = localStorage.getItem(STORE);
    const write = vi.spyOn(Storage.prototype, "setItem");
    load.fails = true;
    await mount();
    await openClassic();
    expect(write.mock.calls.filter(([key]) => key === STORE)).toHaveLength(0);
    write.mockRestore();
    expect(localStorage.getItem(STORE)).toBe(before);
    expect(before).toContain(thread.id);
  });
  it("削除は確認を出し、キャンセルなら残し、確かめたら消す", async () => {
    const thread = keep("消す前に確認する相談");
    await mount();
    await openClassic();
    await act(async () => document.querySelector<HTMLButtonElement>("[data-thread-actions]")!.click());
    await click("会話を削除");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await click("キャンセル");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(localStorage.getItem(STORE)).toContain(thread.id);
    await act(async () => document.querySelector<HTMLButtonElement>("[data-thread-actions]")!.click());
    await click("会話を削除");
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1)!.click());
    expect(localStorage.getItem(STORE) ?? "").not.toContain(thread.id);
    expect(visible("chat-welcome")).toBe(true);
  });
  it("AI が止まったと確かめられない会話は消さない", async () => {
    const thread = keep("動いている相談");
    await mount();
    await openClassic();
    await click("送る");
    vi.mocked(agentStop).mockRejectedValue(new Error("まだ動いています"));
    await act(async () => document.querySelector<HTMLButtonElement>("[data-thread-actions]")!.click());
    await click("会話を削除");
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1)!.click());
    expect(localStorage.getItem(STORE)).toContain(thread.id);
    vi.mocked(agentStop).mockReset();
    vi.mocked(agentStop).mockResolvedValue(undefined);
  });
});

describe("前のチャットは、自分が起動した AI の出来事だけを扱う", () => {
  const ask = (session_id: string, request_id: string): AgentEvent =>
    ({ kind: "permission_request", session_id, request_id, tool_name: "Edit", input: {} });
  const streaming = () => document.querySelector('[data-testid="chat-thread"]')?.getAttribute("data-streaming");

  it("中心の画面の許可の頼みと、起動していない番号は出さない", async () => {
    const thread = keep("相談");
    await mount();
    await openClassic();
    await receive(ask("office.company.staff", "office-request"));
    await receive(ask(thread.id, "before-start"));
    expect(visible("permission")).toBe(false);
    await click("送る");
    await receive(ask("office.company.staff", "office-request"));
    expect(visible("permission")).toBe(false);
    await receive(ask(thread.id, "chat-request"));
    expect(document.querySelector('[data-testid="permission"]')?.textContent).toBe("chat-request");
  });
  it("ほかの画面を見ている間も返事を受け取り、会話に残す", async () => {
    const thread = keep("相談");
    await mount();
    await openClassic();
    await click("送る");
    expect(agentSend).toHaveBeenCalledWith(thread.id, "お願いします", []);
    expect(streaming()).toBe("true");
    await click("チャットに戻る");
    await receive({ kind: "assistant_text", session_id: thread.id, text: "前半" });
    // 続けて届いた分を、画面の更新を待たずに重ねる
    await act(async () => {
      events.receive?.({ kind: "assistant_text", session_id: thread.id, text: "・後半" });
      events.receive?.({ kind: "result", session_id: thread.id, subtype: "success", cost_usd: null, usage: null });
    });
    expect(document.querySelector('[data-role="assistant"]')?.textContent).toBe("前半・後半");
    expect(localStorage.getItem(STORE)).toContain("前半・後半");
    expect(streaming()).toBe("false");
  });
  it("返事の後の使用量や知らない種類の出来事で、応答中に戻さない", async () => {
    const thread = keep("相談");
    await mount();
    await openClassic();
    await click("送る");
    await receive({ kind: "assistant_text", session_id: thread.id, text: "済みました" });
    await receive({ kind: "result", session_id: thread.id, subtype: "success", cost_usd: null, usage: null });
    await receive({ kind: "usage_delta", session_id: thread.id, output_tokens: 9 });
    await receive({ kind: "rate_limit", session_id: thread.id, window: "five_hour", utilization: 1, resets_at: 1 });
    await receive({ kind: "future_event", session_id: thread.id } as unknown as AgentEvent);
    expect(streaming()).toBe("false");
    expect(document.querySelectorAll('[data-role="assistant"]')).toHaveLength(1);
  });
  it("隠れている前のチャットは、Esc で止めない。表に出ていれば止める", async () => {
    keep("相談");
    await mount();
    await openClassic();
    await click("送る");
    const escape = () => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await click("チャットに戻る");
    await escape();
    expect(streaming()).toBe("true");
    await click("前のチャット");
    await escape();
    expect(streaming()).toBe("false");
  });
  it("設定で選んだ Claude のつなぎ方で起動する", async () => {
    localStorage.setItem("unicrew.settings.v2", JSON.stringify({ claudeConnection: "cli" }));
    keep("相談");
    await mount();
    await openClassic();
    await click("送る");
    expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ claudeConnection: "cli" }));
  });
  it("開いただけでは作業フォルダを変えず、会話を選んだときだけ覚える", async () => {
    const thread = { ...createThread({ workspace: "D:/old-chat" }), title: "前のフォルダの相談" };
    localStorage.setItem(STORE, JSON.stringify([thread]));
    saveLastWorkspace("D:/now");
    await mount();
    await openClassic();
    expect(loadLastWorkspace()).toBe("D:/now");
    const row = [...document.querySelectorAll<HTMLElement>("[data-classic-chat] span")].find((item) => item.textContent === thread.title);
    expect(row).toBeDefined();
    await act(async () => row!.click());
    expect(loadLastWorkspace()).toBe("D:/old-chat");
  });
  it("止めた AI の終わりを待ってから、同じ番号で起動し直す", async () => {
    keep("相談");
    await mount();
    await openClassic();
    await click("送る");
    let finish = () => {};
    vi.mocked(agentStop).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await click("止める");
    expect(streaming()).toBe("false");
    await click("送る");
    expect(agentStart).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(agentStart).toHaveBeenCalledTimes(2);
    expect(agentSend).toHaveBeenCalledTimes(2);
  });
  it.each(["ja", "en"] as const)("%s の画面でも、送れなかったことを失敗の印つきで残す", async (locale) => {
    const thread = keep("相談");
    await mount();
    await openClassic();
    await act(async () => setLocale(locale));
    vi.mocked(agentStart).mockRejectedValueOnce(new Error("起動できません"));
    await click("送る");
    const saved = JSON.parse(localStorage.getItem(STORE)!) as { id: string; messages: { role: string; failed?: boolean }[] }[];
    expect(saved.find((item) => item.id === thread.id)?.messages.at(-1)).toMatchObject({ role: "assistant", failed: true });
    expect(streaming()).toBe("false");
  });
});
