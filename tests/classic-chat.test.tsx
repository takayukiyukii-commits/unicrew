import React, { act, useEffect, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const events = vi.hoisted(() => ({ receive: null as ((event: import("@/lib/tauri").AgentEvent) => void) | null }));
vi.mock("@/lib/tauri", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/tauri")>(),
  isTauri: () => false,
  agentStart: vi.fn(async () => {}),
  getApiKeyState: vi.fn(async () => null),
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
import { getCharacter, loadUserCharacters, saveUserCharacters } from "@/lib/characters";
import { buildPeekOtherPanesContext } from "@/lib/classic-prompts";
import { effectiveParticipants, lineupOf, withResumeId } from "@/lib/participants";
import { conclusionsStale, withPendingConclusion } from "@/lib/side";
import { createThread } from "@/lib/storage";
import { getApiKeyState, agentPermissionResponse, agentSend, agentStart, agentStop, checkpointCreate } from "@/lib/tauri";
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
type HostProps = Partial<Pick<ComponentProps<typeof ClassicChat>, "active" | "onShow" | "pickFolder" | "settings">>;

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
  // 返事は、この版が保存した形（書いたキャラクターの控えがある）。控えの無い返事（前の版のもの）は、別の AI に引き継がない
  messages: [{ id: "m1", role: "user", content: "犬の話", createdAt: 1 }, { id: "m2", role: "assistant", content: "犬はかわいい", createdAt: 2, participantCharacterId: "tmpl-claude-normal" }],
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

it("参加者を足したら、順番待ちの指示は黙って足した人へ流さない。続けると選んだら、増えた後の全員に届く", async () => {
  const thread = { ...createThread({}), title: "相談" };
  await mount([thread]);
  await say("1つ目");
  await say("2つ目");
  await act(async () => right.props!.onAddParticipant!({ provider: "codex", characterId: "tmpl-codex-normal" }));
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  const ids = current[0].participants!.map((slot) => `${thread.id}::${slot.id}`);
  expect(ids).toHaveLength(2);
  // 積んだ時にいなかった相手がいる。利用者が選ぶまで送らない。
  expect(vi.mocked(agentSend).mock.calls.filter((call) => call[1] === "2つ目")).toEqual([]);
  await act(async () => either("続ける", "classic.queueResume")!.click());
  expect(vi.mocked(agentSend).mock.calls.filter((call) => call[1] === "2つ目").map((call) => call[0])).toEqual(ids);
});

it("OpenCode のいない会話でも、AI を替えたら、順番待ちの指示は黙って替えた先へ流さない", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }] };
  await mount([thread]);
  await say("1つ目");
  await say("2つ目");
  await act(async () => right.props!.onChangeSlotProvider!("p1", "claude"));
  expect(vi.mocked(agentSend).mock.calls.filter((call) => call[1].includes("2つ目"))).toEqual([]);
  expect(either("続ける", "classic.queueResume")).toBeDefined();
  await act(async () => either("消す", "classic.queueClear")!.click());
  await say("新しい指示");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "claude" }));
  expect(vi.mocked(agentSend).mock.calls.some((call) => call[1].includes("2つ目"))).toBe(false);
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
  await act(async () => document.querySelector<HTMLButtonElement>("[data-thread-actions]")!.click());
  const pencil = [...document.querySelectorAll<HTMLButtonElement>("[data-thread-menu] button")].find((item) => item.querySelector(".lucide-pencil"))!;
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
  expect(vi.mocked(reportWorkDone).mock.calls).toEqual([[{
    target: { kind: "classic", id: thread.id },
    title: "作業が途中で止まりました：相談",
    body: expect.stringContaining(words),
    notify: true,
  }]]);
  expect(vi.mocked(reportWorkDone).mock.calls[0][0].body).not.toContain("\n");
});


it("前のチャットで Codex を選んだら、Claude の鍵に触らず表示名を渡す", async () => {
  const thread = { ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "codex" as const, characterId: "tmpl-codex-normal" }] };
  await mount([thread], { settings: { ...settings, authMode: "apikey", userDisplayName: "Aki" } });
  await say("調べてください");
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({
    provider: "codex", model: "", authMode: "subscription", systemPrompt: expect.stringContaining("Aki"),
  }));
  expect(getApiKeyState).not.toHaveBeenCalled();
  expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0]).not.toHaveProperty("apiKey");
});

// ----- OpenCode の「外へ送ってよいか」と、断った依頼の印 -----
const openCode = (more: Partial<Thread> = {}): Thread => ({
  ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "opencode", characterId: "tmpl-claude-normal" }], ...more,
});
const askToLeave = (sid: string, id = "send-outside-1") => act(async () => events.receive?.({
  kind: "permission_request", session_id: sid, request_id: id, tool_name: "OPENCODE_ONLINE", input: {} }));
const choose = (name: string) => act(async () => [...document.querySelectorAll("button")].find((item) => item.textContent === name)!.click());
const marks = () => current[0].messages.filter((message) => message.role === "user").map((message) => !!message.withheld);

it("OpenCode の「外へ送ってよいか」を断ったら、その場でその依頼に印を付け、次の起動の引き継ぎに入れない", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(thread.id);
  await choose("拒否");
  expect(agentPermissionResponse).toHaveBeenCalledWith(thread.id, "send-outside-1", "deny");
  expect(marks()).toEqual([true]);
  await act(async () => events.receive?.({ kind: "result", session_id: thread.id, subtype: "interrupted", cost_usd: null, usage: null }));
  expect(marks()).toEqual([true]);
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  await say("次の依頼は表を整える");
  expect(marks()).toEqual([true, false]);
  expect(sent().at(-1)).toContain("外へ送ってよいと答えていない依頼");
  expect(sent().at(-1)).not.toContain("春の見本");
  expect(sent().at(-1)).toMatch(/\n次の依頼は表を整える$/);
});

it("聞かれた時に印を付け、許したら外す。聞かれていないまま止まったときは、印を付けない", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("1つ目");
  await askToLeave(thread.id);
  // 答える前から印がある（答えないままアプリを終了しても、保存した会話に残る）。
  expect(marks()).toEqual([true]);
  await choose("今回だけ許可");
  await answer(thread.id);
  expect(marks()).toEqual([false]);
  // AI が自分で中断を返しただけでは、断ったとは数えない。
  await say("2つ目");
  await act(async () => events.receive?.({ kind: "result", session_id: thread.id, subtype: "interrupted", cost_usd: null, usage: null }));
  expect(marks()).toEqual([false, false]);
  // 聞かれていない間に止めても、断ったとは数えない。
  await say("3つ目");
  await act(async () => { await release.current!(thread.id).then((undo) => undo()); });
  expect(marks()).toEqual([false, false, false]);
});

it("「外へ送ってよいか」に答えないまま会話を止めたら、その依頼に印を付ける", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(thread.id);
  await act(async () => { await release.current!(thread.id).then((undo) => undo()); });
  expect(marks()).toEqual([true]);
});

it("答えないまま参加者の AI だけを替えたら元の依頼に印を付け、次の依頼には引き継がない", async () => {
  const thread = openCode({ splitMode: true, participants: [
    { id: "p1", provider: "opencode", characterId: "tmpl-claude-normal" }, { id: "p2", provider: "claude", characterId: "tmpl-claude-normal" }] });
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(`${thread.id}::p1`);
  await act(async () => right.props!.onChangeSlotProvider!("p1", "codex"));
  expect(agentStop).toHaveBeenCalledWith(`${thread.id}::p1`);
  expect(marks()).toEqual([true]);
  await answer(`${thread.id}::p2`);
  await say("次の依頼は表を整える");
  await act(async () => { await release.current!(thread.id).then((undo) => undo()); });
  expect(marks()).toEqual([true, false]);
});

it("会議の続きで断っても、前の利用者の発言には印を付けない", async () => {
  const thread = openCode({ splitMode: true, conferenceMode: true, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "opencode", characterId: "tmpl-claude-normal" }] });
  await mount([thread]);
  await say("どちらがよい？");
  await answer(`${thread.id}::p1`, "案Aを推します");
  await answer(`${thread.id}::p2`, "案Bを推します");
  // 2巡目は、前の発言から作った依頼。対応する利用者の発言は無い。
  await answer(`${thread.id}::p1`, "案Aのままです");
  expect(vi.mocked(agentSend).mock.calls.filter((call) => call[0] === `${thread.id}::p2`)).toHaveLength(2);
  await askToLeave(`${thread.id}::p2`, "send-outside-2");
  await choose("拒否");
  expect(marks()).toEqual([false]);
});

it("同じ依頼で二度聞かれたら、1つを許しても、もう1つを断れば印が残る", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(thread.id, "send-outside-1");
  await askToLeave(thread.id, "send-outside-2");
  await choose("今回だけ許可");
  expect(marks()).toEqual([true]);
  await choose("拒否");
  expect(marks()).toEqual([true]);
});

it("会議で順番を待っている間に外した人は起動せず、依頼を渡さない", async () => {
  const thread = openCode({ splitMode: true, conferenceMode: true, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "claude", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "opencode", characterId: "tmpl-claude-normal" }] });
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  // 1人目が話している間に、まだ話していない3人目を外す。
  await act(async () => right.props!.onRemoveParticipant!("p3"));
  await answer(`${thread.id}::p1`, "案Aを推します");
  await answer(`${thread.id}::p2`, "案Bを推します");
  await answer(`${thread.id}::p1`, "案Aのままです");
  const reached = (sid: string) => vi.mocked(agentSend).mock.calls.some((call) => call[0] === sid);
  expect(reached(`${thread.id}::p2`)).toBe(true);
  expect(reached(`${thread.id}::p3`)).toBe(false);
  expect(vi.mocked(agentStart).mock.calls.some((call) => JSON.stringify(call).includes(`${thread.id}::p3`))).toBe(false);
});

it("「外へ送ってよいか」に答える前に AI が終わったら、確認を片付けて接続を閉じ、依頼の印は残す", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(thread.id);
  await act(async () => events.receive?.({ kind: "error", session_id: thread.id, message: "opencode ACP error (-32603)" }));
  // 答える相手がいない確認を残さない。勝手に許したことにもしない。
  expect([...document.querySelectorAll("button")].some((item) => item.textContent === "今回だけ許可")).toBe(false);
  expect(agentPermissionResponse).not.toHaveBeenCalled();
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  expect(marks()).toEqual([true]);
  expect(current[0].messages.at(-1)).toMatchObject({ role: "assistant", failed: true });
  // 次の依頼は待たされずに送られ、送っていない依頼は引き継がない。
  await say("次の依頼は表を整える");
  expect(sent().at(-1)).toContain("外へ送ってよいと答えていない依頼");
  expect(sent().at(-1)).not.toContain("春の見本");
  expect(sent().at(-1)).toMatch(/\n次の依頼は表を整える$/);
});

it("許した答えが AI に届かなかったら印を外さず、待ったままの返事を終わらせて知らせる", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(thread.id);
  vi.mocked(agentPermissionResponse).mockRejectedValueOnce(new Error("gone"));
  await choose("今回だけ許可");
  expect(agentPermissionResponse).toHaveBeenCalledTimes(1);
  expect(marks()).toEqual([true]);
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatch(/^(?:[\s\S]*答えを AI に届けられませんでした[\s\S]*|classic\.answerLost)$/);
  expect([...document.querySelectorAll("button")].some((item) => item.textContent === "今回だけ許可")).toBe(false);
  await say("次の依頼は表を整える");
  expect(sent().at(-1)).not.toContain("春の見本");
  expect(sent().at(-1)).toMatch(/\n次の依頼は表を整える$/);
});

it("許した答えを届けている間に同じ確認をもう一度押しても、答えは1回しか送らない", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("1つ目");
  await askToLeave(thread.id);
  const delivery = later<void>();
  vi.mocked(agentPermissionResponse).mockReturnValueOnce(delivery.promise);
  await choose("今回だけ許可");
  // 届くまでは印を外さない。
  expect(marks()).toEqual([true]);
  await choose("今回だけ許可");
  expect(agentPermissionResponse).toHaveBeenCalledTimes(1);
  await act(async () => { delivery.resolve(); });
  expect(marks()).toEqual([false]);
});

