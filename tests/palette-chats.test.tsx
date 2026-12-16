import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/components/ExplorerPanel", () => ({ ExplorerPanel: () => null, useExplorerOverlay: () => false }));
vi.mock("@/lib/worktree-window", async (original) => ({
  ...await original<typeof import("@/lib/worktree-window")>(), registerWindow: (ready: () => void) => { ready(); return () => {}; },
}));
vi.mock("@/components/useStarPrompt", () => ({ useStarPrompt: () => {} }));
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
vi.mock("@/lib/telemetry", () => ({ sendLaunchPing: vi.fn() }));
vi.mock("@/lib/app-version", () => ({ useAppVersion: () => "test" }));
vi.mock("@/lib/walkthrough", () => ({ isWalkthroughDone: () => true, resetWalkthrough: vi.fn() }));
vi.mock("@/lib/attention", async (original) => ({
  ...await original<typeof import("@/lib/attention")>(), applyTrayResident: vi.fn(), clearUnread: vi.fn(), reportWorkDone: vi.fn(),
}));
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
vi.mock("@/components/office/OfficePanels", async (original) => ({
  ...await original<typeof import("@/components/office/OfficePanels")>(), BossDesk: () => null, OfficeSide: () => null,
}));
const seen = vi.hoisted(() => ({ host: null as null | import("@/lib/office/runner").RunnerHost }));
vi.mock("@/lib/office/runner", async (original) => {
  const real = await original<typeof import("@/lib/office/runner")>();
  return { ...real, OfficeRunner: class extends real.OfficeRunner {
    constructor(...args: ConstructorParameters<typeof real.OfficeRunner>) { super(...args); seen.host = args[0]; }
  } };
});
vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn(async () => true) }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));

// Ctrl+K から会話を開く道を、会話の画面とコマンドの一覧は本物のまま通す。
import Page from "@/app/page";
import { askUser } from "@/lib/ask-user";
import { showToast } from "@/lib/toast";
import { setLocale } from "@/lib/i18n";
import { __resetStoreForTest, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Office } from "@/lib/office/types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
window.matchMedia ??= (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
HTMLElement.prototype.scrollIntoView ??= () => {};

const now = Date.now();
const names = ["いまの相談", "請求書", "見積り", "議事録", "ロゴ案", "写真選び", "古い企画"];
const offices = names.map((name, i): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name, workspace: "D:/work/site", now: now - i * 1000 }), id: "o" + i }));
let container: HTMLDivElement;
let root: Root;
const mount = async (list = offices) => {
  expect(saveOffices(list)).toBe(true);
  saveActiveOfficeId("o0");
  await act(async () => { root.render(<Page />); });
};
const key = (props: KeyboardEventInit, target: EventTarget = document) => act(async () => {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...props }));
});
const palette = () => document.querySelector("[data-command-palette]")!;
const box = () => palette().querySelector("input")!;
const openPalette = () => key({ key: "k", ctrlKey: true });
const rows = () => [...palette().querySelectorAll("button[data-cmd-index]")].map((el) => el.querySelector(".truncate")!.textContent);
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), value);
  box().dispatchEvent(new Event("input", { bubbles: true }));
});
const opened = () => seen.host!.getRun()!.officeId;

beforeEach(() => {
  localStorage.clear();
  __resetStoreForTest();
  setLocale("ja");
  vi.mocked(askUser).mockClear();
  vi.mocked(showToast).mockClear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("開いた直後に最近の5件が新しい順で先頭に並び、その下は今までの操作。打てば6件目以降も出る", async () => {
  await mount([offices[0]]);
  await openPalette();
  const before = rows();
  expect(before).not.toContain("いまの相談");
  await act(async () => root.unmount());
  root = createRoot(container);
  __resetStoreForTest();
  await mount();
  await openPalette();
  expect(rows()).toEqual([...names.slice(1, 6), ...before]);
  expect(palette().querySelector("button[data-cmd-index]")!.textContent).toMatch(/^請求書site · .+会話$/);
  await type("古い");
  expect(rows()[0]).toBe("古い企画");
  await type("いまの相談");
  expect(rows()).not.toContain("いまの相談");
});

it("文字を打っている間は、会話の保存を読み直さない", async () => {
  await mount();
  await openPalette();
  const read = vi.spyOn(Storage.prototype, "getItem");
  await type("請求");
  await type("請求書");
  expect(read.mock.calls.filter(([name]) => name.startsWith("unicrew.projects.run."))).toEqual([]);
  read.mockRestore();
});

it("Enter で移る。日本語の変換中の Enter では移らない", async () => {
  await mount();
  await openPalette();
  await type("見積り");
  await key({ key: "Enter", isComposing: true }, box());
  expect(opened()).toBe("o0");
  await key({ key: "Enter" }, box());
  expect(document.querySelector("[data-command-palette]")).toBeNull();
  expect(opened()).toBe("o2");
  expect(askUser).not.toHaveBeenCalled();
});

it("作業中は、移る前に確かめる", async () => {
  vi.mocked(askUser).mockResolvedValueOnce(false);
  await mount();
  const run = seen.host!.getRun()!;
  const lead = offices[0].staff.find((s) => s.lead)!.id;
  await act(async () => seen.host!.setRun({ ...run, busy: true, staff: { ...run.staff, [lead]: { ...run.staff[lead], status: "working", started: true } } }));
  for (const expected of ["o0", "o1"]) {
    await openPalette();
    await key({ key: "Enter" }, box());
    expect(opened()).toBe(expected);
  }
  expect(askUser).toHaveBeenCalledTimes(2);
});

it("ほかの画面から選ぶと、会話の画面に切り替えてから開く", async () => {
  await mount();
  const shown = () => !document.querySelector(".crew-shell")!.closest(".hidden");
  await openPalette();
  await type("RUNner");
  await key({ key: "Enter" }, box());
  expect(shown()).toBe(false);
  await openPalette();
  await type("議事録");
  await key({ key: "Enter" }, box());
  expect(shown()).toBe(true);
  expect(opened()).toBe("o3");
  expect(showToast).not.toHaveBeenCalled();
});

it("文章の欄の Ctrl+Shift+上下は、切り替える AI がいれば移り、いなければ文字の選択に使う", async () => {
  const press = async () => {
    const shell = document.querySelector(".crew-shell")!;
    const composer = shell.appendChild(document.createElement("div"));
    composer.dataset.chatComposer = "";
    const input = composer.appendChild(document.createElement("textarea"));
    const event = new KeyboardEvent("keydown", { key: "ArrowDown", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(event); });
    composer.remove();
    return event.defaultPrevented;
  };
  await mount();
  expect(await press()).toBe(true);
  expect(showToast).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  root = createRoot(container);
  __resetStoreForTest();
  await mount([{ ...offices[0], staff: offices[0].staff.filter((s) => s.lead) }]);
  expect(await press()).toBe(false);
  expect(showToast).not.toHaveBeenCalled();
});
