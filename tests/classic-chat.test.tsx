import React, { act, useEffect, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const events = vi.hoisted(() => ({ receive: null as ((event: import("@/lib/tauri").AgentEvent) => void) | null }));
vi.mock("@/lib/tauri", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/tauri")>(),
  isTauri: () => false,
  agentStart: vi.fn(async () => {}),
  agentSend: vi.fn(async () => {}),
  agentStop: vi.fn(async () => {}),
  agentPermissionResponse: vi.fn(async () => {}),
  checkpointCreate: vi.fn(async () => null),
  listenAgentEvents: vi.fn(async (receive: typeof events.receive) => {
    events.receive = receive;
    return () => { events.receive = null; };
  }),
}));
vi.mock("@/lib/attention", () => ({ reportWorkDone: vi.fn() }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
// 右の欄は本物を出し、参加者の増減などの操作だけ直接呼べるようにする
const right = vi.hoisted(() => ({ props: null as import("react").ComponentProps<typeof import("@/components/RightPane").RightPane> | null }));
vi.mock("@/components/RightPane", async (importOriginal) => {
  const { RightPane } = await importOriginal<typeof import("@/components/RightPane")>();
  return { RightPane: (props: import("react").ComponentProps<typeof RightPane>) => { right.props = props; return <RightPane {...props} />; } };
});

import { ClassicChat, type ReleaseConversation } from "@/components/ClassicChat";
import { setLocale } from "@/lib/i18n";
import { createThread } from "@/lib/storage";
import { agentPermissionResponse, agentSend, agentStart, agentStop, checkpointCreate } from "@/lib/tauri";
import { reportWorkDone } from "@/lib/attention";
import { closeSignedOut } from "@/lib/sign-out";
import { showToast } from "@/lib/toast";
import type { AppSettings, Provider, Thread } from "@/lib/types";

// 子の部品を本物のまま組み立て、前のチャットの一通りの操作がつながっていることを見る。
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
let container: HTMLDivElement;
let root: Root;
let current: Thread[] = [];
const none = () => {};
const noFolder = async () => null;
const settings: AppSettings = { authMode: "subscription", showActivity: true };
const navigation = {
  mainView: "classic" as const, runnerUnseen: 0, explorerOpen: false, collapsed: false, onOpenOffice: none, onOpenTerminal: none,
  onOpenRunner: none, onOpenAddons: none, onToggleExplorer: none, onExpand: none,
};
const menus = [{ id: "file", label: "ファイル", items: [] }, { id: "view", label: "表示", items: [] }, { id: "help", label: "ヘルプ", items: [] }];
const commands = { current: null as (() => import("@/lib/commands").Command[]) | null };
const release = { current: null as ReleaseConversation | null };
type HostProps = Partial<Pick<ComponentProps<typeof ClassicChat>, "active" | "onShow" | "pickFolder">>;

function Host({ initial, ...given }: { initial: Thread[] } & HostProps) {
  const [threads, setThreads] = useState(initial);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { current = threads; }, [threads]);
  return <>
    <div ref={setSlot} />
    <ClassicChat active blocked={false} threads={threads} setThreads={setThreads} settings={settings} onSettings={none} appVersion="test"
      request={null} onShow={none} onOpenSettings={none} onStartFreeMode={none} onDelete={none} pickFolder={noFolder}
      onRememberWorkspace={none} onActiveWorkspace={none} onOverlay={none} characterRevision={0} menus={menus} menuSlot={slot}
      commands={commands} release={release} navigation={navigation} {...given} />
  </>;
}
beforeEach(() => {
  localStorage.clear();
  setLocale("ja");
  Element.prototype.scrollTo ??= none as typeof Element.prototype.scrollTo;
  Element.prototype.scrollIntoView ??= none;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});
const mount = (threads: Thread[], given: HostProps = {}) => act(async () => { root.render(<Host initial={threads} {...given} />); });
const press = (init: KeyboardEventInit) => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
const nextMode = () => press({ key: "Tab", shiftKey: true });
const command = (id: string) => act(async () => { await commands.current!().find((item) => item.id === id)!.run(); });
const find = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
/** 文言の取り込み前はキーのまま出る */
const either = (ja: string, key: string) => find(ja) ?? find(key);
const answer = (sid: string, text = "済みました") => act(async () => {
  events.receive?.({ kind: "assistant_text", session_id: sid, text });
  events.receive?.({ kind: "result", session_id: sid, subtype: "success", cost_usd: null, usage: null });
});
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function say(text: string) {
  const field = container.querySelector<HTMLTextAreaElement>("section textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })); });
}

it("会話が無ければ最初の案内、メニューには会話の操作を足して出す", async () => {
  await mount([]);
  const names = [...container.querySelectorAll("button")].map((item) => item.textContent?.trim());
  for (const name of ["ファイル", "表示", "ウィンドウ", "ヘルプ", "RUNner"]) expect(names).toContain(name);
  const ids = commands.current!().map((item) => item.id);
  expect(ids).toEqual(expect.arrayContaining(["thread.new", "conversation.search", "split.toggle", "queue.toggle", "abort.all"]));
});

it("入力して送り、応答中に送った分は順番に待たせて続けて送る", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  expect(agentSend).toHaveBeenLastCalledWith(thread.id, "1つ目", []);
  await say("2つ目");
  expect(agentSend).toHaveBeenCalledTimes(1);
  await act(async () => {
    events.receive?.({ kind: "assistant_text", session_id: thread.id, text: "済みました" });
    events.receive?.({ kind: "result", session_id: thread.id, subtype: "success", cost_usd: null, usage: null });
  });
  expect(agentSend).toHaveBeenLastCalledWith(thread.id, "2つ目", []);
  expect(current[0].messages.map((message) => message.content)).toEqual(["1つ目", "済みました", "2つ目"]);
});

const contents = () => current[0].messages.map((message) => message.content);

it("返事の後に AI の処理が終わっていたら、次の送信で起動し直して1回だけ送る", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await act(async () => events.receive?.({ kind: "error", session_id: thread.id, message: "PI_NO_MODEL" }));
  vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: PI_ENDED"));
  await say("2つ目");
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(vi.mocked(agentSend).mock.calls.map((call) => call[1])).toEqual(["1つ目", "2つ目", "2つ目"]);
  await answer(thread.id);
  expect(contents()).toEqual(["1つ目", expect.stringContaining("/login と入力"), "2つ目", "済みました"]);
});