it("会議で外した人の枠に別の人が入っても、順番を待っていた依頼はその人に渡さない", async () => {
  const thread = openCode({ splitMode: true, conferenceMode: true, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "opencode", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "codex", characterId: "tmpl-codex-normal" }] });
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  // 1人目が話している間に、まだ話していない2人目を外し、空いた枠に別の AI を足す。
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  await act(async () => right.props!.onAddParticipant!({ provider: "claude", characterId: "tmpl-claude-normal" }));
  expect(current[0].participants?.map((slot) => `${slot.id}:${slot.provider}`)).toEqual(["p1:codex", "p3:codex", "p2:claude"]);
  await answer(`${thread.id}::p1`, "案Aを推します");
  await answer(`${thread.id}::p3`, "案Bを推します");
  const reached = (sid: string) => vi.mocked(agentSend).mock.calls.some((call) => call[0] === sid);
  expect(reached(`${thread.id}::p3`)).toBe(true);
  expect(reached(`${thread.id}::p2`)).toBe(false);
  expect(vi.mocked(agentStart).mock.calls.some((call) => JSON.stringify(call).includes(`${thread.id}::p2`))).toBe(false);
});

it("サイドチャットの返事を書いている途中は「親に戻す」を受け付けず、前の返事を黙って添えない", async () => {
  const parent = { ...createThread({}), title: "本線" };
  const side: Thread = { ...createThread({}), title: "相談", kind: "side", parentId: parent.id, messages: [
    { id: "u1", role: "user", content: "案件名は？", createdAt: 1 },
    { id: "a1", role: "assistant", content: "社内限定の案件名は春の見本", createdAt: 2, provider: "claude" }] };
  await mount([side, parent]);
  const parentNow = () => current.find((item) => item.id === parent.id)!;
  await say("案件名を省いて見出しだけにして");
  await act(async () => events.receive?.({ kind: "assistant_text", session_id: side.id, text: "見出しは「確認結果」" }));
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatch(/返事を書いています|side\.stillReplying/);
  expect(parentNow().pendingSideConclusions).toBeUndefined();
  expect(current.find((item) => item.id === side.id)!.archived).toBeFalsy();
  // 書き終わってからなら、画面に見えている最後の返事が添えられる。
  await act(async () => events.receive?.({ kind: "result", session_id: side.id, subtype: "success", cost_usd: null, usage: null }));
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(parentNow().pendingSideConclusions).toEqual(["見出しは「確認結果」"]);
});

it("答えを届けている間に AI を止めたら、あとから届いた完了で印を外さない", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(thread.id);
  const delivery = later<void>();
  vi.mocked(agentPermissionResponse).mockReturnValueOnce(delivery.promise);
  await choose("今回だけ許可");
  await act(async () => { await release.current!(thread.id).then((undo) => undo()); });
  await act(async () => { delivery.resolve(); });
  expect(marks()).toEqual([true]);
});

// ----- OpenCode に渡した依頼を、ほかの AI へ黙って渡さない -----
/** いちばん新しい起動と送信で AI に渡した文（引き継ぎは、AI によって起動の指示か最初の発言に入る）。 */
const handed = () => `${JSON.stringify(vi.mocked(agentStart).mock.calls.at(-1))}\n${sent().at(-1)}`;
const reached = (sid: string) => vi.mocked(agentSend).mock.calls.filter((call) => call[0] === sid).map((call) => call[1]);
const three = (second: Provider, more: Partial<Thread> = {}) => openCode({ splitMode: true, conferenceMode: true, participants: [
  { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: second, characterId: "tmpl-claude-normal" },
  { id: "p3", provider: "codex", characterId: "tmpl-codex-normal" }], ...more });

it("OpenCode の会話の AI を替えても、OpenCode に渡した依頼とその返事は、許したあとも、替えた先の AI に引き継がない", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(thread.id);
  await choose("今回だけ許可");
  await answer(thread.id, "春の見本は案Bです");
  expect(marks()).toEqual([false]);
  expect(current[0].messages[0].openCode).toBe(true);
  await act(async () => right.props!.onChangeSlotProvider!("p1", "codex"));
  await say("表を整えて");
  expect(handed()).not.toContain("春の見本");
  expect(handed()).toContain("OpenCode に渡した依頼のため、ほかの AI には引き継いでいません");
  expect(sent().at(-1)).toMatch(/表を整えて$/);
  // 替えた先の AI への依頼には、OpenCode の印を付けない。
  expect(current[0].messages.filter((message) => message.role === "user").map((message) => !!message.openCode)).toEqual([true, false]);
});

it("OpenCode に渡した印は保存した会話に残り、開き直したあとに AI を替えても引き継がない", async () => {
  // 返事も「断った印」も無いまま保存された会話（聞かれる前にアプリが終わった）を、別の AI で開く。
  const thread: Thread = { ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }],
    messages: [{ id: "u1", role: "user", content: "社内限定の案件名は春の見本", createdAt: 1, openCode: true }] };
  await mount([thread]);
  await say("表を整えて");
  expect(handed()).not.toContain("春の見本");
  expect(handed()).toContain("OpenCode に渡した依頼のため、ほかの AI には引き継いでいません");
});

it("OpenCode の会話の AI を替えたら、順番待ちの依頼は流さず、続けるか消すかを選べる", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("1つ目");
  await say("社内限定の案件名は春の見本");
  await act(async () => right.props!.onChangeSlotProvider!("p1", "codex"));
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  expect(sent().some((text) => text.includes("春の見本"))).toBe(false);
  expect(either("続ける", "classic.queueResume")).toBeDefined();
  await act(async () => either("消す", "classic.queueClear")!.click());
  expect(sent().some((text) => text.includes("春の見本"))).toBe(false);
});

it("OpenCode に渡す前の依頼は、AI を替えたら送らずに止めて知らせる", async () => {
  const thread = openCode({ workspace: "D:/work" });
  await mount([thread]);
  const point = later<null>();
  vi.mocked(checkpointCreate).mockImplementationOnce(() => point.promise);
  await say("社内限定の案件名は春の見本");
  await act(async () => right.props!.onChangeSlotProvider!("p1", "codex"));
  await act(async () => point.resolve(null));
  expect(agentSend).not.toHaveBeenCalled();
  expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatch(/相談|classic\.notSent/);
  // 依頼は会話に残る。
  expect(contents()).toEqual(["社内限定の案件名は春の見本"]);
});

it("会議で順番を待っている席の AI を替えたら、進行中の依頼はその席に渡さず、残った人で続ける", async () => {
  const thread = three("opencode");
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  // 1人目が話している間に、まだ話していない2人目の AI だけを替える。
  await act(async () => right.props!.onChangeSlotProvider!("p2", "claude"));
  await answer(`${thread.id}::p1`, "案Aを推します");
  await answer(`${thread.id}::p3`, "案Bを推します");
  expect(reached(`${thread.id}::p2`)).toEqual([]);
  expect(vi.mocked(agentStart).mock.calls.some((call) => JSON.stringify(call).includes(`${thread.id}::p2`))).toBe(false);
  // 依頼を送った時から同じ席にいる2人で、次の巡へ進む。
  expect(reached(`${thread.id}::p3`)).toHaveLength(1);
  expect(reached(`${thread.id}::p1`)).toHaveLength(2);
  expect(reached(`${thread.id}::p1`)[1]).toContain("案Bを推します");
});

it("会議で外した人の枠に審判を足しても、進行中の依頼の発言は審判に渡さない", async () => {
  const thread = three("opencode");
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  await act(async () => right.props!.onAddParticipant!({ provider: "claude", characterId: "tmpl-claude-normal", role: "moderator" }));
  expect(current[0].participants?.map((slot) => `${slot.id}:${slot.provider}:${slot.role ?? ""}`)).toEqual(["p1:codex:", "p3:codex:", "p2:claude:moderator"]);
  await answer(`${thread.id}::p1`, "候補は春の見本");
  await answer(`${thread.id}::p3`, "別案もあります");
  expect(reached(`${thread.id}::p2`)).toEqual([]);
  expect(vi.mocked(agentStart).mock.calls.some((call) => JSON.stringify(call).includes(`${thread.id}::p2`))).toBe(false);
  // 次に利用者が送る依頼からは、審判も加わる。
  await answer(`${thread.id}::p1`, "[合意] 春の見本で進めます");
  await answer(`${thread.id}::p3`, "[合意] 春の見本で進めます");
  await say("次の依頼");
  await answer(`${thread.id}::p1`, "[合意] 案Aです");
  await answer(`${thread.id}::p3`, "[合意] 案Aです");
  expect(reached(`${thread.id}::p2`)).toHaveLength(1);
});

it("会議で失敗に終わった人の案内は、次の人や審判に発言として渡さず、総括にも次の巡にも進めない", async () => {
  const thread = three("opencode");
  thread.participants!.push({ id: "p4", provider: "claude", characterId: "tmpl-claude-normal", role: "moderator" });
  await mount([thread]);
  await say("どちらがよい？");
  await answer(`${thread.id}::p1`, "案Aを推します");
  await askToLeave(`${thread.id}::p2`);
  await act(async () => events.receive?.({ kind: "error", session_id: `${thread.id}::p2`, message: "opencode ACP error (-32603)" }));
  // 失敗は会話に残る。3人目には、失敗の案内ではなく1人目の発言を渡す。
  expect(current[0].messages.some((message) => message.failed && message.participantSlotId === "p2")).toBe(true);
  expect(reached(`${thread.id}::p3`)).toHaveLength(1);
  expect(reached(`${thread.id}::p3`)[0]).toContain("案Aを推します");
  expect(reached(`${thread.id}::p3`)[0]).not.toContain("ACP error");
  await answer(`${thread.id}::p3`, "案Bを推します");
  expect(reached(`${thread.id}::p4`)).toEqual([]);
  expect(reached(`${thread.id}::p1`)).toHaveLength(1);
});

it("会議・並列で OpenCode への答えが届かなかったら、送り直すとほかの AI にも届くことを知らせる", async () => {
  const thread = openCode({ splitMode: true, participants: [
    { id: "p1", provider: "opencode", characterId: "tmpl-claude-normal" }, { id: "p2", provider: "claude", characterId: "tmpl-claude-normal" }] });
  await mount([thread]);
  await say("社内限定の案件名は春の見本");
  await askToLeave(`${thread.id}::p1`);
  vi.mocked(agentPermissionResponse).mockRejectedValueOnce(new Error("gone"));
  await choose("今回だけ許可");
  expect(marks()).toEqual([true]);
  expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatch(/^(?:[\s\S]*ほかの AI にも同じ依頼が届きます[\s\S]*|classic\.answerLostShared)$/);
});

it("サイドチャットの返事が失敗で終わっていたら、「親に戻す」で失敗の案内も前の返事も本線に添えない", async () => {
  const parent = { ...createThread({}), title: "本線" };
  const side: Thread = { ...createThread({}), title: "相談", kind: "side", parentId: parent.id, messages: [
    { id: "u1", role: "user", content: "案件名は？", createdAt: 1 },
    { id: "a1", role: "assistant", content: "社内限定の案件名は春の見本", createdAt: 2, provider: "claude" }] };
  await mount([side, parent]);
  const parentNow = () => current.find((item) => item.id === parent.id)!;
  await say("案件名を省いて見出しだけにして");
  await act(async () => events.receive?.({ kind: "error", session_id: side.id, message: "opencode ACP error (-32603)" }));
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatch(/失敗で終わっています|side\.failedReply/);
  expect(parentNow().pendingSideConclusions).toBeUndefined();
  expect(current.find((item) => item.id === side.id)!.archived).toBeFalsy();
  // 頼み直して返事をもらえば、その返事を添えて戻せる。
  await say("もう一度お願い");
  await answer(side.id, "見出しは「確認結果」");
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(parentNow().pendingSideConclusions).toEqual(["見出しは「確認結果」"]);
});

it("OpenCode の会話の AI を替えたら、「親に戻す」で控えていた結論は外して知らせ、替えた先の AI への依頼に添えない", async () => {
  const thread = openCode({ pendingSideConclusions: ["社内限定の案件名は春の見本"] });
  await mount([thread]);
  await act(async () => right.props!.onChangeSlotProvider!("p1", "codex"));
  expect(current[0].pendingSideConclusions).toBeUndefined();
  expect(vi.mocked(showToast).mock.calls.at(-1)?.[0]).toMatch(/サイドチャットの結論|side\.conclusionDropped/);
  await say("表を整えて");
  expect(handed()).not.toContain("春の見本");
  // OpenCode のいない会話では、今までどおり次の送信に添える。
  vi.clearAllMocks();
  const plainBase: Thread = { ...createThread({}), title: "別の相談" };
  const plain: Thread = withPendingConclusion(plainBase, "見出しは「確認結果」", lineupOf(plainBase));
  await act(async () => root.render(<Host key="plain" initial={[plain]} />));
  await say("続けて");
  expect(sent().at(-1)).toContain("見出しは「確認結果」");
});