it("起動し直している間に設定を変えたら、新しい設定で送る。止めたら送らない", async () => {
  for (const stop of [false, true]) {
    vi.clearAllMocks();
    const thread = { ...createThread({}), title: "相談" };
    await act(async () => root.render(<Host key={String(stop)} initial={[thread]} />));
    await say("1つ目");
    await answer(thread.id);
    const stopped = later<void>();
    vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: PI_ENDED"));
    vi.mocked(agentStop).mockImplementationOnce(() => stopped.promise);
    await say("2つ目");
    if (stop) await press({ key: "Escape" });
    else await nextMode();
    await act(async () => stopped.resolve());
    expect(agentSend).toHaveBeenCalledTimes(stop ? 2 : 3);
    expect(contents()).toEqual(["1つ目", "済みました", "2つ目"]);
    if (!stop) expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ permissionMode: "plan" }));
  }
});

it("起動し直しても送れなければ、理由を言葉にして残す。起動したばかりの AI には送り直さない", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: PI_ENDED"));
  await say("1つ目");
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(contents().at(-1)).toContain("Pi が途中で終了しました。");
  await say("2つ目");
  await answer(thread.id);
  vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: PI_ENDED")).mockRejectedValueOnce(new Error("session error: PI_ENDED"));
  await say("3つ目");
  expect(agentSend).toHaveBeenCalledTimes(4);
  expect(current[0].messages.filter((message) => message.failed)).toHaveLength(2);
  expect(contents().join()).not.toContain("PI_ENDED");
});

it("標準エラーの知らせの後も動いている AI は、起動し直さずに使い続ける", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await act(async () => events.receive?.({ kind: "error", session_id: thread.id, message: "Error: 途中の知らせ" }));
  await act(async () => events.receive?.({ kind: "result", session_id: thread.id, subtype: "error_during_execution", cost_usd: null, usage: null }));
  // 理由はもう届いている。失敗の終わりで、もう1行足さない
  expect(contents()).toHaveLength(2);
  await say("2つ目");
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentStop).not.toHaveBeenCalled();
});

it.each([["PI_LIMIT_FAILED", "残高が足りません"], ["PI_LOGIN_FAILED", "つなぎ直してください"], ["PI_CUT_FAILED", "途中で切れました"], ["PI_FAILED", "Pi の設定と"]])(
  "返事の失敗 %s は、中身が空でも理由を1行だけ残す", async (subtype, words) => {
    const thread = { ...createThread({}), title: "相談" };
    await mount([thread]);
    await say("1つ目");
    await act(async () => events.receive?.({ kind: "result", session_id: thread.id, subtype, cost_usd: null, usage: null }));
    expect(contents()).toEqual(["1つ目", expect.stringContaining(words)]);
    expect(current[0].messages[1].failed).toBe(true);
    expect(contents()[1]).not.toContain(subtype);
    expect(contents()[1].includes("利用上限に達しました**")).toBe(subtype === "PI_LIMIT_FAILED");
  });

it("仕事を続けたままの知らせは、書きかけの返事に混ぜずに1行で残す", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await act(async () => events.receive?.({ kind: "assistant_text", session_id: thread.id, text: "調べて" }));
  for (const code of ["PI_QUESTION", "なぞ"]) await act(async () => events.receive?.({ kind: "notice", session_id: thread.id, code }));
  await answer(thread.id, "います");
  expect(contents()).toEqual(["1つ目", expect.stringContaining("取り消しました"), "調べています"]);
});

it("ログアウトした AI の接続は返事が終わっていれば止め、番号と会話を残して次の送信で起動し直す", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "codex", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("1つ目");
  const sid = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: sid, cli_session_id: "codex-1" }));
  await act(async () => { expect(await closeSignedOut("codex-acp")).toBe(false); });
  expect(agentStop).not.toHaveBeenCalled();
  await answer(sid);
  await act(async () => { expect(await closeSignedOut("grok")).toBe(true); });
  expect(agentStop).not.toHaveBeenCalled();
  await act(async () => { expect(await closeSignedOut("codex-acp")).toBe(true); });
  expect(vi.mocked(agentStop).mock.calls).toEqual([[sid]]);
  expect(current[0].messages.map((message) => message.content)).toEqual(["1つ目", "済みました"]);
  await say("2つ目");
  expect(vi.mocked(agentStart).mock.calls[1][0]).toMatchObject({ provider: "codex", resumeCliSessionId: "codex-1" });
});

it("続きの番号は Claude と Codex の分だけ覚え、ほかの AI の番号を Claude の物にしない", async () => {
  const thread: Thread = {
    ...createThread({ splitMode: true }), title: "相談", claudeSessionId: "claude-old",
    participants: [{ id: "p1", provider: "opencode", characterId: "tmpl-claude-normal" }, { id: "p2", provider: "claude", characterId: "tmpl-claude-normal" }],
  };
  await mount([thread]);
  await say("お願い");
  const started = vi.mocked(agentStart).mock.calls.map(([call]) => call);
  const sid = (provider: string) => started.find((call) => call.provider === provider)!.sessionId;
  const number = (provider: string, id: string) => act(async () => {
    events.receive?.({ kind: "cli_session_id", session_id: sid(provider), cli_session_id: id });
  });
  await number("opencode", "ses_opencode");
  expect(current[0]).toMatchObject({ claudeSessionId: "claude-old" });
  expect(current[0].codexSessionId).toBeUndefined();
  await number("claude", "claude-new");
  expect(current[0]).toMatchObject({ claudeSessionId: "claude-new" });
});