// ----- 第14回監査の直し：担当が変わった依頼を黙って渡さない・終わりまで書けていない返事を発言や結論に使わない -----
const custom = (provider: Provider) => saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "自作", provider }]);
const lastToast = () => String(vi.mocked(showToast).mock.calls.at(-1)?.[0]);

it("キャラクターの設定で AI を替えたら、前の AI の接続を使い回さず、いまの AI で起動し直して送る", async () => {
  custom("opencode");
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "custom-a" };
  await mount([thread]);
  await say("最初の見本");
  await answer(thread.id);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "opencode" }));
  expect(current[0].messages[0].openCode).toBe(true);
  // 設定の画面で、同じキャラクターの AI を Codex に替える（会話の番号も、動いている接続もそのまま）。
  custom("codex");
  await say("春の見本の原価は700円");
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex" }));
  expect(sent()).toHaveLength(2);
  // 画面に出る担当と、実際の送り先がそろう。OpenCode に渡した依頼とその返事は、Codex への引き継ぎに入れない。
  expect(current[0].messages.at(-1)).toMatchObject({ role: "user", content: "春の見本の原価は700円" });
  expect(current[0].messages.at(-1)!.openCode).toBeUndefined();
  expect(handed()).not.toContain("最初の見本");
  await answer(thread.id, "承知しました");
  expect(current[0].messages.at(-1)).toMatchObject({ provider: "codex", content: "承知しました" });
});

it("キャラクターの設定で OpenCode から別の AI に替えたら、順番待ちの依頼は流さず、続けるか消すかを選べる", async () => {
  custom("opencode");
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "custom-a" };
  await mount([thread]);
  await say("1つ目");
  await say("社内限定の案件名は春の見本");
  custom("codex");
  await answer(thread.id);
  expect(sent().some((text) => text.includes("春の見本"))).toBe(false);
  expect(either("続ける", "classic.queueResume")).toBeDefined();
  // 続けると選んだら、いまの AI に送る。
  await act(async () => either("続ける", "classic.queueResume")!.click());
  expect(sent().at(-1)).toContain("春の見本");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex" }));
});

it("OpenCode の会話で「親に戻す」で控えた結論は、キャラクターの設定で AI を替えたら、替えた先への依頼に添えずに知らせる", async () => {
  custom("opencode");
  const parent: Thread = { ...createThread({}), title: "本線", characterId: "custom-a" };
  const side: Thread = { ...createThread({}), title: "相談", characterId: "custom-a", kind: "side", parentId: parent.id, messages: [
    { id: "u1", role: "user", content: "案件名は？", createdAt: 1, openCode: true },
    { id: "a1", role: "assistant", content: "社内限定の案件名は春の見本", createdAt: 2, provider: "opencode", participantCharacterId: "custom-a" }] };
  await mount([side, parent]);
  const parentNow = () => current.find((item) => item.id === parent.id)!;
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(parentNow()).toMatchObject({ pendingSideConclusions: ["社内限定の案件名は春の見本"], pendingSideFor: "single:opencode:#0@custom-a" });
  // 顔ぶれが同じなら、控えた結論は次の送信に添える（下で AI を替える前の確認）。
  expect(conclusionsStale(parentNow(), lineupOf(parentNow()))).toBeNull();
  custom("codex");
  await say("表を整えて");
  expect(lastToast()).toMatch(/サイドチャットの結論|side\.conclusionDropped/);
  expect(parentNow().pendingSideConclusions).toBeUndefined();
  expect(parentNow().pendingSideFor).toBeUndefined();
  expect(sent().at(-1)).toContain("表を整えて");
  expect(handed()).not.toContain("春の見本");
});

it("送信の準備中に参加者の AI を替えたら、OpenCode のいない会話でも、その依頼は送らずに知らせる", async () => {
  const thread: Thread = { ...createThread({ workspace: "D:/work" }), title: "相談", splitMode: true, conferenceMode: true, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "goose", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "claude", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  const point = later<null>();
  vi.mocked(checkpointCreate).mockImplementationOnce(() => point.promise);
  await say("春の見本を比べて");
  await act(async () => right.props!.onChangeSlotProvider!("p2", "gemini"));
  await act(async () => point.resolve(null));
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  expect(lastToast()).toMatch(/この会話の AI の設定が変わったため|classic\.notSentChanged/);
  expect(contents()).toEqual(["春の見本を比べて"]);
  // もう一度送れば、いまの顔ぶれに届く。
  await say("春の見本を比べて");
  expect(reached(`${thread.id}::p1`)).toHaveLength(1);
});

it("送信の準備中に参加者を外して審判を足しても、その依頼の発言は審判に渡さない", async () => {
  const thread = three("opencode", { workspace: "D:/work" });
  await mount([thread]);
  const point = later<null>();
  vi.mocked(checkpointCreate).mockImplementationOnce(() => point.promise);
  await say("社内限定の案件名は春の見本");
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  await act(async () => right.props!.onAddParticipant!({ provider: "claude", characterId: "tmpl-claude-normal", role: "moderator" }));
  await act(async () => point.resolve(null));
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  expect(lastToast()).toMatch(/この会話の AI の設定が変わったため|classic\.notSentChanged/);
});

it.each([["error_limit", "結論はまだ検証中"], ["interrupted", ""]])(
  "会議で終わりまで書けなかった返事（%s）は発言に数えず、「議論を続ける」でも渡さない", async (subtype, partial) => {
    const thread = three("opencode");
    thread.participants!.push({ id: "p4", provider: "claude", characterId: "tmpl-claude-normal", role: "moderator" });
    await mount([thread]);
    await say("案を比較して");
    await answer(`${thread.id}::p1`, "案Aを推します");
    await act(async () => {
      if (partial) events.receive?.({ kind: "assistant_text", session_id: `${thread.id}::p2`, text: partial });
      events.receive?.({ kind: "result", session_id: `${thread.id}::p2`, subtype, cost_usd: null, usage: null });
    });
    const second = current[0].messages.find((message) => message.participantSlotId === "p2")!;
    expect(second.partial).toBe(true);
    // 3人目には1人目の発言を渡す。3人目が終わっても、欠けた発言のまま総括にも次の巡にも進めない。
    expect(reached(`${thread.id}::p3`)[0]).toContain("案Aを推します");
    await answer(`${thread.id}::p3`, "案Bを推します");
    expect(reached(`${thread.id}::p4`)).toEqual([]);
    expect(reached(`${thread.id}::p1`)).toHaveLength(1);
    // 「議論を続ける」は、有効な発言だけを渡す。発言の無い人は、ほかの人の発言を読んで加わる。
    await act(async () => either("議論を続ける", "chat.continueConference")!.click());
    expect(reached(`${thread.id}::p1`)).toHaveLength(2);
    expect(reached(`${thread.id}::p1`)[1]).toContain("案Bを推します");
    if (partial) expect(reached(`${thread.id}::p1`)[1]).not.toContain(partial);
    expect(reached(`${thread.id}::p1`)[1]).not.toContain(second.content || "（発言なし）");
    await answer(`${thread.id}::p1`, "案Aを直します");
    expect(reached(`${thread.id}::p2`).at(-1)).toContain("案Aを直します");
    expect(reached(`${thread.id}::p2`).at(-1)).toContain("案Bを推します");
  });

it("会議で失敗に終わった人がいても「議論を続ける」を押せ、失敗の案内は発言として渡さない", async () => {
  const thread = three("opencode");
  await mount([thread]);
  await say("どちらがよい？");
  await answer(`${thread.id}::p1`, "案Aを推します");
  await act(async () => events.receive?.({ kind: "error", session_id: `${thread.id}::p2`, message: "opencode ACP error (-32603)" }));
  await answer(`${thread.id}::p3`, "案Bを推します");
  await act(async () => either("議論を続ける", "chat.continueConference")!.click());
  expect(reached(`${thread.id}::p1`)[1]).toContain("案Bを推します");
  expect(reached(`${thread.id}::p1`)[1]).not.toContain("ACP error");
});

const pair = (): Thread => ({ ...createThread({}), title: "相談", splitMode: true, conferenceMode: true, conferenceMaxRounds: 1, participants: [
  { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "goose", characterId: "tmpl-claude-normal" }] });

it("会議で有効な発言が1人ぶんしか無いときは、「議論を続ける」を出さない。2人ぶんそろえば出す", async () => {
  const thread = pair();
  await mount([thread]);
  await say("どちらがよい？");
  await answer(`${thread.id}::p1`, "案Aを推します");
  await act(async () => events.receive?.({ kind: "error", session_id: `${thread.id}::p2`, message: "goose error" }));
  expect(either("議論を続ける", "chat.continueConference")).toBeUndefined();
  await say("もう一度、どちらがよい？");
  await answer(`${thread.id}::p1`, "案Aを推します");
  await answer(`${thread.id}::p2`, "案Bを推します");
  expect(either("議論を続ける", "chat.continueConference")).toBeDefined();
});

it("会議で誰かが [合意] と言ったら、「議論を続ける」を出さない", async () => {
  const thread = pair();
  await mount([thread]);
  await say("どちらがよい？");
  await answer(`${thread.id}::p1`, "案Aを推します");
  await answer(`${thread.id}::p2`, "[合意] 案Aでよいです");
  expect(either("議論を続ける", "chat.continueConference")).toBeUndefined();
});

it("会議に参加者を足して「議論を続ける」を押すと、いちばん新しい依頼の発言だけを渡し、足した人もそれを読んで加わる", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", splitMode: true, conferenceMode: true, conferenceMaxRounds: 1, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "goose", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "claude", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  for (const round of ["A", "B"]) {
    await say(`案${round}を比べて`);
    for (const slot of ["p1", "p2", "p3"]) await answer(`${thread.id}::${slot}`, `${round}の${slot}の意見`);
  }
  await act(async () => right.props!.onAddParticipant!({ provider: "gemini", characterId: "tmpl-claude-normal" }));
  const added = current[0].participants!.at(-1)!.id;
  await act(async () => either("議論を続ける", "chat.continueConference")!.click());
  expect(reached(`${thread.id}::p1`).at(-1)).toContain("Bのp2の意見");
  expect(reached(`${thread.id}::p1`).at(-1)).not.toContain("Aのp2の意見");
  for (const slot of ["p1", "p2", "p3"]) await answer(`${thread.id}::${slot}`, `${slot}の見直し`);
  expect(reached(`${thread.id}::${added}`)).toHaveLength(1);
  expect(reached(`${thread.id}::${added}`)[0]).toContain("p1の見直し");
});

it("サイドチャットで止めた途中の返事や、お知らせだけの行は、「親に戻す」で結論にしない", async () => {
  const parent = { ...createThread({}), title: "本線" };
  const side: Thread = { ...createThread({}), title: "相談", kind: "side", parentId: parent.id };
  await mount([side, parent]);
  const parentNow = () => current.find((item) => item.id === parent.id)!;
  const sideNow = () => current.find((item) => item.id === side.id)!;
  await say("見出しを確認して");
  await act(async () => events.receive?.({ kind: "assistant_text", session_id: side.id, text: "仮案は対象外、これから確認します" }));
  await press({ key: "Escape" });
  expect(sideNow().messages.at(-1)).toMatchObject({ content: "仮案は対象外、これから確認します", partial: true });
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(lastToast()).toMatch(/途中で終わっています|side\.partialReply/);
  expect(parentNow().pendingSideConclusions).toBeUndefined();
  // お知らせだけが残った依頼にも、結論は無い。
  await say("もう一度確認して");
  await act(async () => events.receive?.({ kind: "notice", session_id: side.id, code: "PI_QUESTION" }));
  await press({ key: "Escape" });
  expect(sideNow().messages.at(-1)).toMatchObject({ notice: true });
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(lastToast()).toMatch(/まだありません|side\.noConclusion/);
  expect(parentNow().pendingSideConclusions).toBeUndefined();
  expect(sideNow().archived).toBeFalsy();
});

it("依頼を受け取る参加者が1人と審判だけのときは、答えが届かなくても「ほかの AI にも届く」と言わない", async () => {
  const thread = openCode({ splitMode: true, conferenceMode: true, participants: [
    { id: "p1", provider: "opencode", characterId: "tmpl-claude-normal" },
    { id: "p2", provider: "claude", characterId: "tmpl-claude-normal", role: "moderator" }] });
  await mount([thread]);
  await say("春の見本を表にして");
  await askToLeave(`${thread.id}::p1`);
  vi.mocked(agentPermissionResponse).mockRejectedValueOnce(new Error("gone"));
  await choose("今回だけ許可");
  expect(lastToast()).toMatch(/この依頼は送っていません。もう一度送ってください。$|classic\.answerLost$/);
  expect(lastToast()).not.toMatch(/ほかの AI にも|answerLostShared/);
});