it("会議は1人ずつ話し、後の人に前の発言を渡す。止めたら次の人へ進まない", async () => {
  const thread: Thread = {
    ...createThread({ splitMode: true, conferenceMode: true }), title: "会議",
    participants: [{ id: "p1", provider: "claude", characterId: "tmpl-claude-normal" }, { id: "p2", provider: "codex", characterId: "tmpl-codex-normal" }],
  };
  await mount([thread]);
  await say("どちらがよい？");
  expect(agentStart).toHaveBeenCalledTimes(1);
  const first = vi.mocked(agentSend).mock.calls[0][0];
  expect(first).toContain(thread.id);
  await act(async () => {
    events.receive?.({ kind: "assistant_text", session_id: first, text: "案Aを推します" });
    events.receive?.({ kind: "result", session_id: first, subtype: "success", cost_usd: null, usage: null });
  });
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(vi.mocked(agentSend).mock.calls[1][1]).toContain("案Aを推します");
  await act(async () => { await release.current!(thread.id).then((undo) => undo()); });
  expect(agentSend).toHaveBeenCalledTimes(2);
  // 止めた後に遅れて届いた返事は足さない
  const before = current[0].messages.length;
  await act(async () => events.receive?.({ kind: "assistant_text", session_id: vi.mocked(agentSend).mock.calls[1][0], text: "遅れた返事" }));
  expect(current[0].messages).toHaveLength(before);
});

it("止められなかった AI は知らせを出し、強制停止を選べる", async () => {
  const thread = { ...createThread({}), title: "止まらない相談" };
  await mount([thread]);
  await say("お願い");
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("AGENT_STOP_UNCONFIRMED"));
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  const banner = container.querySelector('[role="alert"]');
  expect(banner?.textContent).toContain("止まらない相談");
  await act(async () => [...banner!.querySelectorAll("button")].at(-1)!.click());
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toContain("止まらない相談");
});

it("送り直しのための停止が終わらないとき、知らせの帯から止めたら、待っていた送信もやめる", async () => {
  for (const force of [false, true]) {
    vi.clearAllMocks();
    const thread = { ...createThread({}), title: "相談" };
    await act(async () => root.render(<Host key={String(force)} initial={[thread]} />));
    await say("1つ目");
    await answer(thread.id);
    const stopping = later<void>();
    vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: PI_ENDED"));
    vi.mocked(agentStop).mockRejectedValueOnce(new Error("AGENT_STOP_UNCONFIRMED")).mockImplementationOnce(() => stopping.promise);
    await say("2つ目");
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="alert"] button')].at(force ? -1 : 0)!.click());
    if (force) await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1)!.click());
    await act(async () => stopping.resolve());
    expect(agentSend).toHaveBeenCalledTimes(2);
    expect(agentStart).toHaveBeenCalledTimes(1);
    // 「応答中」が残っていれば、次の依頼は送られずに順番待ちになる
    await say("3つ目");
    expect(agentSend).toHaveBeenCalledTimes(3);
    expect(contents()).toEqual(["1つ目", "済みました", "2つ目", "3つ目"]);
  }
});

it("言葉にできた失敗には、関係のない案内を足さない", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await act(async () => events.receive?.({ kind: "error", session_id: thread.id, message: "PI_CUT_FAILED" }));
  expect(contents().at(-1)).toContain("作業を小さく分けて");
  expect(contents().at(-1)).not.toContain("ネットワーク");
  await say("2つ目");
  await act(async () => events.receive?.({ kind: "error", session_id: thread.id, message: "boom" }));
  expect(contents().at(-1)).toContain("ネットワーク");
});

it("同じ番号の道具がもう一度届いたら、行を増やさずに入力を差し替える", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("作って");
  const used = (tool_name: string, tool_input: Record<string, unknown>) => events.receive?.({ kind: "tool_use", session_id: thread.id, tool_use_id: "w1", tool_name, tool_input });
  await act(async () => {
    used("Write", {});
    used("Edit", { file_path: "a.html" });
    events.receive?.({ kind: "tool_result", session_id: thread.id, tool_use_id: "w1", is_error: true, content: "" });
  });
  await answer(thread.id);
  expect(current[0].messages.at(-1)?.blocks?.filter((block) => block.kind === "tool_use")).toEqual([
    expect.objectContaining({ toolUseId: "w1", toolName: "Edit", input: { file_path: "a.html" }, status: "errored" }),
  ]);
});

it("中身の届いていない許可の頼みには、届いていないと書く", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("お願い");
  await act(async () => events.receive?.({ kind: "permission_request", session_id: thread.id, request_id: "r1", tool_name: "Bash", input: null }));
  expect(document.body.textContent).toContain("くわしい中身が届いていません");
});

it("許可の頼みには、どの会話からかを添える", async () => {
  const thread = { ...createThread({}), title: "許可の相談" };
  await mount([thread]);
  await say("お願い");
  await act(async () => events.receive?.({ kind: "permission_request", session_id: thread.id, request_id: "r1", tool_name: "Bash", input: { command: "ls" } }));
  expect(document.body.textContent).toContain("ls");
  expect(document.body.textContent).toMatch(/会話: 許可の相談|classic\.permissionFrom/);
});

it("別の会話の AI が同じ番号で許可を求めても、どちらも確認でき、それぞれに返事が届く", async () => {
  const participants = [1, 2].map((n) => ({ id: `p${n}`, provider: "qwen" as const, characterId: "tmpl-claude-normal" }));
  const thread: Thread = { ...createThread({ splitMode: true }), title: "相談", participants };
  await mount([thread]);
  await say("作って");
  const ask = (slot: string, command: string) => act(async () => events.receive?.({
    kind: "permission_request", session_id: `${thread.id}::${slot}`, request_id: "qwen-perm-0", tool_name: "Bash", input: { command } }));
  await ask("p1", "make-one");
  await ask("p2", "make-two");
  await ask("p2", "make-two");
  const decide = (name: string) => act(async () => [...document.querySelectorAll("button")].find((item) => item.textContent === name)!.click());
  expect(document.body.textContent).toContain("make-one");
  await decide("今回だけ許可");
  expect(document.body.textContent).not.toContain("make-one");
  expect(document.body.textContent).toContain("make-two");
  await decide("拒否");
  expect(document.body.textContent).not.toContain("make-two");
  expect(vi.mocked(agentPermissionResponse).mock.calls).toEqual([[`${thread.id}::p1`, "qwen-perm-0", "allow_once"], [`${thread.id}::p2`, "qwen-perm-0", "deny"]]);
});

const talked = (provider: Provider): Thread => ({
  ...createThread({}), title: "相談", persistentMemory: "名前は青木", participants: [{ id: "p1", provider, characterId: "tmpl-claude-normal" }],
  messages: [{ id: "m1", role: "user", content: "犬の話", createdAt: 1 }, { id: "m2", role: "assistant", content: "犬はかわいい", createdAt: 2 }],
});
const sent = () => vi.mocked(agentSend).mock.calls.map((call) => call[1]);

it.each(["qwen", "goose", "opencode", "kiro", "kimi", "grok", "codex-acp", "antigravity"] as const)(
  "起動で指示を受け取らない %s には、覚えてほしいことと直近の会話を最初の発言で1回だけ渡す", async (provider) => {
    const thread = talked(provider);
    await mount([thread]);
    await say("続き");
    expect(sent()[0]).toContain("名前は青木");
    expect(sent()[0]).toContain("犬はかわいい");
    expect(sent()[0]).toMatch(/\n続き$/);
    await answer(vi.mocked(agentStart).mock.calls[0][0].sessionId);
    await say("もう一つ");
    expect(sent()[1]).toBe("もう一つ");
    expect(contents()).toEqual(["犬の話", "犬はかわいい", "続き", "済みました", "もう一つ"]);
  });

it.each(["claude", "codex", "gemini"] as const)("起動で指示を受け取る %s には、発言に重ねない", async (provider) => {
  await mount([talked(provider)]);
  await say("続き");
  expect(sent()).toEqual(["続き"]);
  expect(vi.mocked(agentStart).mock.calls[0][0].systemPrompt).toContain("名前は青木");
});