// ----- 第15回監査の直し：送らなかった依頼・宛先を確かめられない結論・枠を引き継いだ別の担当へ、黙って渡さない -----
const prompts = () => vi.mocked(agentStart).mock.calls.map((call) => String(call[0].systemPrompt));

it("顔ぶれが変わって送らなかった依頼は、添えた結論ごと、次の依頼の引き継ぎに入れない。渡せた依頼は印を外す", async () => {
  const thread: Thread = withPendingConclusion({ ...createThread({ workspace: "D:/work" }), title: "相談",
    participants: [{ id: "p1", provider: "goose", characterId: "tmpl-claude-normal" }] }, "発売日は4月12日", "p1:goose:#0@tmpl-claude-normal");
  await mount([thread]);
  const point = later<null>();
  vi.mocked(checkpointCreate).mockImplementationOnce(() => point.promise);
  await say("春の見本の原価は700円");
  expect(current[0].messages[0].content).toContain("発売日は4月12日");
  await act(async () => right.props!.onChangeSlotProvider!("p1", "gemini"));
  await act(async () => point.resolve(null));
  expect(lastToast()).toMatch(/この会話の AI の設定が変わったため|classic\.notSentChanged/);
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  expect(current[0].messages.at(-1)).toMatchObject({ role: "user", unsent: true });
  // 別件を送っただけで、送らなかった本文と結論が、替えた先の AI に渡らない
  await say("今日の日付だけ答えて");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "gemini" }));
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(handed()).toContain("今日の日付だけ答えて");
  expect(handed()).not.toContain("700円");
  expect(handed()).not.toContain("4月12日");
  expect(handed()).toContain("AI に渡していない依頼のため、引き継いでいません");
  expect(current[0].messages.at(-1)).toMatchObject({ role: "user", content: "今日の日付だけ答えて" });
  expect(current[0].messages.at(-1)!.unsent).toBeUndefined();
  // 保存して開き直しても、印は依頼に残る
  expect((JSON.parse(JSON.stringify(current[0])) as Thread).messages.find((m) => m.content.includes("700円"))!.unsent).toBe(true);
});

it("利用者が送る前に止めた依頼と、起動できなかった依頼も、次の依頼の引き継ぎに入れない", async () => {
  const thread: Thread = { ...createThread({ workspace: "D:/work" }), title: "相談", participants: [{ id: "p1", provider: "goose", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  const point = later<null>();
  vi.mocked(checkpointCreate).mockImplementationOnce(() => point.promise);
  await say("春の見本の原価は700円");
  await press({ key: "Escape" });
  await act(async () => point.resolve(null));
  expect(agentSend).not.toHaveBeenCalled();
  expect(current[0].messages[0]).toMatchObject({ role: "user", unsent: true });
  vi.mocked(agentStart).mockRejectedValueOnce(new Error("goose is not installed"));
  await say("発売日は4月12日");
  expect(agentSend).not.toHaveBeenCalled();
  expect(current[0].messages.filter((m) => m.role === "user").map((m) => m.unsent)).toEqual([true, true]);
  await say("今日の日付だけ答えて");
  expect(sent()).toHaveLength(1);
  expect(handed()).toContain("今日の日付だけ答えて");
  expect(handed()).not.toContain("700円");
  expect(handed()).not.toContain("4月12日");
});

it("古い接続の停止を待つ間に、キャラクターの設定で担当の AI がもう一度替わったら、押した時と別の AI は起動せず、依頼も渡さない", async () => {
  custom("goose");
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "custom-a" };
  await mount([thread]);
  await say("見本1");
  await answer(thread.id);
  custom("claude");
  const stopped = later<void>();
  vi.mocked(agentStop).mockImplementationOnce(() => stopped.promise);
  await say("春の見本の原価は700円");
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  // Goose の停止が終わる前に、同じキャラクターを OpenCode に替える
  custom("opencode");
  await act(async () => stopped.resolve());
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).not.toContain("700円");
  expect(lastToast()).toMatch(/この会話の AI の設定が変わったため|classic\.notSentChanged/);
  expect(current[0].messages.at(-1)).toMatchObject({ role: "user", content: "春の見本の原価は700円", unsent: true });
  expect(current[0].messages.some((m) => m.role === "assistant" && m.provider === "opencode")).toBe(false);
  // 会話は止まったままにならない。もう一度送れば、いまの AI に届く。送らなかった依頼は引き継がない
  await say("今日の日付だけ答えて");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "opencode" }));
  expect(sent().at(-1)).toContain("今日の日付だけ答えて");
  expect(handed()).not.toContain("700円");
});

it("前の版で控えた結論（宛先の控えが無い）は、次の送信に添えずに知らせる", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "gemini", characterId: "tmpl-claude-normal" }],
    pendingSideConclusions: ["春の見本の原価は700円"] };
  await mount([thread]);
  await say("今日の日付だけ答えて");
  expect(vi.mocked(showToast).mock.calls.map((call) => String(call[0])).some((text) => /前の版で控えた|side\.conclusionUnknown/.test(text))).toBe(true);
  expect(sent()).toEqual(["今日の日付だけ答えて"]);
  expect(handed()).not.toContain("700円");
  expect(current[0].pendingSideConclusions).toBeUndefined();
});

it("宛先を控えたあとで、前の版（0.10.0）が結論を足していたら、宛先を確かめられないので、どの結論も次の送信に添えずに知らせる", async () => {
  // 0.10.1 が、Gemini 1人あてに結論を控えた。そのあと 0.10.0 に戻して、別の顔ぶれの時に「親に戻す」で結論を足した（0.10.0 は宛先の控えを知らないので、そのまま残る）
  const base: Thread = { ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "gemini", characterId: "tmpl-claude-normal" }] };
  const marked = withPendingConclusion(base, "見出しは「確認結果」", lineupOf(base));
  const thread: Thread = { ...marked, pendingSideConclusions: [...marked.pendingSideConclusions!, "未発表の見本の原価は700円"] };
  expect(thread.pendingSideFor).toBe(lineupOf(base));
  await mount([thread]);
  await say("今日の日付だけ答えて");
  expect(vi.mocked(showToast).mock.calls.map((call) => String(call[0])).some((text) => /前の版で控えた|side\.conclusionUnknown/.test(text))).toBe(true);
  expect(sent()).toEqual(["今日の日付だけ答えて"]);
  expect(handed()).not.toContain("700円");
  expect(handed()).not.toContain("確認結果");
  expect(current[0]).toMatchObject({ pendingSideConclusions: undefined, pendingSideFor: undefined, pendingSideMark: undefined });
});

it("外した枠に同じ種類の AI の別の人を足したら、前に控えた結論は添えない。外しただけなら添える", async () => {
  const make = (): Thread => withPendingConclusion({ ...createThread({ splitMode: true }), title: "相談", participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "goose", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "claude", characterId: "tmpl-claude-normal" }] },
    "未発表の見本は4月12日", "p1:codex:#0@tmpl-codex-normal|p2:goose:#0@tmpl-claude-normal|p3:claude:#0@tmpl-claude-normal");
  const thread = make();
  await mount([thread]);
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  await act(async () => right.props!.onAddParticipant!({ provider: "goose", characterId: "tmpl-claude-normal" }));
  expect(current[0].participants!.map((slot) => slot.id)).toEqual(["p1", "p3", "p2"]);
  expect(current[0].seats).toEqual({ p2: 1 });
  await say("報告の形式を整えて");
  expect(vi.mocked(showToast).mock.calls.map((call) => String(call[0])).some((text) => /サイドチャットの結論|side\.conclusionDropped/.test(text))).toBe(true);
  expect(sent().every((text) => !text.includes("4月12日"))).toBe(true);
  expect(reached(`${thread.id}::p2`)).toHaveLength(1);
  expect(reached(`${thread.id}::p2`)[0]).toContain("報告の形式を整えて");
  // 外しただけなら、残った人への依頼に添える
  vi.clearAllMocks();
  const kept = make();
  await act(async () => root.render(<Host key="kept" initial={[kept]} />));
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  await say("報告の形式を整えて");
  expect(reached(`${kept.id}::p1`)[0]).toContain("未発表の見本は4月12日");
  expect(reached(`${kept.id}::p2`)).toEqual([]);
});

it("審判のお知らせと起動の失敗には、審判の役を付けて残す（依頼を審判に渡した印に数えない）", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", splitMode: true, conferenceMode: true, conferenceMaxRounds: 1, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "claude", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "opencode", characterId: "tmpl-claude-normal", role: "moderator" }] };
  await mount([thread]);
  await say("春の見本の評価軸を並べて");
  await answer(`${thread.id}::p1`, "費用");
  await answer(`${thread.id}::p2`, "納期");
  expect(reached(`${thread.id}::p3`)).toHaveLength(1);
  await act(async () => events.receive?.({ kind: "notice", session_id: `${thread.id}::p3`, code: "PI_QUESTION" }));
  expect(current[0].messages.at(-1)).toMatchObject({ notice: true, provider: "opencode", participantRole: "moderator" });
  // 別の会話からの参照に、元の依頼が出る
  expect(buildPeekOtherPanesContext("other", ["other", thread.id], current)).toContain("春の見本の評価軸を並べて");
  // 審判を起動できなかったとき
  vi.clearAllMocks();
  const failing: Thread = { ...thread, id: `${thread.id}b`, messages: [] };
  await act(async () => root.render(<Host key="failing" initial={[failing]} />));
  await say("春の見本の評価軸を並べて");
  await answer(`${failing.id}::p1`, "費用");
  vi.mocked(agentStart).mockRejectedValueOnce(new Error("opencode is not installed"));
  await answer(`${failing.id}::p2`, "納期");
  // この版が保存した行には、書いた席のキャラクターの控えが付く（控えの無い行は、前の版の返事として引き継がない）
  expect(current[0].messages.at(-1)).toMatchObject({ failed: true, provider: "opencode", participantRole: "moderator", participantCharacterId: expect.any(String) });
  expect(buildPeekOtherPanesContext("other", ["other", failing.id], current)).toContain("春の見本の評価軸を並べて");
});

it("「議論を続ける」で、外した人の発言を、同じ枠に入った別の人の発言として渡さない", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", splitMode: true, conferenceMode: true, conferenceMaxRounds: 1, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "goose", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "claude", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("案を比較して");
  await answer(`${thread.id}::p1`, "費用を優先");
  await answer(`${thread.id}::p2`, "案Bを支持");
  await answer(`${thread.id}::p3`, "納期を確認");
  expect(current[0].messages.find((m) => m.content === "案Bを支持")).toMatchObject({ participantSlotId: "p2", participantCharacterId: "tmpl-claude-normal" });
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  await act(async () => right.props!.onAddParticipant!({ provider: "gemini", characterId: "tmpl-claude-normal" }));
  expect(current[0].participants!.map((slot) => `${slot.id}:${slot.provider}`)).toEqual(["p1:codex", "p3:claude", "p2:gemini"]);
  await act(async () => either("議論を続ける", "chat.continueConference")!.click());
  expect(reached(`${thread.id}::p1`).at(-1)).toContain("納期を確認");
  expect(reached(`${thread.id}::p1`).at(-1)).not.toContain("案Bを支持");
  await answer(`${thread.id}::p1`, "費用を見直す");
  await answer(`${thread.id}::p3`, "納期を見直す");
  // 新しく入った人は、発言が無いまま、ほかの人の発言を読んで加わる
  expect(reached(`${thread.id}::p2`).at(-1)).toContain("費用を見直す");
  expect(reached(`${thread.id}::p2`).at(-1)).not.toContain("案Bを支持");
});

it("会議で本文の無い完了は発言に数えず、総括にも次の巡にも進めない", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", splitMode: true, conferenceMode: true, conferenceMaxRounds: 1, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "goose", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "claude", characterId: "tmpl-claude-normal", role: "moderator" }] };
  await mount([thread]);
  await say("案を比較して");
  await answer(`${thread.id}::p1`, "案A");
  await act(async () => events.receive?.({ kind: "result", session_id: `${thread.id}::p2`, subtype: "success", cost_usd: null, usage: null }));
  expect(reached(`${thread.id}::p3`)).toEqual([]);
  expect(current[0].messages.at(-1)).toMatchObject({ participantSlotId: "p2", partial: true });
  expect(either("議論を続ける", "chat.continueConference")).toBeUndefined();
});

it("自作のキャラクターへの個別の指示と同じ行を含む返事は、印を付けて残し、替えた先の AI にも、会議のほかの人にも渡さない", async () => {
  const line = "未発表の顧客名は北風商事です";
  const own = (systemPrompt: string) => saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "調査役", provider: "goose", systemPrompt }]);
  own(`あなたは調査役です\n${line}`);
  const thread: Thread = { ...createThread({}), title: "相談", participants: [{ id: "p1", provider: "goose", characterId: "custom-a" }] };
  await mount([thread]);
  await say("引継ぎ資料の見本を書いて");
  await answer(thread.id, `引継ぎ資料の見本\n- ${line}`);
  expect(current[0].messages.at(-1)).toMatchObject({ role: "assistant", privateQuote: true, participantCharacterId: "custom-a" });
  // 指示を書き換えたあとで AI を替えても、保存した印で分かる
  own("あなたは調査役です");
  await act(async () => right.props!.onChangeSlotProvider!("p1", "gemini"));
  await say("見出しだけ書いて");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "gemini" }));
  expect(handed()).toContain("引継ぎ資料の見本を書いて");
  expect(handed()).not.toContain("北風商事");
  expect(handed()).toContain("担当への個別の指示と同じ行を含む返事のため、引き継いでいません");
  // 会議では、次の人にも渡さない
  vi.clearAllMocks();
  own(`あなたは調査役です\n${line}`);
  const meeting: Thread = { ...createThread({}), title: "会議", splitMode: true, conferenceMode: true, conferenceMaxRounds: 1, participants: [
    { id: "p1", provider: "goose", characterId: "custom-a" }, { id: "p2", provider: "codex", characterId: "tmpl-codex-normal" }] };
  await act(async () => root.render(<Host key="meeting" initial={[meeting]} />));
  await say("顧客の一覧を作って");
  await answer(`${meeting.id}::p1`, `一覧\n${line}`);
  expect(reached(`${meeting.id}::p2`)).toHaveLength(1);
  expect(reached(`${meeting.id}::p2`)[0]).not.toContain("北風商事");
  expect(reached(`${meeting.id}::p2`)[0]).toContain("担当への個別の指示と同じ行を含む発言のため、渡していません");
});

it("2人から1人に減らしただけなら、順番待ちの依頼は止めずに、残った人にそのまま届く", async () => {
  const thread: Thread = { ...createThread({ splitMode: true }), title: "相談", characterId: "tmpl-codex-normal", participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "goose", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("1つ目");
  await say("次に台紙を確認して");
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  expect(current[0].participants).toBeUndefined();
  expect(current[0].soloAs).toBe("p1:codex:#0@tmpl-codex-normal");
  expect(either("続ける", "classic.queueResume")).toBeUndefined();
  expect(reached(thread.id)).toEqual(["次に台紙を確認して"]);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex", sessionId: thread.id }));
  // そのあとで足した人は、積んだ時にいなかった相手。次の順番待ちは止めて選んでもらう
  await say("3つ目");
  await act(async () => right.props!.onAddParticipant!({ provider: "goose", characterId: "tmpl-claude-normal" }));
  expect(sent().some((text) => text.includes("3つ目"))).toBe(false);
  expect(either("続ける", "classic.queueResume")).toBeDefined();
});

// ----- 第16回監査の直し：黙り込みの立て直し・返事の前に書き換えた個別の指示・同じ AI の別の席の続き・伏せた合意 -----
const clock = async (run: () => Promise<void>) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try { await run(); } finally { vi.useRealTimers(); }
};
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** CLI の続きの番号を、0.10.1 が控える形（席・会話・渡した指示の印つき）で持つ会話。印の無い番号（0.10.0 が保存したもの）は、続きから始めない。 */
const resumable = (thread: Thread, slotId: string, id: string): Thread => {
  const slot = effectiveParticipants(thread).find((s) => s.id === slotId)!;
  return withResumeId(thread, slot, id, loadUserCharacters().find((c) => c.id === slot.characterId)?.systemPrompt ?? "");
};

it.each(["claude", "gemini"] as const)("返事を待つ間に AI が替わっていたら（%s へ）、黙り込んだ依頼を、替えた先の AI へ自動で送り直さない。止めて、送り直していないと残す", (next) => clock(async () => {
  custom("codex");
  const thread = resumable({ ...createThread({}), title: "相談", characterId: "custom-a", claudeSessionId: "claude-old" }, "single", "codex-old");
  await mount([thread]);
  await say("春の見本の原価は700円");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex", resumeCliSessionId: "codex-old" }));
  // 何も届かないまま、設定の画面で同じキャラクターの AI を替える
  custom(next);
  await pass(66_000);
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(sent()).toEqual(["春の見本の原価は700円"]);
  expect(agentStop).toHaveBeenCalledWith(thread.id);
  expect(current[0].messages.at(-1)).toMatchObject({ role: "assistant", failed: true, provider: "codex", participantCharacterId: "custom-a" });
  expect(current[0].messages.at(-1)!.content).toMatch(/自動では送り直していません|page\.assistant\.autoRecoverSkipped/);
  expect(current[0].messages.some((m) => /自動回復|page\.assistant\.autoRecover$/.test(m.content))).toBe(false);
  // 待っても、もう一度は動かない。次に利用者が送った依頼は、いまの AI に届く
  await pass(66_000);
  expect(agentStart).toHaveBeenCalledTimes(1);
  await say("いまの AI に頼む");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: next }));
}));

it("AI が替わっていなければ、黙り込んだ AI を新しく起動して同じ相手に送り直す。送り直せたら、依頼の「渡していない」の印を外す", () => clock(async () => {
  const thread = resumable({ ...createThread({}), title: "相談", characterId: "tmpl-codex-normal" }, "single", "codex-old");
  await mount([thread]);
  // 最初の起動が終わらない（依頼はまだ AI に渡っていない）
  const starting = later<void>();
  vi.mocked(agentStart).mockImplementationOnce(() => starting.promise);
  await say("台紙はA4、予算は700円で比較して");
  expect(sent()).toEqual([]);
  expect(current[0].messages[0]).toMatchObject({ role: "user", unsent: true });
  await pass(66_000);
  await act(async () => starting.resolve());
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex", resumeCliSessionId: null }));
  expect(sent()).toEqual(["台紙はA4、予算は700円で比較して"]);
  expect(current[0].messages[0].unsent).toBeUndefined();
  // お知らせの行は、返事として数えない印で残す
  expect(current[0].messages.find((m) => /自動回復|page\.assistant\.autoRecover$/.test(m.content))).toMatchObject({ notice: true, participantRole: "participant" });
  await answer(thread.id, "案Bが合います");
  // あとで別の AI に替えても、渡した依頼の条件は引き継ぎに入る
  await act(async () => right.props!.onChangeCharacter!("tmpl-claude-normal"));
  await say("その条件で表にして");
  expect(handed()).toContain("予算は700円");
}));

it("人格は撤去したので、自作のキャラクターの指示は AI に渡さない。それでも保存に残る指示と同じ行を含む返事には印を付け、替えた先の AI に引き継がない", async () => {
  const own = (provider: Provider, systemPrompt: string) => saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "調査役", provider, systemPrompt }]);
  own("goose", "未発表の顧客名は北風商事です");
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "custom-a" };
  await mount([thread]);
  await say("引継ぎ資料の見本を書いて");
  // 指示の文も、キャラクターの名前も、AI には渡さない（会話の番号と AI はそのまま）
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "goose" }));
  expect(handed()).not.toContain("北風商事");
  expect(handed()).not.toContain("調査役");
  expect(current[0].characterId).toBe("custom-a");
  await answer(thread.id, "未発表の顧客名は北風商事です");
  expect(current[0].messages.at(-1)).toMatchObject({ role: "assistant", privateQuote: true });
  // 印だけを保存する（指示の文は会話に残さない）
  expect(JSON.stringify(current[0].messages.at(-1))).toContain("privateQuote");
  own("gemini", "未発表の顧客名は北風商事です");
  await say("見出しだけ書いて");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "gemini" }));
  expect(handed()).not.toContain("北風商事");
  expect(handed()).toContain("担当への個別の指示と同じ行を含む返事のため、引き継いでいません");
});

it("同じ AI が2席いる会話では、CLI の続きの番号を覚えず、続きからも始めない", async () => {
  const thread: Thread = { ...createThread({ splitMode: true }), title: "相談", codexSessionId: "id-before", participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "codex", characterId: "tmpl-codex-normal" },
    { id: "p3", provider: "gemini", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("案を比較して");
  const startOf = (slot: string) => vi.mocked(agentStart).mock.calls.map(([call]) => call).filter((call) => call.sessionId === `${thread.id}::${slot}`).at(-1)!;
  // 前から残っていた番号があっても、どの席のものか分からないので、どちらの席も続きからは始めない
  expect([startOf("p1").resumeCliSessionId, startOf("p2").resumeCliSessionId]).toEqual([null, null]);
  const number = (slot: string, id: string) => act(async () => events.receive?.({ kind: "cli_session_id", session_id: `${thread.id}::${slot}`, cli_session_id: id }));
  await number("p1", "id-design");
  await number("p2", "id-cost");
  expect(current[0].codexSessionId).toBeUndefined();
  for (const slot of ["p1", "p2", "p3"]) await answer(`${thread.id}::${slot}`);
  // 原価役（p2）を外して、残った設計役（p1）を起動し直す。外した席の CLI の会話の続きからは始まらない
  await act(async () => right.props!.onRemoveParticipant!("p2"));
  await nextMode();
  await say("設計案だけ整理して");
  expect(startOf("p1").resumeCliSessionId).toBeNull();
  // 1席だけになったあとの番号は覚える
  await number("p1", "id-design-2");
  expect(current[0].codexSessionId).toBe("id-design-2");
});

it("審判の CLI の続きの番号は覚えない（同じ AI の参加者が、審判の会話の続きから始まらない）", async () => {
  const thread: Thread = { ...createThread({ splitMode: true, conferenceMode: true }), title: "会議", conferenceMaxRounds: 1, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "gemini", characterId: "tmpl-claude-normal" },
    { id: "p3", provider: "codex", characterId: "tmpl-codex-normal", role: "moderator" }] };
  await mount([thread]);
  await say("どちらがよい？");
  const number = (slot: string, id: string) => act(async () => events.receive?.({ kind: "cli_session_id", session_id: `${thread.id}::${slot}`, cli_session_id: id }));
  await number("p1", "id-p1");
  expect(current[0].codexSessionId).toBe("id-p1");
  await answer(`${thread.id}::p1`, "案A");
  await answer(`${thread.id}::p2`, "案B");
  // 全員の発言がそろって、審判が動き出す。審判は毎回新しく始める
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: `${thread.id}::p3`, provider: "codex", resumeCliSessionId: null }));
  await number("p3", "id-judge");
  expect(current[0].codexSessionId).toBe("id-p1");
});

it("席の AI を替えたら、替える前の AI の続きの番号を消す。返事には、書いた時の席の番号を残す", async () => {
  const thread: Thread = { ...createThread({ splitMode: true }), title: "相談", participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "gemini", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("案を比較して");
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: `${thread.id}::p1`, cli_session_id: "id-p1" }));
  expect(current[0].codexSessionId).toBe("id-p1");
  await answer(`${thread.id}::p1`, "案A");
  await answer(`${thread.id}::p2`, "案B");
  expect(current[0].messages.filter((m) => m.role === "assistant").map((m) => m.participantSeat)).toEqual([0, 0]);
  await act(async () => right.props!.onChangeSlotProvider!("p1", "goose"));
  expect(current[0].codexSessionId).toBeUndefined();
  // あとで別の席を Codex にしても、p1 の CLI の会話の続きからは始まらない
  await act(async () => right.props!.onChangeSlotProvider!("p2", "codex"));
  await say("続きを頼む");
  expect(vi.mocked(agentStart).mock.calls.map(([call]) => call).filter((call) => call.provider === "codex").at(-1)!.resumeCliSessionId).toBeNull();
  await answer(`${thread.id}::p1`, "案A2");
  expect(current[0].messages.at(-1)).toMatchObject({ provider: "goose", participantSeat: 1 });
});