it.each(["送れなかった", "起動できなかった", "起動の途中で止めた"] as const)("最初の発言を%sときは、次の発言で指示を渡す", async (how) => {
  await mount([talked("qwen")]);
  const starting = later<void>();
  if (how === "送れなかった") vi.mocked(agentSend).mockRejectedValueOnce(new Error("boom"));
  else if (how === "起動できなかった") vi.mocked(agentStart).mockRejectedValueOnce(new Error("boom"));
  else vi.mocked(agentStart).mockImplementationOnce(() => starting.promise);
  await say("続き");
  if (how === "起動の途中で止めた") {
    await press({ key: "Escape" });
    await act(async () => starting.resolve());
    expect(agentSend).not.toHaveBeenCalled();
  }
  await say("もう一度");
  expect(sent().at(-1)).toMatch(/名前は青木[\s\S]*\nもう一度$/);
});

it.each([
  ["終わりにだけ届く", [], { input_tokens: 80, output_tokens: 7, cached_input_tokens: 30 }, [80, 7, 30, 0]],
  ["途中と終わりの両方に届く", [[50, 4], [80, 7]], { input_tokens: 80, output_tokens: 7, cache_read_input_tokens: 30, cache_creation_input_tokens: 5 }, [80, 7, 30, 5]],
  ["終わりに数が無い", [[50, 4]], { unsplit_tokens: 9 }, [50, 4, 0, 0]],
] as const)("使用量が%s AI でも、返事に1回分だけ残す", async (_, deltas, usage, [input, output, read, write]) => {
  for (const subtype of ["success", "PI_FAILED"]) {
    const thread = { ...createThread({}), title: "相談" };
    await act(async () => root.render(<Host key={subtype} initial={[thread]} />));
    await say("1つ目");
    await act(async () => {
      events.receive?.({ kind: "assistant_text", session_id: thread.id, text: "済みました" });
      for (const [i, o] of deltas) events.receive?.({ kind: "usage_delta", session_id: thread.id, input_tokens: i, output_tokens: o } as import("@/lib/tauri").AgentEvent);
      events.receive?.({ kind: "result", session_id: thread.id, subtype, cost_usd: null, usage });
    });
    expect(current[0].messages[1].stats).toMatchObject({ inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheCreationTokens: write });
  }
});

it("順番待ちがあるときに許可のモードを変えたら、次の指示は変えた後のモードで起動する", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await say("2つ目");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ permissionMode: "acceptEdits" }));
  await nextMode();
  expect(current[0].permissionMode).toBe("plan");
  expect(agentSend).toHaveBeenLastCalledWith(thread.id, "2つ目", []);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ permissionMode: "plan" }));
});

it("順番待ちがあるときに作業フォルダを変えたら、次の指示は変えた後のフォルダで起動する", async () => {
  const thread = { ...createThread({ workspace: "D:/old" }), title: "相談" };
  await mount([thread], { pickFolder: async () => "D:/new" });
  await say("1つ目");
  await say("2つ目");
  await command("workspace.change");
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ workspace: "D:/new" }));
  expect(checkpointCreate).toHaveBeenLastCalledWith("D:/new", thread.id);
});

it("停止の終わりを待つ間に送って、さらに設定を変えても、起動の直前の設定で1回だけ送る", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await answer(thread.id);
  const stopped = later<void>();
  vi.mocked(agentStop).mockImplementationOnce(() => stopped.promise);
  await act(async () => right.props!.onChangePersistentMemory!("古いメモ"));
  await say("2つ目");
  await act(async () => right.props!.onChangePersistentMemory!("新しいメモ"));
  expect(agentSend).toHaveBeenCalledTimes(1);
  await act(async () => stopped.resolve());
  expect(agentStart).toHaveBeenCalledTimes(2);
  const prompt = vi.mocked(agentStart).mock.calls[1][0].systemPrompt;
  expect(prompt).toContain("新しいメモ");
  expect(prompt).not.toContain("古いメモ");
  // いま送る発言を、過去の会話として二重に渡さない
  expect(prompt).not.toContain("2つ目");
  expect(vi.mocked(agentSend).mock.calls.map((call) => call[1])).toEqual(["1つ目", "2つ目"]);
});