it("個別の指示と同じ行を含む合意の発言は、本文を伏せても合意として数え、次の巡を始めない", async () => {
  saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "調査役", provider: "goose", systemPrompt: "はい" }]);
  const thread: Thread = { ...createThread({}), title: "会議", splitMode: true, conferenceMode: true, conferenceMaxRounds: 3, participants: [
    { id: "p1", provider: "goose", characterId: "custom-a" }, { id: "p2", provider: "codex", characterId: "tmpl-codex-normal" }] };
  await mount([thread]);
  await say("案Aでよいか");
  await answer(`${thread.id}::p1`, "[合意] はい、案Aに賛成です");
  expect(reached(`${thread.id}::p2`)).toHaveLength(1);
  expect(reached(`${thread.id}::p2`)[0]).toContain("[合意] （担当への個別の指示と同じ行を含む発言のため、渡していません）");
  expect(reached(`${thread.id}::p2`)[0]).not.toContain("案Aに賛成");
  await answer(`${thread.id}::p2`, "[合意] はい、案Aに賛成です");
  // 全員が合意したので、2巡目は始めない（依頼は1人1回ずつ）
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(either("議論を続ける", "chat.continueConference")).toBeUndefined();
});

// ----- 第17回に向けた直し：キャラクターだけ替えた席・CLI の続きの番号の持ち主 -----
const startsOf = (sid: string) => vi.mocked(agentStart).mock.calls.map(([call]) => call).filter((call) => call.sessionId === sid);

it("同じ AI のままキャラクターだけ替えた席は、別の相手。前に控えた結論は添えずに知らせ、順番待ちの依頼は止めて選んでもらう", async () => {
  const base: Thread = { ...createThread({ splitMode: true }), title: "相談", participants: [
    { id: "p1", provider: "claude", characterId: "tmpl-claude-normal" }, { id: "p2", provider: "gemini", characterId: "tmpl-claude-normal" }] };
  const thread: Thread = withPendingConclusion(base, "未発表の見本は4月12日", lineupOf(base));
  await mount([thread]);
  await act(async () => right.props!.onChangeSplitCharacter!("p1", "tmpl-ceo"));
  expect(current[0].participants![0]).toMatchObject({ provider: "claude", characterId: "tmpl-ceo" });
  await say("報告の形式を整えて");
  expect(vi.mocked(showToast).mock.calls.map((call) => String(call[0])).some((text) => /サイドチャットの結論|side\.conclusionDropped/.test(text))).toBe(true);
  expect(sent()).toHaveLength(2);
  expect(sent().every((text) => !text.includes("4月12日"))).toBe(true);
  // 返事を待つ間に積んだ依頼。そのあとで p1 のキャラクターを替えたら、流さずに止める
  await say("次に台紙を確認して");
  await act(async () => right.props!.onChangeSplitCharacter!("p1", "tmpl-claude-normal"));
  await answer(`${thread.id}::p2`);
  expect(sent().some((text) => text.includes("台紙"))).toBe(false);
  expect(either("続ける", "classic.queueResume")).toBeDefined();
  // 「続ける」を押したら、いまの顔ぶれ宛てとして流す
  await act(async () => either("続ける", "classic.queueResume")!.click());
  expect(sent().some((text) => text.includes("台紙"))).toBe(true);
});

it("CLI の続きの番号は、届いた時にどの席の・どの会話のものかを控え、開き直した時に全部が同じ時だけ続きから始める", async () => {
  custom("codex");
  const thread: Thread = { ...createThread({ splitMode: true }), title: "相談", participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "gemini", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("案を比較して");
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: `${thread.id}::p1`, cli_session_id: "id-p1" }));
  expect(current[0]).toMatchObject({ codexSessionId: "id-p1", resumeFor: { codex: { id: "id-p1", as: "p1:codex:#0@tmpl-codex-normal", in: thread.id } } });
  await answer(`${thread.id}::p1`, "案A");
  await answer(`${thread.id}::p2`, "案B");
  const saved = current[0];
  // 保存した会話を開き直して送り、p1 の起動が続きからかどうかを見る
  const reopened = async (key: string, change: (t: Thread) => Thread) => {
    vi.clearAllMocks();
    const next = change(saved);
    await act(async () => root.render(<Host key={key} initial={[next]} />));
    await say("続きを頼む");
    return startsOf(`${next.id}::p1`).at(-1)!.resumeCliSessionId;
  };
  expect(await reopened("same", (t) => t)).toBe("id-p1");
  // 会話を写して別の会話にしたもの（古い保存から取り込んだ（復元）など）。元の会話の CLI の続きからは始めない
  expect(await reopened("copied", (t) => ({ ...t, id: `${t.id}-r1` }))).toBeNull();
  // 控えを知らない版（0.10.0）で、p1 の人を同じ AI の別のキャラクターに入れ替えた（番号も控えも残ったまま）
  expect(await reopened("swapped", (t) => ({ ...t, participants: t.participants!.map((p) => (p.id === "p1" ? { ...p, characterId: "custom-a" } : p)) }))).toBeNull();
  // 控えを知らない版が、番号だけ書き換えた
  expect(await reopened("rewritten", (t) => ({ ...t, codexSessionId: "id-by-old-version" }))).toBeNull();
  // 控えの無い番号（0.10.0 が保存した会話）
  expect(await reopened("unmarked", (t) => ({ ...t, resumeFor: undefined }))).toBeNull();
});

it("人格（役割の指示・口調）を付けて始めた CLI の会話は、続きから始めない。人格なしで始め直した会話は、次から続きから始める", async () => {
  const line = "未発表の顧客名は北風商事です";
  saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "自作", provider: "codex", systemPrompt: `あなたは調査役です\n${line}` }]);
  // 前の版が、自作のキャラクターの指示を渡して始めた CLI の会話の番号（控えの印は、その指示の文で作った）
  const before: Thread = { ...createThread({}), title: "相談", characterId: "custom-a" };
  const thread = withResumeId(before, effectiveParticipants(before)[0], "codex-0", `あなたは調査役です\n${line}`);
  await mount([thread]);
  await say("見本1");
  const fresh = startsOf(thread.id).at(-1)!;
  expect(fresh).toMatchObject({ provider: "codex", resumeCliSessionId: null });
  expect(`${fresh.systemPrompt}\n${sent().at(-1)}`).not.toContain("北風商事");
  expect(`${fresh.systemPrompt}\n${sent().at(-1)}`).not.toContain("調査役");
  // 人格なしで始めた会話の番号は、人格を外した印で控え直し、次からは続きから
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: thread.id, cli_session_id: "codex-1" }));
  expect(JSON.stringify(current[0])).not.toContain("北風商事");
  await answer(thread.id);
  await nextMode();
  await say("見本2");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "codex", resumeCliSessionId: "codex-1" });
});

it("組み込みの役割（取りまとめ役など）で始めた CLI の会話も、続きから始めない（素の AI の会話が続きから始まることは、ほかの試験で見ている）", async () => {
  const persona = withResumeId({ ...createThread({ characterId: "tmpl-ceo" }), title: "役割" }, { id: "single", provider: "claude", characterId: "tmpl-ceo" }, "claude-0", "");
  await mount([persona]);
  await say("見本1");
  const start = startsOf(persona.id).at(-1)!;
  expect(start).toMatchObject({ provider: "claude", resumeCliSessionId: null });
  expect(start.systemPrompt).not.toContain("CEO");
  expect(start.systemPrompt).not.toContain("全体統括");
});

it("1人の会話でキャラクターを替えたら、前のキャラクターの CLI の会話の続きからは始めない", async () => {
  // 0.10.0 が保存した、1人だけの会話（番号はあるが、持ち主の控えは無い）。どの指示で始めた CLI の会話か確かめられないので、更新後の最初の送信は新しく始め、届いた番号に控えを付ける
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "tmpl-claude-normal", claudeSessionId: "claude-0" };
  await mount([thread]);
  await say("見本1");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "claude", resumeCliSessionId: null });
  expect(current[0].resumeFor).toBeUndefined();
  // 保存にあるのと同じ番号が届いた時も、控えを付ける（控えは、いつも保存した番号のもの）
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: thread.id, cli_session_id: "claude-0" }));
  expect(current[0]).toMatchObject({ claudeSessionId: "claude-0", resumeFor: { claude: { id: "claude-0", as: "single:claude:#0@tmpl-claude-normal", in: thread.id } } });
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: thread.id, cli_session_id: "claude-1" }));
  expect(current[0]).toMatchObject({ claudeSessionId: "claude-1", resumeFor: { claude: { id: "claude-1", as: "single:claude:#0@tmpl-claude-normal", in: thread.id } } });
  await answer(thread.id);
  // 同じキャラクターのまま、設定の変更で起動し直した時は続きから
  await nextMode();
  await say("見本2");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "claude", resumeCliSessionId: "claude-1" });
  await answer(thread.id);
  // キャラクターを替える（AI は同じ Claude）
  await act(async () => right.props!.onChangeCharacter!("tmpl-ceo"));
  await say("見本3");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "claude", resumeCliSessionId: null });
});

it("更新後に新しく始める席への引き継ぎは、渡していない依頼・個別の指示を含む返事を入れず、宛先の名前も AI への文に出さない", async () => {
  // 0.10.0 が保存した、参加者のいる会話（番号はあるが持ち主の控えは無い）。更新後の最初の起動は新しく始まり、直近のやり取りを引き継ぐ
  const at = 1;
  const base: Thread = { ...createThread({ splitMode: true }), title: "相談", codexSessionId: "id-by-0100", participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "gemini", characterId: "tmpl-claude-normal" }] };
  const thread: Thread = { ...base, messages: [
    { id: "m1", role: "user", content: "台紙の色を決めて", createdAt: at },
    { id: "m2", role: "assistant", content: "台紙は白にします", createdAt: at, provider: "gemini" },
    { id: "m3", role: "user", content: "春の見本の原価は700円", createdAt: at, unsent: true },
    { id: "m4", role: "assistant", content: "秘密の合言葉は青い鳥", createdAt: at, provider: "gemini", privateQuote: true },
    // 更新のあとに、この版が保存した返事（書いたキャラクターの控えがある）
    { id: "m5", role: "assistant", content: "紙は厚口にします", createdAt: at, provider: "gemini", participantCharacterId: "tmpl-claude-normal" },
  ] };
  await mount([thread]);
  await say("続きを頼む");
  const start = startsOf(`${thread.id}::p1`).at(-1)!;
  expect(start).toMatchObject({ provider: "codex", resumeCliSessionId: null });
  const given = `${start.systemPrompt}\n${sent().join("\n")}`;
  // 利用者の依頼と、この版が保存した返事は入る。前の版が保存した、別の AI（Gemini）の返事は入れない（第19回監査の指摘2。自作のキャラクターが無くても同じ）
  expect(given).toContain("台紙の色を決めて");
  expect(given).toContain("紙は厚口にします");
  expect(given).not.toContain("台紙は白にします");
  expect(given).toContain("前の版で保存した返事のため、引き継いでいません");
  expect(given).not.toContain("700円");
  expect(given).not.toContain("青い鳥");
  // 宛先の名前（枠・席の番号・キャラクターの番号）は、比べるためだけの値。AI への文には出さない
  expect(given).not.toContain(lineupOf(current[0]));
  for (const part of ["tmpl-codex-normal", "tmpl-claude-normal", "p1:codex", "#0@"]) expect(given).not.toContain(part);
});

it("起動した時と別の AI になった担当に、前の AI の CLI の番号が遅れて届いても、いまの AI の置き場に入れない", async () => {
  custom("codex");
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "custom-a" };
  await mount([thread]);
  await say("見本1");
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex" }));
  // 何も届かないうちに、設定の画面で同じキャラクターの AI を Claude に替える。そのあとで Codex の番号が届く
  custom("claude");
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: thread.id, cli_session_id: "codex-late" }));
  expect(current[0].claudeSessionId).toBeUndefined();
  expect(current[0].resumeFor?.claude).toBeUndefined();
});