it("停止の終わりを待つ間にモデルだけを変えても、起動の直前のモデルを使う", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await answer(thread.id);
  const stopped = later<void>();
  vi.mocked(agentStop).mockImplementationOnce(() => stopped.promise);
  await nextMode();
  await say("2つ目");
  const before = vi.mocked(agentStart).mock.calls[0][0].model;
  const model = before === "haiku" ? "opus" : "haiku";
  await act(async () => right.props!.onChangeModel(model));
  await act(async () => stopped.resolve());
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ model, permissionMode: "plan" }));
});

it("参加者を足したら、順番待ちの指示は増えた後の全員に届く", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await say("2つ目");
  await act(async () => right.props!.onAddParticipant!({ provider: "codex", characterId: "tmpl-codex-normal" }));
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  const ids = current[0].participants!.map((slot) => `${thread.id}::${slot.id}`);
  expect(ids).toHaveLength(2);
  expect(vi.mocked(agentSend).mock.calls.filter((call) => call[1] === "2つ目").map((call) => call[0])).toEqual(ids);
});

it("参加者を外したら、その人の AI を止め、順番待ちの指示は残る人だけに届く", async () => {
  const participants = [1, 2, 3].map((n) => ({ id: `p${n}`, provider: "claude" as const, characterId: "tmpl-claude-normal" }));
  const thread: Thread = { ...createThread({ splitMode: true }), title: "相談", participants };
  await mount([thread]);
  await say("1つ目");
  await say("2つ目");
  await answer(`${thread.id}::p1`);
  await answer(`${thread.id}::p2`);
  await act(async () => right.props!.onRemoveParticipant!("p3"));
  expect(agentStop).toHaveBeenCalledWith(`${thread.id}::p3`);
  expect(vi.mocked(agentSend).mock.calls.filter((call) => call[1] === "2つ目").map((call) => call[0])).toEqual([`${thread.id}::p1`, `${thread.id}::p2`]);
});

it("復元点を作っている間に設定を変えても、新しい設定で送る。利用者が止めたら送らずに知らせる", async () => {
  const thread = { ...createThread({ workspace: "D:/work" }), title: "相談" };
  await mount([thread]);
  let point = later<null>();
  vi.mocked(checkpointCreate).mockImplementationOnce(() => point.promise);
  await say("1つ目");
  await nextMode();
  expect(agentSend).not.toHaveBeenCalled();
  await act(async () => point.resolve(null));
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ permissionMode: "plan" }));
  expect(agentSend).toHaveBeenCalledWith(thread.id, "1つ目", []);
  expect(showToast).not.toHaveBeenCalled();

  await answer(thread.id);
  point = later<null>();
  vi.mocked(checkpointCreate).mockImplementationOnce(() => point.promise);
  await say("2つ目");
  await press({ key: "Escape" });
  await act(async () => point.resolve(null));
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledTimes(1);
  expect(vi.mocked(showToast).mock.calls[0][0]).toMatch(/相談|classic\.notSent/);
});

it.each(["Esc", "全部止める"])("%s で止めたら送信待ちは流さず、続けるか消すかを選べる", async (how) => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  for (const text of ["2つ目", "3つ目"]) await say(text);
  if (how === "Esc") await press({ key: "Escape" });
  else await command("abort.all");
  expect(agentSend).toHaveBeenCalledTimes(1);
  await act(async () => either("続ける", "classic.queueResume")!.click());
  expect(agentSend).toHaveBeenLastCalledWith(thread.id, "2つ目", []);
  expect(either("続ける", "classic.queueResume")).toBeUndefined();
  await press({ key: "Escape" });
  expect(agentSend).toHaveBeenCalledTimes(2);
  await act(async () => either("消す", "classic.queueClear")!.click());
  expect(either("消す", "classic.queueClear")).toBeUndefined();
  await say("新しい指示");
  await answer(thread.id);
  expect(vi.mocked(agentSend).mock.calls.map((call) => call[1])).toEqual(["1つ目", "2つ目", "新しい指示"]);
});