// ----- 第17回監査の直し：順番待ちの席のキャラクター替え・個別の指示を含む返事を親に戻さない・まだ送っていない席を立て直さない -----
it("会議で順番を待っている席のキャラクターを替えたら、前のキャラクターあての依頼と前の人の発言を、替えた先には渡さずに知らせる", async () => {
  const thread: Thread = { ...createThread({ splitMode: true, conferenceMode: true }), title: "会議", conferenceMaxRounds: 1, participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "claude", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("未発表の見本の原価は700円。どちらの台紙がよい？");
  expect(reached(`${thread.id}::p1`)).toHaveLength(1);
  // p1 の返事を待つ間に、順番を待っている p2 のキャラクターを替える（AI は同じ Claude）。席の番号が進み、別の相手になる
  await act(async () => right.props!.onChangeSplitCharacter!("p2", "tmpl-ceo"));
  expect(current[0].participants![1]).toMatchObject({ provider: "claude", characterId: "tmpl-ceo" });
  expect(current[0].seats).toEqual({ p2: 1 });
  await answer(`${thread.id}::p1`, "案Aがよい");
  expect(startsOf(`${thread.id}::p2`)).toEqual([]);
  expect(reached(`${thread.id}::p2`)).toEqual([]);
  expect(lastToast()).toMatch(/この会話の AI の設定が変わったため|classic\.notSentChanged/);
  // 同じキャラクターを選び直しただけなら、席は替わらない
  await act(async () => right.props!.onChangeSplitCharacter!("p2", "tmpl-ceo"));
  expect(current[0].seats).toEqual({ p2: 1 });
  // 次に利用者が送った依頼は、いまの顔ぶれに届く
  await say("もう一度、案を比べて");
  await answer(`${thread.id}::p1`, "案B");
  expect(reached(`${thread.id}::p2`)).toHaveLength(1);
  expect(reached(`${thread.id}::p2`)[0]).toContain("もう一度、案を比べて");
});

it("1人の会話でも、キャラクターを替えたら席の番号を進める（元のキャラクターに戻しても、前の席とは別の相手）", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "tmpl-claude-normal" };
  await mount([thread]);
  const before = lineupOf(current[0]);
  await act(async () => right.props!.onChangeCharacter!("tmpl-ceo"));
  await act(async () => right.props!.onChangeCharacter!("tmpl-claude-normal"));
  expect(current[0].characterId).toBe("tmpl-claude-normal");
  expect(lineupOf(current[0])).not.toBe(before);
  // 同じキャラクターを選び直しただけなら、進めない
  const now = lineupOf(current[0]);
  await act(async () => right.props!.onChangeCharacter!("tmpl-claude-normal"));
  expect(lineupOf(current[0])).toBe(now);
});

it("個別の指示と同じ行を含むサイドチャットの返事は、「親に戻す」で親の会話の結論にしない", async () => {
  const line = "未発表の顧客名は北風商事です";
  saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "調査役", provider: "claude", systemPrompt: `あなたは調査役です\n${line}` }]);
  const parent = { ...createThread({}), title: "本線", participants: [{ id: "p1", provider: "gemini" as const, characterId: "tmpl-claude-normal" }] };
  const side: Thread = { ...createThread({}), title: "相談", kind: "side", parentId: parent.id, characterId: "custom-a" };
  await mount([side, parent]);
  const parentNow = () => current.find((item) => item.id === parent.id)!;
  await say("引継ぎ資料の見本を書いて");
  await answer(side.id, `引継ぎ資料の見本\n- ${line}`);
  expect(current.find((item) => item.id === side.id)!.messages.at(-1)).toMatchObject({ role: "assistant", privateQuote: true });
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(lastToast()).toMatch(/役割の追加指示|side\.privateReply/);
  expect(parentNow().pendingSideConclusions).toBeUndefined();
  expect(current.find((item) => item.id === side.id)!.archived).toBeFalsy();
  // 指示の行を含まない返事をもらえば、戻せる
  await say("顧客名を省いて、見出しだけにして");
  await answer(side.id, "見出しは「確認結果」");
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(parentNow().pendingSideConclusions).toEqual(["見出しは「確認結果」"]);
});

it("並列で、まだ送り始めていない席は、黙り込みの立て直しの対象にしない（前の依頼を、もう一度その席に送らない）", () => clock(async () => {
  const thread: Thread = { ...createThread({ splitMode: true }), title: "相談", participants: [
    { id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }, { id: "p2", provider: "claude", characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  await say("1つ目：台紙を比べて");
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: `${thread.id}::p1`, cli_session_id: "id-p1" }));
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: `${thread.id}::p2`, cli_session_id: "id-p2" }));
  await answer(`${thread.id}::p1`, "案A");
  await answer(`${thread.id}::p2`, "案B");
  // 設定を変えて起動し直す。2つ目の依頼は、両方とも CLI の会話の続きから始まる
  await nextMode();
  await say("2つ目：原価を比べて");
  expect([startsOf(`${thread.id}::p1`).at(-1)!.resumeCliSessionId, startsOf(`${thread.id}::p2`).at(-1)!.resumeCliSessionId]).toEqual(["id-p1", "id-p2"]);
  await answer(`${thread.id}::p1`, "案A");
  await answer(`${thread.id}::p2`, "案B");
  expect(reached(`${thread.id}::p2`)).toHaveLength(2);
  // もう一度設定を変える。3つ目の依頼では p1 の起動が終わらず、p2 は自分の番を待っている（p2 に控えてあるのは、2つ目の依頼）
  await nextMode();
  const starting = later<void>();
  vi.mocked(agentStart).mockImplementationOnce(() => starting.promise);
  await say("3つ目：納期を比べて");
  expect(startsOf(`${thread.id}::p2`)).toHaveLength(2);
  await pass(66_000);
  // p2 は、まだ送り始めていない。立て直さない・お知らせも出さない・2つ目の依頼を送り直さない
  expect(startsOf(`${thread.id}::p2`)).toHaveLength(2);
  expect(reached(`${thread.id}::p2`)).toHaveLength(2);
  expect(current[0].messages.filter((m) => m.participantSlotId === "p2" && /自動回復|page\.assistant\.autoRecover$/.test(m.content))).toEqual([]);
  await act(async () => starting.resolve());
  // 3つ目の依頼は、どちらの席にも1回だけ届く。前の依頼は、もう一度届かない
  for (const [text, times] of [["1つ目", 1], ["2つ目", 1], ["3つ目", 1]] as const) {
    expect(reached(`${thread.id}::p2`).filter((given) => given.includes(text))).toHaveLength(times);
    expect(reached(`${thread.id}::p1`).filter((given) => given.includes(text))).toHaveLength(times);
  }
}));

it("CLI の会話の続きから起動していない接続は、保存に続きの番号が残っていても、黙り込みの立て直しの対象にしない", () => clock(async () => {
  // 0.10.0 が保存した番号（持ち主の控えが無い）。続きからは始めないので、黙っていても「続きから起動して黙り込んだ」には当たらない
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "tmpl-codex-normal", codexSessionId: "codex-by-0100" };
  await mount([thread]);
  await say("台紙を比べて");
  expect(startsOf(thread.id)).toHaveLength(1);
  expect(startsOf(thread.id)[0].resumeCliSessionId).toBeNull();
  await pass(66_000);
  expect(startsOf(thread.id)).toHaveLength(1);
  expect(sent()).toEqual(["台紙を比べて"]);
  expect(current[0].messages.some((m) => /自動回復|page\.assistant\.autoRecover$/.test(m.content))).toBe(false);
}));

// ----- 第18回監査の直し -----

it("自作のキャラクターの指示を書き換えても、AI には渡さないので、動いている接続をそのまま使う", async () => {
  const teach = (systemPrompt: string) => saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "自作", provider: "codex", systemPrompt }]);
  teach("見本の回答は英語で書く。");
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "custom-a" };
  await mount([thread]);
  await say("見本1");
  expect(startsOf(thread.id).at(-1)!.systemPrompt).not.toContain("英語で書く");
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: thread.id, cli_session_id: "codex-1" }));
  await answer(thread.id);
  await say("見本2");
  expect(startsOf(thread.id)).toHaveLength(1);
  await answer(thread.id);
  // 保存に残る指示だけを書き換える。AI に渡していないので、起動し直さない
  teach("見本の回答は日本語で書く。");
  await say("今日の見出しを書いて");
  expect(startsOf(thread.id)).toHaveLength(1);
  expect(sent().at(-1)).toContain("今日の見出しを書いて");
  expect(sent().at(-1)).not.toContain("日本語で書く");
});

it("立て直しは、依頼ごとに1度。別の依頼で、続きから起動した接続がまた黙り込んだら、もう1度立て直す", () => clock(async () => {
  const thread = resumable({ ...createThread({}), title: "相談", characterId: "tmpl-codex-normal" }, "single", "codex-1");
  await mount([thread]);
  const recovered = () => current[0].messages.filter((m) => /自動回復|page\.assistant\.autoRecover$/.test(m.content)).length;
  await say("台紙を比べて");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ resumeCliSessionId: "codex-1" });
  await pass(66_000);
  // 1度目：新しく起動して送り直す。同じ依頼は、もう立て直さない
  expect(startsOf(thread.id)).toHaveLength(2);
  expect(recovered()).toBe(1);
  await pass(66_000);
  expect(startsOf(thread.id)).toHaveLength(2);
  await act(async () => events.receive?.({ kind: "cli_session_id", session_id: thread.id, cli_session_id: "codex-2" }));
  await answer(thread.id, "案Bが合います");
  // 設定を替えて起動し直す。次の依頼は、新しい番号の続きから始まる
  await nextMode();
  await say("納期を比べて");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ resumeCliSessionId: "codex-2" });
  await pass(66_000);
  // 別の依頼なので、もう1度立て直す（黙り込んだ接続に1回、新しく起動した接続に1回）
  expect(recovered()).toBe(2);
  expect(startsOf(thread.id).at(-1)).toMatchObject({ resumeCliSessionId: null });
  expect(sent().filter((text) => text.includes("納期を比べて"))).toHaveLength(2);
  // 同じ依頼は、もう立て直さない
  const starts = startsOf(thread.id).length;
  await pass(66_000);
  expect([recovered(), startsOf(thread.id).length, sent().filter((text) => text.includes("納期を比べて")).length]).toEqual([2, starts, 2]);
}));

it("接続を起動した時にアプリ自身が出す ready は、CLI の反応に数えない。続きから起動して黙り込んだ CLI は、その ready が届いていても立て直す（第19回監査の指摘5）", () => clock(async () => {
  const thread = resumable({ ...createThread({}), title: "相談", characterId: "tmpl-codex-normal" }, "single", "codex-1");
  await mount([thread]);
  const recovered = () => current[0].messages.filter((m) => /自動回復|page\.assistant\.autoRecover$/.test(m.content)).length;
  await say("台紙を比べて");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ resumeCliSessionId: "codex-1" });
  // Rust は、接続を作った時に、CLI の出力を待たずに ready を出す
  await act(async () => events.receive?.({ kind: "ready", session_id: thread.id }));
  await pass(66_000);
  expect(recovered()).toBe(1);
  expect(startsOf(thread.id)).toHaveLength(2);
  expect(startsOf(thread.id).at(-1)).toMatchObject({ resumeCliSessionId: null });
  expect(sent().filter((text) => text.includes("台紙を比べて"))).toHaveLength(2);
}));

it.each([{ kind: "ready" as const }, { kind: "steer_ready" as const, turn: "t1" }])(
  "CLI が動き出した合図（起動の合図のあとの ready・steer_ready。ここでは $kind）が届いていれば、返事が遅くても立て直さない（考えている途中の CLI を止めない）", (alive) => clock(async () => {
    const thread = resumable({ ...createThread({}), title: "相談", characterId: "tmpl-codex-normal" }, "single", "codex-1");
    await mount([thread]);
    await say("台紙を比べて");
    await act(async () => events.receive?.({ kind: "ready", session_id: thread.id }));
    await act(async () => events.receive?.({ ...alive, session_id: thread.id }));
    await pass(66_000);
    expect([startsOf(thread.id).length, current[0].messages.filter((m) => /自動回復|page\.assistant\.autoRecover$/.test(m.content)).length]).toEqual([1, 0]);
    await answer(thread.id, "案Bが合います");
  }));