it("止めたら、タスクの一覧の次の仕事も勝手に始めない", async () => {
  await mount([{ ...createThread({}), title: "タスク" }]);
  await command("queue.toggle");
  const area = [...container.querySelectorAll("textarea")].at(-1)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "一つ目\n二つ目");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { find("追加")!.click(); });
  const rest = () => act(async () => { await new Promise((done) => setTimeout(done, 900)); });
  await rest();
  expect(agentSend).toHaveBeenCalledTimes(1);
  await press({ key: "Escape" });
  await rest();
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect([...container.querySelectorAll("label")].find((item) => item.textContent?.includes("自動進行"))!.querySelector("input")!.checked).toBe(false);
});

it("書きかけの文と送信待ちに、終了の確認が数える印を付ける。隠れていても残す", async () => {
  const marked = () => document.querySelectorAll("[data-quit-draft]").length;
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  expect(marked()).toBe(0);
  const field = container.querySelector<HTMLTextAreaElement>("section textarea")!;
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await type("書きかけ");
  expect(marked()).toBe(1);
  await act(async () => { root.render(<Host initial={[thread]} active={false} />); });
  expect(marked()).toBe(1);
  await act(async () => { root.render(<Host initial={[thread]} />); });
  await say("1つ目");
  expect(marked()).toBe(0);
  await say("2つ目");
  expect(marked()).toBe(1);
  await answer(thread.id);
  expect(marked()).toBe(0);
});

it("題名の変更は、変換を確定する Enter では決まらない", async () => {
  const thread = { ...createThread({}), title: "前の題名" };
  await mount([thread]);
  const pencil = [...container.querySelectorAll("button")].find((item) => item.querySelector(".lucide-pencil"))!;
  await act(async () => pencil.click());
  const field = [...container.querySelectorAll("input")].find((item) => item.value === "前の題名")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "新しい題名");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const enter = (init: KeyboardEventInit) => act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); });
  await enter({ keyCode: 229 });
  await enter({ isComposing: true });
  expect(current[0].title).toBe("前の題名");
  await enter({});
  expect(current[0].title).toBe("新しい題名");
});

it("ほかの画面からの操作は、画面が要る物だけ前のチャットへ切り替え、全部止めるはその場で効く", async () => {
  const onShow = vi.fn();
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread], { onShow });
  await say("お願い");
  await act(async () => { root.render(<Host initial={[thread]} active={false} onShow={onShow} />); });
  onShow.mockClear();
  const items = commands.current!();
  expect(items.every((item) => item.category === "前のチャット" && !item.shortcut)).toBe(true);
  expect(items.find((item) => item.id === `thread.go.${thread.id}`)?.enabled).toBe(true);
  await command("abort.all");
  expect(onShow).not.toHaveBeenCalled();
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  await command("conversation.search");
  expect(onShow).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("会話の検索の欄は、変換を確定する Enter で結果へ移らない", async () => {
  const thread = { ...createThread({}), title: "さがす相談" };
  await mount([thread]);
  await command("conversation.search");
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "さがす");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const enter = (keyCode: number) => act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode, bubbles: true, cancelable: true })); });
  await enter(229);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await enter(13);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each([["authentication_failed:401:Please run /login", "ログインが切れています"], ["rate_limit:429:You've hit your usage limit", "利用枠を使い切りました"],
  ["invalid_request::API Error: flagged", "API Error: flagged"]])("Claude の失敗は、返事ではなく失敗として1行だけ残す（%s）", async (rest, words) => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await act(async () => events.receive?.({ kind: "result", session_id: thread.id, subtype: `claude_error:${rest}`, cost_usd: null, usage: null }));
  expect(contents()).toEqual(["1つ目", expect.stringContaining(words)]);
  expect(current[0].messages[1].failed).toBe(true);
  expect(contents()[1]).not.toMatch(/claude_error|利用上限に達しました/);
  // 別の窓を見ていても、止まったことに気づける
  expect(vi.mocked(reportWorkDone).mock.calls).toEqual([[{ title: "作業が途中で止まりました：相談", body: expect.stringContaining(words), notify: true }]]);
  expect(vi.mocked(reportWorkDone).mock.calls[0][0].body).not.toContain("\n");
});