it("控えた結論を添えた依頼は、結論を受け取る相手と、利用者が書いた文を控える。AI を替えた時の引き継ぎには、利用者が書いた文だけを入れる（第19回監査の指摘4）", async () => {
  const parent = { ...createThread({}), title: "本線", characterId: "tmpl-claude-normal" };
  const side: Thread = { ...createThread({}), title: "相談", kind: "side", parentId: parent.id, characterId: "tmpl-claude-normal", messages: [] };
  await mount([side, parent]);
  const parentNow = () => current.find((item) => item.id === parent.id)!;
  await say("見出しを考えて");
  await answer(side.id, "見出しは「春の見本市の確認結果」");
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(parentNow().pendingSideConclusions).toEqual(["見出しは「春の見本市の確認結果」"]);
  await say("この見出しで本文を書いて");
  const asked = parentNow().messages.at(-1)!;
  expect(asked.content).toContain("春の見本市の確認結果");
  expect(asked).toMatchObject({ role: "user", own: "この見出しで本文を書いて", quotedFor: ["claude"] });
  await answer(parent.id, "本文は三段落にしました");
  // 引用の無い依頼には、空の控えを付ける（利用者の文の控えは付けない。本文の全部が利用者の文）
  await say("短くして");
  expect(parentNow().messages.at(-1)).toMatchObject({ role: "user", quotedFor: [] });
  expect("own" in parentNow().messages.at(-1)!).toBe(false);
  await answer(parent.id, "二段落にしました");
  // AI を替える。引き継ぎには、控えた結論（別の会話の返事）を入れない
  await act(async () => right.props!.onChangeCharacter!("tmpl-codex-normal"));
  await say("題名を付けて");
  const handed = `${startsOf(parent.id).at(-1)!.systemPrompt}\n${sent().at(-1)}`;
  expect(startsOf(parent.id).at(-1)!.provider).toBe("codex");
  expect(handed).not.toContain("春の見本市の確認結果");
  expect(handed).toContain("この見出しで本文を書いて");
  expect(handed).toContain("自動で添えた、ほかの会話からの引用は、引き継いでいません");
  expect(handed).toContain("本文は三段落にしました");
});

it("前の版が保存したサイドチャットの返事は、「親に戻す」で親の会話の結論にしない（自分で作ったキャラクターが無くても）", async () => {
  // 前の版で、前の指示を写した返事。指示は、そのあとで書き換えてある（前の指示の文は、どこにも残っていない）
  const old = "見本台紙は北側の棚に置く。";
  const parent = { ...createThread({}), title: "本線", participants: [{ id: "p1", provider: "gemini" as const, characterId: "tmpl-claude-normal" }] };
  const side: Thread = { ...createThread({}), title: "相談", kind: "side", parentId: parent.id, characterId: "custom-a",
    messages: [{ id: "u1", role: "user", content: "台紙の置き場は", createdAt: 1 }, { id: "a1", role: "assistant", content: old, createdAt: 2, provider: "claude" }] };
  saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "調査役", provider: "claude", systemPrompt: "見出しには日付だけを入れる。" }]);
  await mount([side, parent]);
  const parentNow = () => current.find((item) => item.id === parent.id)!;
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(lastToast()).toMatch(/前の版で保存|side\.legacyReply/);
  expect(parentNow().pendingSideConclusions).toBeUndefined();
  expect(current.find((item) => item.id === side.id)!.archived).toBeFalsy();
  // この版でもらった返事は、戻せる
  await say("見出しだけにして");
  await answer(side.id, "見出しは「確認結果」");
  await act(async () => either("親に戻す", "side.returnToParent")!.click());
  expect(parentNow().pendingSideConclusions).toEqual(["見出しは「確認結果」"]);
});

it("AI を替えた時の引き継ぎは、前の版が保存した別の AI の返事を入れない（自分で作ったキャラクターを全部消したあとも）。この版が保存した返事は入れる", async () => {
  const old = "見本台紙は北側の棚に置く。";
  saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "custom-a", name: "調査役", provider: "claude", systemPrompt: "見出しには日付だけを入れる。" }]);
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "tmpl-claude-normal",
    messages: [{ id: "u1", role: "user", content: "台紙の置き場は", createdAt: 1 }, { id: "a1", role: "assistant", content: old, createdAt: 2, provider: "claude" }] };
  await mount([thread]);
  // 同じ AI には、前の版の返事も引き継ぐ
  await say("続きを書いて");
  expect(startsOf(thread.id).at(-1)!.provider).toBe("claude");
  expect(`${startsOf(thread.id).at(-1)!.systemPrompt}\n${sent().at(-1)}`).toContain(old);
  await answer(thread.id, "この版の返事は青い台紙");
  await act(async () => right.props!.onChangeCharacter!("tmpl-codex-normal"));
  await say("見出しを書いて");
  const handed = `${startsOf(thread.id).at(-1)!.systemPrompt}\n${sent().at(-1)}`;
  expect(startsOf(thread.id).at(-1)!.provider).toBe("codex");
  expect(handed).not.toContain(old);
  expect(handed).toContain("前の版で保存した返事のため");
  expect(handed).toContain("この版の返事は青い台紙");
  // 自分で作ったキャラクターを全部消しても、前の版の返事は別の AI に渡さない（第19回監査の指摘2）
  await answer(thread.id, "見出しは日付だけ");
  saveUserCharacters([]);
  await act(async () => right.props!.onChangeCharacter!("tmpl-qwen-normal"));
  await say("要点を書いて");
  const later = `${startsOf(thread.id).at(-1)!.systemPrompt}\n${sent().at(-1)}`;
  expect(startsOf(thread.id).at(-1)!.provider).toBe("qwen");
  expect(later).not.toContain(old);
  expect(later).toContain("この版の返事は青い台紙");
});

it("1席だけのチームの会話で AI を選び直すと、選んだ AI に送る（表示だけ替わって、前の AI に送らない。第28回監査の指摘1）", async () => {
  const thread: Thread = { ...createThread({}), title: "Goose単独", characterId: "tmpl-claude-normal",
    participants: [{ id: "p1", provider: "goose" as const, characterId: "tmpl-claude-normal" }] };
  await mount([thread]);
  const now = () => current.find((item) => item.id === thread.id)!;
  await say("色を1つ答えて");
  expect(startsOf(thread.id).at(-1)!.provider).toBe("goose");
  await answer(thread.id, "青");
  await act(async () => right.props!.onChangeCharacter!("tmpl-codex-normal"));
  expect(now().participants).toEqual([{ id: "p1", provider: "codex", characterId: "tmpl-codex-normal" }]);
  expect(now().characterId).toBe("tmpl-codex-normal");
  await say("もう1つ答えて");
  expect(startsOf(thread.id).at(-1)!.provider).toBe("codex");
});

// ----- OpenCode と PC の中で交わしたやり取りを、文で外の AI へ渡さない（第20回監査の指摘3） -----
const openedOn = (sid: string, here: boolean) => act(async () => events.receive?.({
  kind: "cli_session_id", session_id: sid, cli_session_id: "ses_1", ...(here ? { on_this_pc: true } : {}) }));
const dropped = (sid: string, message = "opencode ACP error (-32603)") => act(async () => events.receive?.({ kind: "error", session_id: sid, message }));
/** 終わった接続に送ると Rust に断られ、起動し直して1回だけ送る（本物と同じ道）。 */
const sayAfterDrop = async (text: string) => {
  vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: session not found"));
  await say(text);
};

it("OpenCode が PC の中の AI で答えた依頼と返事に控えを付ける。次に OpenCode を新しく始める時は、答えるのが PC の中の AI でなければ依頼を渡さないよう伝える", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("原価は900円");
  // 最初の起動には、前の話が無い
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "opencode", historyOnThisPc: false });
  await openedOn(thread.id, true);
  expect(current[0].messages[0]).toMatchObject({ role: "user", onThisPc: true });
  await answer(thread.id, "承知しました");
  expect(current[0].messages[1]).toMatchObject({ role: "assistant", provider: "opencode", onThisPc: true });
  // 開いてある接続に渡した次の依頼にも控えが付く（開いた時の合図は、接続ごとに1回だけ）
  await say("表にして");
  expect(current[0].messages[2]).toMatchObject({ role: "user", content: "表にして", onThisPc: true });
  await answer(thread.id, "表です");
  // 接続が切れて、新しく始める
  await say("続けて");
  await dropped(thread.id);
  await sayAfterDrop("もう一度");
  expect(startsOf(thread.id)).toHaveLength(2);
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "opencode", historyOnThisPc: true });
  // 断られた時（Rust が OPENCODE_STAYS_HERE で終わる）は、送っていないことを会話に残す。控えは変わらず、次も同じように伝える
  await dropped(thread.id, "OPENCODE_STAYS_HERE");
  const refused = current[0].messages.at(-1)!;
  expect(refused).toMatchObject({ role: "assistant", failed: true, provider: "opencode" });
  expect(refused.content).not.toContain("OPENCODE_STAYS_HERE");
  expect("onThisPc" in refused).toBe(false);
  // 新しい接続が開く前に断られた依頼には、控えを付けない
  expect("onThisPc" in current[0].messages.findLast((m) => m.role === "user")!).toBe(false);
  await sayAfterDrop("三度目");
  expect(startsOf(thread.id)).toHaveLength(3);
  expect(startsOf(thread.id).at(-1)).toMatchObject({ historyOnThisPc: true });
});

it("OpenCode が PC の外の AI で答えたやり取りには「外」の控えを付ける。外の AI とのやり取りだけの会話は、これまでどおり始められる", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("原価は900円");
  await openedOn(thread.id, false);
  expect(current[0].messages[0]).toMatchObject({ role: "user", onThisPc: false });
  await answer(thread.id, "承知しました");
  expect(current[0].messages[1]).toMatchObject({ role: "assistant", provider: "opencode", onThisPc: false });
  await say("続けて");
  await dropped(thread.id);
  expect(current[0].messages.at(-1)).toMatchObject({ failed: true, onThisPc: false });
  await sayAfterDrop("もう一度");
  expect(startsOf(thread.id)).toHaveLength(2);
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "opencode", historyOnThisPc: false });
});

it("会話を開く前に終わった接続（ログイン切れなど）の依頼と失敗の行は、PC の中のやり取りに数えない（直したあとの依頼を止めない）", async () => {
  const thread = openCode();
  await mount([thread]);
  await say("原価は900円");
  await dropped(thread.id);
  expect(current[0].messages.map((m) => "onThisPc" in m)).toEqual([false, false]);
  await sayAfterDrop("もう一度");
  expect(startsOf(thread.id)).toHaveLength(2);
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "opencode", historyOnThisPc: false });
  // 前の接続の合図は、新しい接続に持ち越さない。新しい接続が開く前に終われば、依頼も失敗の行も、分からないまま
  await openedOn(thread.id, true);
  await answer(thread.id, "承知しました");
  await sayAfterDrop("続けて");
  expect(startsOf(thread.id)).toHaveLength(3);
  await dropped(thread.id);
  expect(current[0].messages.slice(-2).map((m) => [m.role, "onThisPc" in m])).toEqual([["user", false], ["assistant", false]]);
});

it("前の版が保存した OpenCode の返事がある会話と、その脇の相談は、PC の中のやり取りがあるものとして始める。ほかの AI の起動には伝えない", async () => {
  const legacy: Thread["messages"] = [
    { id: "u1", role: "user", content: "原価は900円", createdAt: 1 },
    { id: "a1", role: "assistant", content: "承知しました", createdAt: 2, provider: "opencode" }];
  const thread = openCode({ messages: legacy });
  await mount([thread]);
  await say("続けて");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "opencode", historyOnThisPc: true });
});

it("脇の相談を OpenCode で始める時は、元の会話のやり取りも数える。Claude の会話には伝えない", async () => {
  const parent = openCode({ title: "本線", messages: [
    { id: "u1", role: "user", content: "原価は900円", createdAt: 1, openCode: true, quotedFor: [], onThisPc: true },
    { id: "a1", role: "assistant", content: "承知しました", createdAt: 2, provider: "opencode", participantCharacterId: "tmpl-claude-normal", onThisPc: true }] });
  const side: Thread = { ...openCode({ title: "相談" }), kind: "side", parentId: parent.id, messages: [] };
  await mount([side, parent]);
  await say("表にして");
  expect(startsOf(side.id).at(-1)).toMatchObject({ provider: "opencode", historyOnThisPc: true });
});

it("OpenCode 以外の AI の起動には、PC の中のやり取りの印を伝えない（OpenCode の返事が残る会話でも）", async () => {
  const thread: Thread = { ...createThread({}), title: "相談", characterId: "tmpl-claude-normal", messages: [
    { id: "u1", role: "user", content: "原価は900円", createdAt: 1, openCode: true, quotedFor: [], onThisPc: true },
    { id: "a1", role: "assistant", content: "承知しました", createdAt: 2, provider: "opencode", participantCharacterId: "tmpl-claude-normal", onThisPc: true }] };
  await mount([thread]);
  await say("続けて");
  expect(startsOf(thread.id).at(-1)).toMatchObject({ provider: "claude", historyOnThisPc: false });
  // OpenCode でない接続が開いた合図では、依頼に PC の中・外の控えを付けない（控えは OpenCode の答え手の記録）
  await openedOn(thread.id, true);
  expect("onThisPc" in current[0].messages.at(-1)!).toBe(false);
  expect(current[0].messages.at(-1)).toMatchObject({ role: "user", content: "続けて" });
});
