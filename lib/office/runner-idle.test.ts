import { extraCommonKey } from "../agent-servers";
import { mcpCommonKey } from "../agent-mcp";
import { skillPreferences } from "../agent-skills";
import { currentStops, forceStop, STOP_GRACE_MS } from "./session-stop";
import { agentAddress, numberAgents } from "./agents";
import { afterEach, expect, it, vi } from "vitest";
import { PROVIDERS } from "../provider-registry";
import type { AppSettings } from "../types";
import { catalogRound, keepCatalog, keptCatalog } from "./wsl-catalog";
import { answerConversationTool, agentModelCatalog, agentPermissionResponse, checkWorktree, currentBranch, agentSend, agentStart, agentStop, forceAgentStop, getApiKey, listenAgentEvents } from "../tauri";
import { shareQuestion, stopShare } from "./question-share";
import { PROJECTS_KEY, loadRun, saveOffices } from "./store";
import type { Attachment } from "./attachments";
import { emptyRun, leadFree } from "./engine";
import { IDLE_STOP_MS, officeSid, OfficeRunner } from "./runner";
import { closeSignedOut } from "../sign-out";
import { officeT } from "./i18n";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent } from "./types";

vi.mock("../tauri", () => ({ answerConversationTool: vi.fn(async () => {}), agentMcpNames: vi.fn(async () => ({ entries: { docs: { user: true, project: false, disabledInCli: false } }, partial: false })), isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => "docs"), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(), getApiKey: vi.fn(async () => "sk-ant-test"), agentSend: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

function setup(officeId?: string, authMode: AppSettings["authMode"] = "subscription", toolPrefs: Partial<AppSettings> = {}) {
  vi.useFakeTimers();
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  if (officeId) office.id = officeId;
  const member = office.staff.find((s) => !s.lead)!;
  const lead = office.staff.find((s) => s.lead)!;
  const sid = officeSid(office.id, member.id);
  let run = emptyRun(office);
  const interrupted = vi.fn();
  const offerProject = vi.fn(() => true);
  const offerMcp = vi.fn(() => true);
  const runner = new OfficeRunner({
    onInterrupted: interrupted, offerProject, offerMcp,
    getRun: () => run, setRun: (r) => { run = r; }, getOffice: () => office, getLocale: () => "ja",
    getSettings: () => ({ authMode, autoPreview: false, ...toolPrefs } as AppSettings),
  });
  const send = () => runner.dispatch({ t: "direct", staffId: member.id, text: "調査", at: Date.now() });
  const event = (ev: OfficeAgentEvent, staffId = member.id) => runner.dispatch({ t: "agent", staffId, ev, at: Date.now() });
  const finish = () => {
    event({ kind: "cli_session_id", cli_session_id: "remember" });
    event({ kind: "assistant_text", text: "報告" });
    event({ kind: "result", subtype: "success" });
    event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
    event({ kind: "result", subtype: "success" }, lead.id);
  };
  return { office, lead, runner, offerProject, offerMcp, member, sid, send, event, finish, interrupted, state: () => run };
}
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it("予約を渡した後に認証設定が変わっても予約した依頼は定額の方式で起動する", async () => {
  const { runner } = setup(undefined, "apikey");
  await runner.attach();
  runner.dispatch({ t: "boss", text: "確認", at: Date.now(),
    routine: { id: "workflow.123", label: "1回だけ", manual: false } });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ authMode: "subscription", apiKey: null }));
  expect(agentSend).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it("保存した Claude の鍵は Claude だけに渡し、ほかの AI では読みもしない", async () => {
  for (const { id } of PROVIDERS) {
    const { runner, member, send } = setup(undefined, "apikey");
    member.provider = id;
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    const claude = id === "claude";
    expect(agentStart, id).toHaveBeenCalledWith(expect.objectContaining({ provider: id,
      ...(claude ? { authMode: "apikey", apiKey: "sk-ant-test" } : { authMode: "subscription", apiKey: null }) }));
    expect(getApiKey, id).toHaveBeenCalledTimes(claude ? 1 : 0);
    runner.dispose();
    vi.clearAllMocks();
  }
});

it("子だけを2分で一度止め、直接の再依頼で会話番号を引き継ぐ", async () => {
  const { runner, member, send, finish, sid, state } = setup();
  await runner.attach();
  send();
  send();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(state().threads?.[member.id][0].role).toBe("direct");
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS - 1);
  expect(agentStop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[member.id]).toMatchObject({ started: false, cliSessionId: "remember" });
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledTimes(1);
  const first = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  const last = vi.mocked(agentStart).mock.calls.at(-1)![0];
  expect(first.startsWith(sid + ".")).toBe(true);
  expect(agentStop).toHaveBeenCalledWith(first);
  expect(last.sessionId).not.toBe(first);
  expect(last.resumeCliSessionId).toBe("remember");
  expect(vi.mocked(agentSend).mock.calls[1][1]).toContain("直接の依頼】\n調査");
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  receive({ kind: "error", session_id: first, message: "遅れたエラー" });
  expect(state().staff[member.id].status).toBe("working");
  receive({ kind: "assistant_text", session_id: last.sessionId, text: "今の返事" });
  expect(state().staff[member.id].draft).toBe("今の返事");
  expect(agentSend).toHaveBeenCalledTimes(3);
  runner.dispose();
});

it("この PC の中の AI だけで話した会話は、その印を付けて続きから始める", async () => {
  for (const local of [true, false]) {
    const { runner, member, send, finish, event, state } = setup();
    member.provider = "opencode";
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    finish();
    event({ kind: "cli_session_id", cli_session_id: "remember", ...(local ? { on_this_pc: true } : {}) });
    expect(!!state().staff[member.id].onThisPc).toBe(local);
    await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
    send();
    await vi.advanceTimersByTimeAsync(1);
    const last = vi.mocked(agentStart).mock.calls.at(-1)![0];
    expect(last.resumeCliSessionId).toBe("remember");
    expect(last.resumeOnThisPc).toBe(local || undefined);
    // 外の AI で続けた後は、印も外れる。
    event({ kind: "cli_session_id", cli_session_id: "outside" });
    expect(state().staff[member.id].onThisPc).toBeUndefined();
    runner.dispose();
    vi.clearAllMocks();
    vi.useRealTimers();
  }
});

it("OpenCode も止まった後は前の会話の番号で始め、引き継げなければ新しい番号に替えて知らせる", async () => {
  const { runner, member, lead, send, finish, event, state } = setup();
  member.provider = "opencode";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls[0][0].resumeCliSessionId).toBeNull();
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  expect(state().staff[member.id]).toMatchObject({ started: false, cliSessionId: "remember" });
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0]).toMatchObject({ provider: "opencode", resumeCliSessionId: "remember" });
  // 続きが失われても困らないよう、決まりは起動のたびに伝言へ付ける
  expect(vi.mocked(agentSend).mock.calls.at(-1)![1]).toContain("この会社での決まり");

  const before = state();
  event({ kind: "resume_lost" });
  event({ kind: "cli_session_id", cli_session_id: "new" });
  expect(state().staff[member.id]).toEqual({ ...before.staff[member.id], cliSessionId: "new" });
  expect(state().log).toHaveLength(before.log.length + 1);
  const notice = state().log.at(-1)!;
  expect(notice.kind).toBe("system");
  expect(notice.text).toContain("前の話を引き継げなかった");
  expect(notice.text).toContain("OpenCode");
  // 担当に直接頼んだ人が見ている会話にも、1行だけ出す
  expect(state().threads![member.id]).toHaveLength(before.threads![member.id].length + 1);
  expect(state().threads![member.id].at(-1)).toMatchObject({ role: "system", text: notice.text });
  // 取りまとめ役の分は、担当の会話に混ぜない
  const threads = state().threads;
  event({ kind: "resume_lost" }, lead.id);
  expect(state().threads).toEqual(threads);
  runner.dispose();
});

it("読み込みの途中で落ちた会話の番号は、頼み直したときに使わない", async () => {
  const { runner, member, lead, send, finish, event, state } = setup();
  member.provider = "opencode";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].resumeCliSessionId).toBe("remember");
  event({ kind: "resume_lost" });
  event({ kind: "error", message: "opencode ACP error: ACP_NO_ANSWER" });
  expect(state().staff[member.id]).toMatchObject({ started: false, cliSessionId: null });
  expect(state().threads![member.id].at(-1)!.text).toContain("準備が終わらない");
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  vi.mocked(agentStart).mockClear();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].provider).toBe("opencode");
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].resumeCliSessionId).toBeNull();
  runner.dispose();
});

it("起動の完了通知に先行した会話番号を消さない", async () => {
  const { runner, send, state, member } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  vi.mocked(agentStart).mockImplementationOnce(async ({ sessionId }) => {
    receive({ kind: "cli_session_id", session_id: sessionId, cli_session_id: "early" });
  });
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[member.id].cliSessionId).toBe("early");
  runner.dispose();
});

it("予約が切れる寸前の依頼と許可待ちを止めない", async () => {
  const { runner, send, finish, event, state } = setup();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS - 1);
  send();
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "permission_request", request_id: "p", tool_name: "Read", input: {} });
  send();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS * 2);
  expect(state().permissions).toHaveLength(1);
  expect(agentStop).not.toHaveBeenCalled();
  expect(agentSend).toHaveBeenCalledTimes(3);
  runner.dispose();
});

it("停止中に届いた仕事は停止完了後に一度だけ送る", async () => {
  const { runner, send, finish, state, member } = setup();
  let release!: () => void;
  vi.mocked(agentStop).mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  send();
  expect(agentSend).toHaveBeenCalledTimes(2);
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(3);
  expect(state().staff[member.id]).toMatchObject({ started: true, status: "working" });
  runner.dispose();
});

it("Claude の実行中に同じ宛先へ追送し、返信後の指示と混ぜない", async () => {
  const { runner, lead, state, event } = setup();
  await runner.attach();
  const boss = (text: string) => runner.dispatch({ t: "boss", text, at: Date.now() });
  boss("開始");
  await vi.advanceTimersByTimeAsync(1);
  expect(runner.steer("まだ")).toBe(false);
  event({ kind: "tool_use", tool_name: "Read", tool_use_id: "a", tool_input: {} }, lead.id);
  boss("次");
  expect(runner.steer("いま")).toBe(true);
  expect(runner.steer("連打")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("sent");
  expect(vi.mocked(agentSend).mock.calls[1]).toEqual([vi.mocked(agentSend).mock.calls[0][0], "【利用者から】\nいま"]);
  expect(state().pending).toEqual(["【利用者から】\n次"]);
  event({ kind: "tool_result", tool_use_id: "a", content: "", is_error: false }, lead.id);
  expect(runner.steer("遅れた")).toBe(false);
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentSend).mock.calls[2][1]).toBe("【利用者から】\n次");
  expect(agentStart).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it("送れなかった理由の印は、言葉にして残す", async () => {
  const { runner, state } = setup();
  vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: PI_ENDED"));
  runner.dispatch({ t: "boss", text: "作業", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.text).toContain("Pi が途中で終了しました。");
  expect(JSON.stringify(state())).not.toContain("PI_ENDED");
  runner.dispose();
});

it("追送失敗時に再送せず、許可待ちと非対応AIへは割り込まない", async () => {
  const { runner, lead, event, state } = setup();
  runner.dispatch({ t: "boss", text: "作業", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "tool_use", tool_name: "Write", tool_use_id: "a", tool_input: {} }, lead.id);
  vi.mocked(agentSend).mockRejectedValueOnce(new Error("試験"));
  expect(runner.steer("追加")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("unknown");
  expect(state().staff[lead.id].status).toBe("working");
  lead.provider = "codex";
  expect(runner.steer("不可")).toBe(false);
  lead.provider = "claude";
  event({ kind: "permission_request", tool_name: "Write", request_id: "r", input: {} }, lead.id);
  expect(state().busy).toBe(false);
  expect(leadFree(state(), lead.id)).toBe(false);
  expect(runner.steer("許可ではない")).toBe(false);
  expect(agentSend).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("並べ替え・訂正・取消は表示中の順番待ちだけに適用する", () => {
  const { runner, state } = setup();
  for (const text of ["開始", "A", "B"]) runner.dispatch({ t: "boss", text, at: 1 });
  const queue = state().pending!;
  const up = { t: "revise_queue", queue, index: 1, change: "up", at: 2 } as const;
  runner.dispatch(up);
  runner.dispatch(up);
  expect(state().pending).toEqual(["【利用者から】\nB", "【利用者から】\nA"]);
  runner.dispatch({ ...up, queue: state().pending!, change: "edit", text: "C" });
  runner.dispatch({ ...up, queue: state().pending!, index: 0, change: "remove" });
  expect(state().pending).toEqual(["【利用者から】\nC"]);
  runner.dispose();
});

it("分離先は追送の直前にも確かめ、確認中に道具が終わっても送らない", async () => {
  const { runner, office, lead, state, event } = setup();
  office.worktree = { source: "D:/other", root: "D:/work", branch: "unicrew/one/chat" };
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "tool_use", tool_name: "Read", tool_use_id: "a", tool_input: {} }, lead.id);
  vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_CHANGED"));
  expect(runner.steer("別ブランチ")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("unknown");
  expect(runner.steer("確認中")).toBe(true);
  event({ kind: "tool_result", tool_use_id: "a", content: "", is_error: false }, lead.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(checkWorktree).toHaveBeenCalledTimes(4);
  expect(agentSend).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it("分離先を確認できなければ起動も元の場所への送信もしない", async () => {
  const { runner, office, lead, state } = setup();
  office.worktree = { source: "D:/other", root: "D:/work", branch: "unicrew/one/chat" };
  vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_CHANGED"));
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[lead.id].status).toBe("idle");
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  runner.dispose();
});

it("許可待ち中に分離先が変われば許可を渡さず、その起動を閉じる", async () => {
  const { runner, office, lead, state, event } = setup();
  office.worktree = { source: "D:/other", root: "D:/work", branch: "unicrew/one/chat" };
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "permission_request", tool_name: "Write", request_id: "p", input: {} }, lead.id);
  vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_CHANGED"));
  runner.dispatch({ t: "permission", askId: state().permissions[0].id, allow: true, at: 2 });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentPermissionResponse).not.toHaveBeenCalled();
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(state().staff[lead.id].status).toBe("idle");
  runner.dispose();
});

it("失敗時は移動予約を取り消し、移動後に旧接続から届く番号を無視する", async () => {
  const { runner, member, send, state, interrupted } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  send();
  await vi.advanceTimersByTimeAsync(1);
  const old = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  receive({ kind: "error", session_id: old, message: "停止" });
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(state().staff[member.id].started).toBe(false);
  receive({ kind: "cli_session_id", session_id: old, cli_session_id: "after-error" });
  expect(state().staff[member.id].cliSessionId).toBeNull();
  runner.dispatch({ t: "suspend", at: Date.now() });
  receive({ kind: "cli_session_id", session_id: old, cli_session_id: "old" });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledWith(old);
  expect(state().staff[member.id].cliSessionId).toBeNull();
  runner.dispose();
});

it("許可を断られて途中で終えたら、予約した移動は取り消し、接続はそのまま使う", async () => {
  const { runner, lead, state, interrupted } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  const ask = async () => {
    runner.dispatch({ t: "boss", text: "確認", at: Date.now() });
    await vi.advanceTimersByTimeAsync(1);
  };
  await ask();
  const wire = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  receive({ kind: "permission_request", session_id: wire, request_id: "q", tool_name: "Bash", input: {} });
  receive({ kind: "permission_request", session_id: wire, request_id: "q2", tool_name: "Bash", input: {} });
  runner.dispatch({ t: "permission", askId: state().permissions[0].id, allow: false, at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  receive({ kind: "result", session_id: wire, subtype: "interrupted", cost_usd: null, usage: {} });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().permissions).toEqual([]);
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(state().staff[lead.id].status).toBe("idle");
  expect(agentStop).not.toHaveBeenCalled();
  await ask();
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentSend).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("許可待ちの AI が失敗したら宛先と許可を一緒に外し、予定にも失敗を記録する", async () => {
  const { runner, lead, state, interrupted } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  runner.dispatch({ t: "boss", text: "確認", at: Date.now(), routine: { id: "r", label: "点検", manual: false } });
  await vi.advanceTimersByTimeAsync(1);
  const wire = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  receive({ kind: "permission_request", session_id: wire, request_id: "q", tool_name: "Read", input: {} });
  expect(state().permissions).toHaveLength(1);
  receive({ kind: "result", session_id: wire, subtype: "success", cost_usd: null, usage: {} });
  expect(state().permissions).toHaveLength(1);
  expect(interrupted).not.toHaveBeenCalled();
  receive({ kind: "result", session_id: wire, subtype: "cancelled", cost_usd: null, usage: {} });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().permissions).toHaveLength(0);
  expect(state().staff[lead.id].status).toBe("idle");
  expect(state().routineResults?.[0].state).toBe("failed");
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(agentStop).toHaveBeenCalledWith(wire);
  runner.dispose();
});

it("開始後にブランチが変わったら最初の依頼を渡さず接続を閉じる", async () => {
  const { runner, office, lead, state } = setup();
  office.localBranch = { original: "main", current: "docs" };
  vi.mocked(currentBranch).mockResolvedValueOnce("docs").mockResolvedValueOnce("other");
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentSend).not.toHaveBeenCalled();
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(state().staff[lead.id].status).toBe("idle");
  await expect(runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  runner.dispose();
});

it("Git 操作は待機中の接続の終了を待ち、停止に失敗したら進めない", async () => {
  const { runner, office, lead, event } = setup();
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  let reject!: () => void;
  vi.mocked(agentStop).mockReturnValueOnce(new Promise<void>((_, fail) => { reject = () => fail(new Error("stop")); }));
  const resolved = vi.fn();
  const waiting = runner.suspendForBranch().then(resolved);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(resolved).not.toHaveBeenCalled();
  reject();
  await expect(waiting).rejects.toThrow("BRANCH_STOP");
  await expect(runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  runner.dispose();
  const next = setup(office.id);
  await expect(next.runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  next.runner.dispose();
});

it("一通だけ選んだモデルと費用の記録が一致する。次の依頼は通常のモデルで同じ会話を再開", async () => {
  const { runner, event, lead, state } = setup();
  lead.provider = "claude";
  lead.model = "sonnet";
  await runner.attach();
  expect(runner.sendInModel("依頼", { model: "haiku" })).toBe(true);
  expect(runner.sendInModel("重ねて依頼", { model: "opus" })).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ provider: "claude", model: "haiku", authMode: "subscription", apiKey: null }));
  expect(lead.model).toBe("sonnet");
  event({ kind: "cli_session_id", cli_session_id: "keep" }, lead.id);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success", usage: { input_tokens: 3, output_tokens: 6 } }, lead.id);
  expect(state().history?.at(-1)).toMatchObject({ provider: "claude", model: "haiku", input: 3, output: 6 });
  runner.dispatch({ t: "boss", text: "新しい依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ model: "sonnet", resumeCliSessionId: "keep" }));
  expect(vi.mocked(agentSend).mock.calls.at(-1)?.[1]).not.toContain("この会社での決まり");
  expect(agentSend).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("表示中に切替条件が変わった場合や定額契約ではない場合は指定した一通を送らない", async () => {
  for (const mode of ["apikey", "subscription"] as const) {
    const { runner, lead } = setup(undefined, mode);
    lead.provider = "claude";
    lead.model = "sonnet";
    await runner.attach();
    if (mode === "apikey") expect(runner.sendInModel("確認", { model: "haiku" })).toBe(false);
    expect(runner.sendInModel("確認", { model: "haiku", suggestion: "haiku" })).toBe(false);
    expect(runner.sendInModel("確認", { model: "bad" as never })).toBe(false);
    lead.provider = "codex";
    expect(runner.sendInModel("確認", { model: "haiku" })).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(agentStart).not.toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
    runner.dispose();
  }
});

const attached: Attachment[] = [
  { kind: "text", name: "test.md", body: "内容はここだけ", size: 21 },
  { kind: "image", name: "one.png", data: "UE5HREFUQQ==", mime: "image/png", size: 7 },
];

async function withFiles() {
  const fixture = setup();
  fixture.lead.provider = "claude";
  fixture.member.provider = "codex";
  const assigned = numberAgents(fixture.office);
  Object.assign(fixture.member, assigned.staff[1]);
  fixture.office.agentNumbers = assigned.agentNumbers;
  expect(saveOffices([fixture.office])).toBe(true);
  loadRun(fixture.office);
  await fixture.runner.attach();
  return fixture;
}

it("添付を一通だけ別モデルに渡し、下書きや履歴に添付本体を残さない", async () => {
  const { runner, lead, event, state } = await withFiles();
  expect(runner.sendAttached("/clear", lead.id, attached)).toBe(false);
  expect(runner.sendAttached("指\u200b示", lead.id, attached)).toBe(false);
  expect(runner.sendAttached("読んで", lead.id, attached, { model: "haiku" })).toBe(true);
  expect(runner.sendAttached("二重", lead.id, attached)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ model: "haiku" }));
  expect(agentSend).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("内容はここだけ"), [],
    [{ mime: "image/png", data: "UE5HREFUQQ==" }]);
  expect(state().log.at(-1)).toMatchObject({ instruction: false, text: expect.stringContaining("添付 2 件") });
  expect(JSON.stringify([state(), localStorage])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  runner.dispatch({ t: "boss", text: "次", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(agentSend).toHaveBeenLastCalledWith(expect.any(String), expect.not.stringContaining("内容はここだけ"));
  runner.dispose();
});

it("直接依頼では担当だけが添付を受け取り、報告には添付を複製しない", async () => {
  const { runner, member, event, state } = await withFiles();
  expect(runner.sendAttached("確認", member.id, attached)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ provider: "codex" }));
  expect(vi.mocked(agentSend).mock.calls[0][1]).toContain("内容はここだけ");
  expect(JSON.stringify(state())).not.toContain("内容はここだけ");
  event({ kind: "assistant_text", text: "確認した結果" });
  event({ kind: "result", subtype: "success" });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(agentSend).toHaveBeenLastCalledWith(expect.any(String), expect.stringContaining("確認した結果"));
  expect(JSON.stringify(vi.mocked(agentSend).mock.calls[1])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  runner.dispose();
});

it.each(["宛先変更", "起動失敗", "送信失敗", "早い失敗通知", "担当削除"])("%s で添付のない依頼を取りまとめ役が実行しない", async (failure) => {
  const { office, member, lead, runner, state } = await withFiles();
  vi.mocked(agentStart).mockImplementationOnce(async ({ sessionId }) => {
    if (failure === "宛先変更") saveOffices([{ ...office, workspace: "D:/new" }]);
    if (failure === "起動失敗") throw new Error("起動失敗");
    if (failure === "早い失敗通知") vi.mocked(listenAgentEvents).mock.calls[0][0]({
      kind: "error", session_id: sessionId, message: "起動に失敗しました",
    });
    if (failure === "担当削除") {
      runner.restartStaff(office.id, member.id);
      office.staff = office.staff.filter((s) => s.id !== member.id);
      runner.dispatch({ t: "sync", at: Date.now() });
    }
  });
  if (failure === "送信失敗") vi.mocked(agentSend).mockRejectedValueOnce(new Error("内容はここだけ"));
  expect(runner.sendAttached("依頼", member.id, attached)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(failure === "送信失敗" ? 1 : 0);
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(state()).toMatchObject({ busy: false, awaiting: [], reports: [] });
  expect(state().staff[lead.id].status).toBe("idle");
  expect(state().log.at(-1)?.text).toContain("依頼文の転送を止めました");
  expect(JSON.stringify(state())).not.toContain("内容はここだけ");
  runner.dispose();
});

it("ほかの窓で先に保存されたら一切送信せず、先の記録も変えない", async () => {
  const { office, lead, runner, state } = await withFiles();
  const key = "unicrew.projects.run.v1." + office.id;
  localStorage.setItem(key, "別の窓");
  expect(runner.sendAttached("依頼", lead.id, attached)).toBe(false);
  expect(state().log).toHaveLength(0);
  expect(localStorage.getItem(key)).toBe("別の窓");
  expect(agentStart).not.toHaveBeenCalled();
  runner.dispose();
});

it.each([
  ["claude", "claude-opus-5-5", "max"],
  ["codex", "gpt-6.3-astra", "persistent"],
] as const)("主会話の %s へ、同モデルの強さだけを変更して会話番号を引き継ぐ", async (provider, model, effort) => {
  const { runner, event, lead } = setup();
  lead.provider = provider;
  lead.modelChoice = { model, effort: "low" };
  await runner.attach();
  const address = agentAddress(lead);
  expect(runner.sendInModel("確認", { model, effort, address })).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ provider, model, effort, resumeCliSessionId: null }));
  event({ kind: "cli_session_id", cli_session_id: "same" }, lead.id);
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  runner.dispatch({ t: "boss", text: "続き", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider, model, effort: "low", resumeCliSessionId: "same" }));
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(lead.modelChoice).toEqual({ model, effort: "low" });
  runner.dispose();
});

it.each([false, true])("個別の Codex 宛てだけに指定を適用。再割り当て前の番号は拒む（添付 %s）", async (files) => {
  const { runner, member, lead, event, state } = await withFiles();
  const pick = { model: "gpt-6.3-astra", effort: "persistent", address: agentAddress(member) } as const;
  const send = (address: string) => files
    ? runner.sendAttached("調べて", member.id, attached, { ...pick, address })
    : runner.sendInModel("調べて", { ...pick, address }, undefined, undefined, member.id);
  expect(send(pick.address + "0")).toBe(false);
  expect(send(agentAddress(lead))).toBe(false);
  expect(runner.sendInModel("宛先違い", pick)).toBe(false);
  expect(agentStart).not.toHaveBeenCalled();
  expect(send(pick.address)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ model: pick.model, effort: pick.effort, provider: "codex" }));
  expect(state().threads?.[member.id][0].role).toBe("direct");
  expect(member.modelChoice).toBeUndefined();
  event({ kind: "assistant_text", text: "結果" });
  event({ kind: "result", subtype: "success" });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0].provider).toBe("claude");
  expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0].effort).toBeUndefined();
  runner.dispose();
});

it("主会話を再起動しても次の送信までは起動せず、会話番号と履歴を保持する", async () => {
  const { office, runner, lead, state, event } = setup();
  await runner.attach();
  runner.dispatch({ t: "boss", text: "最初の依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const first = vi.mocked(agentStart).mock.calls[0][0];
  expect(await runner.reloadSession(office, state(), lead.id, () => true)).toBe("blocked");
  event({ kind: "cli_session_id", cli_session_id: "main" }, lead.id);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  const run = state();
  expect(await runner.reloadSession(office, run, lead.id, () => false)).toBe("blocked");
  expect(await runner.reloadSession(office, run, "missing", () => true)).toBe("blocked");
  expect(agentStop).not.toHaveBeenCalled();
  expect(await runner.reloadSession(office, run, lead.id, () => true)).toBe("ready");
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(agentStop).toHaveBeenCalledWith(first.sessionId);
  expect(state().staff[lead.id]).toMatchObject({ started: false, cliSessionId: "main" });
  expect(state().log).toEqual(run.log);
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(await runner.reloadSession(office, run, lead.id, () => true)).toBe("blocked");
  runner.dispatch({ t: "boss", text: "次の依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls[1][0]).toMatchObject({ sessionId: expect.not.stringMatching(first.sessionId),
    resumeCliSessionId: "main", provider: first.provider, permissionMode: first.permissionMode });
  expect(agentSend).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("再起動中の個別依頼は停止の後に一度だけ送り、別のAIと古い応答は混ぜない", async () => {
  const { office, runner, member, lead, send, state, finish } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(1);
  const base = state();
  const old = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  let release!: () => void;
  vi.mocked(agentStop).mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
  const task = runner.reloadSession(office, base, member.id, () => true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(agentStop).toHaveBeenCalledWith(old);
  const count = vi.mocked(agentSend).mock.calls.length;
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(count);
  release();
  expect(await task).toBe("ready");
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(count + 1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].resumeCliSessionId).toBe("remember");
  expect(state().threads![member.id].slice(0, base.threads![member.id].length)).toEqual(base.threads![member.id]);
  expect(state().staff[lead.id].started).toBe(base.staff[lead.id].started);
  vi.mocked(listenAgentEvents).mock.calls[0][0]({ kind: "assistant_text", session_id: old, text: "遅れ" });
  expect(state().staff[member.id].draft).not.toContain("遅れ");
  runner.dispose();
});

it("停止の直前にも同じ会話かを確認し、停止失敗を成功扱いしない", async () => {
  const { office, runner, member, send, state, finish } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(1);
  let current = true;
  const task = runner.reloadSession(office, state(), member.id, () => current);
  current = false;
  expect(await task).toBe("blocked");
  expect(agentStop).not.toHaveBeenCalled();
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  const before = state();
  expect(await runner.reloadSession(office, state(), member.id, () => true)).toBe("failed");
  expect(state()).toEqual(before);
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(await runner.reloadSession(office, state(), member.id, () => true)).toBe("ready");
  expect(agentStop).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("ログアウトしたら依頼を受ける AI の接続も止め、作業中とほかの AI は残し、次は続きから起動する", async () => {
  const { runner, lead, member, send, state, event } = setup();
  lead.provider = "codex";
  member.provider = "claude";
  await runner.attach();
  runner.dispatch({ t: "boss", text: "最初の依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const first = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  // 仕事の途中の接続は止めず、残ったと答える。
  expect(await closeSignedOut("codex-acp")).toBe(false);
  expect(agentStop).not.toHaveBeenCalled();
  event({ kind: "cli_session_id", cli_session_id: "main" }, lead.id);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  // 子の仕事が終わるのを待っている間も、親の接続は空いている。
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[lead.id].status).toBe("waiting");
  const before = state();
  expect(await closeSignedOut("grok")).toBe(true);
  expect(agentStop).not.toHaveBeenCalled();
  expect(await closeSignedOut("codex-acp")).toBe(true);
  expect(vi.mocked(agentStop).mock.calls).toEqual([[first]]);
  expect(state().staff[lead.id]).toMatchObject({ started: false, cliSessionId: "main", status: "waiting" });
  expect(state().staff[member.id]).toEqual(before.staff[member.id]);
  expect(state().log).toEqual(before.log);
  expect(agentStart).toHaveBeenCalledTimes(2);
  event({ kind: "assistant_text", text: "報告" });
  event({ kind: "result", subtype: "success" });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls[2][0]).toMatchObject({ provider: "codex", resumeCliSessionId: "main" });
  runner.dispose();
});

it("ログアウトの後に止められなかった接続は残ったと答え、片付けた画面には届けない", async () => {
  const { runner, member, send, finish } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(1);
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  expect(await closeSignedOut(member.provider)).toBe(false);
  expect(await closeSignedOut(member.provider)).toBe(true);
  runner.dispose();
  await vi.advanceTimersByTimeAsync(1);
  vi.mocked(agentStop).mockClear();
  expect(await closeSignedOut(member.provider)).toBe(true);
  expect(agentStop).not.toHaveBeenCalled();
});

it("既に待機で止まっていれば重ねて停止しない", async () => {
  const { office, runner, member, send, finish, state } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  const before = state();
  expect(await runner.reloadSession(office, before, member.id, () => true)).toBe("ready");
  expect(state()).toBe(before);
  expect(agentStop).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it("文脈だけを変えたときはCLIを起動し直して会話番号を保ち、本文や権限を上書きしない", async () => {
  const { office, lead, runner, event } = setup();
  lead.provider = "claude";
  lead.modelChoice = { model: "claude-sonnet-5-5", effort: "high", contextWindow: "1m" };
  await runner.attach();
  for (const [i, contextWindow] of (["200k", "1m", "1m"] as const).entries()) {
    const text = "本文" + i;
    expect(runner.sendInModel(text, { ...lead.modelChoice, contextWindow })).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(agentStart).toHaveBeenCalledTimes(Math.min(i + 1, 2));
    expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({
      model: lead.modelChoice.model, effort: "high", claudeDetails: { contextWindow },
      ...(i ? { resumeCliSessionId: "same" } : {}),
    }));
    expect(agentSend).toHaveBeenCalledTimes(i + 1);
    expect(vi.mocked(agentSend).mock.calls.at(-1)![1]).toContain(text);
    event({ kind: "cli_session_id", cli_session_id: "same" }, lead.id);
    event({ kind: "assistant_text", text: "OK\n[[完了]]" }, lead.id);
    event({ kind: "result", subtype: "success" }, lead.id);
  }
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(office.staff.find((s) => s.lead)?.modelChoice).toEqual(lead.modelChoice);
  expect(vi.mocked(agentStart).mock.calls[1][0].permissionMode).toBe(vi.mocked(agentStart).mock.calls[0][0].permissionMode);
  runner.dispose();
});

it("Ultrathinkを個別依頼に一度だけ付け、履歴、報告先、次回に持ち越さない", async () => {
  const { runner, member, finish, state, send } = setup();
  member.provider = "claude";
  member.modelChoice = { model: "claude-opus-5-5" };
  vi.mocked(agentModelCatalog).mockResolvedValueOnce({
    version: "2.1.346", models: [{ id: member.modelChoice.model, efforts: ["max"] }],
    claude_details: { one_million: true, thinking: true, ultrathink: true },
  });
  await runner.attach();
  expect(runner.sendInModel("個別の文", { ...member.modelChoice, ultrathink: true }, undefined, undefined, member.id)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(1);
  const first = vi.mocked(agentSend).mock.calls[0][1];
  expect(first.startsWith("Ultrathink:\n")).toBe(true);
  expect(first).toContain("個別の文");
  expect(vi.mocked(agentStart).mock.calls[0][0].effort).toBeUndefined();
  expect(state().threads![member.id].at(-1)?.text).toBe("個別の文");
  finish();
  await vi.advanceTimersByTimeAsync(1);
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(3);
  expect(vi.mocked(agentSend).mock.calls.slice(1).every(([, body]) => !body.includes("Ultrathink:"))).toBe(true);
  expect(member.modelChoice).toEqual({ model: "claude-opus-5-5" });
  runner.dispose();
});

it("一覧を開いた後にCLIがUltrathinkを無効にしていたら送信を止める", async () => {
  const { runner, lead } = setup();
  lead.provider = "claude";
  vi.mocked(agentModelCatalog).mockResolvedValueOnce({
    version: "2.1.346", models: [{ id: "claude-fable-5-2", efforts: ["max"] }],
    claude_details: { one_million: true, thinking: true, ultrathink: false },
  });
  await runner.attach();
  expect(runner.sendInModel("依頼", { model: "claude-fable-5-2", ultrathink: true })).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  runner.dispose();
});

it.each(["起動", "送信"])("%sが返らないときは、元の接続の終了を確認してから次を許す", async (step) => {
  const { runner, office, member, send, state } = setup();
  await runner.attach();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  if (step === "起動") vi.mocked(agentStart).mockReturnValueOnce(held);
  else vi.mocked(agentSend).mockReturnValueOnce(held);
  send();
  await vi.advanceTimersByTimeAsync(1);
  const first = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  runner.dispatch({ t: "stop", at: Date.now() });
  const stopped = state();
  expect(currentStops()).toEqual([expect.objectContaining({ officeId: office.id, staffId: member.id, phase: "waiting" })]);
  send();
  runner.dispatch({ t: "boss", text: "他の仕事", at: Date.now() });
  expect(state()).toBe(stopped);
  await expect(runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  expect(await runner.reloadSession(office, state(), member.id, () => true)).toBe("blocked");
  await vi.advanceTimersByTimeAsync(STOP_GRACE_MS - 1);
  expect(forceStop(currentStops()[0])).toBe(false);
  expect(agentStop).not.toHaveBeenCalled();
  expect(forceAgentStop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const ticket = currentStops()[0];
  expect(forceStop(ticket)).toBe(true);
  expect(forceStop(ticket)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(forceAgentStop).mock.calls).toEqual([[first]]);
  expect(currentStops()).toHaveLength(0);
  send();
  await vi.advanceTimersByTimeAsync(1);
  const last = vi.mocked(agentStart).mock.calls[1][0].sessionId;
  expect(last).not.toBe(first);
  const active = state();
  release();
  await vi.advanceTimersByTimeAsync(1);
  vi.mocked(listenAgentEvents).mock.calls[0][0]({ kind: "error", session_id: first, message: "前の接続" });
  expect(state()).toBe(active);
  expect(forceStop(ticket)).toBe(false);
  expect(agentStop).not.toHaveBeenCalled();
  expect(vi.mocked(agentSend).mock.calls.at(-1)?.[0]).toBe(last);
  runner.dispose();
});

it("通常の停止が失敗した後も新しい会話の受付と停止待ちの対象を分ける", async () => {
  const first = setup();
  const other = setup();
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  first.send();
  await vi.advanceTimersByTimeAsync(1);
  first.runner.dispatch({ t: "stop", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const ticket = currentStops()[0];
  expect(ticket.phase).toBe("failed");
  first.runner.dispose();
  other.send();
  const reopened = setup(first.office.id);
  reopened.send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(vi.mocked(agentStart).mock.calls[1][0].sessionId).toContain(other.office.id);
  expect(forceStop(ticket)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(forceAgentStop).mock.calls).toEqual([[vi.mocked(agentStart).mock.calls[0][0].sessionId]]);
  expect(currentStops()).toHaveLength(0);
  reopened.send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(3);
  other.runner.dispose();
  reopened.runner.dispose();
});

it("直接の依頼でも次の一通から新しいスキル設定を使い、同じ会話番号を引き継ぐ", async () => {
  const { runner, send, finish } = setup();
  try {
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.disabledSkills).toBeUndefined();
    finish();
    localStorage.setItem(skillPreferences, '{"internal":true}');
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).toHaveBeenCalledWith(first.sessionId);
    const renewed = vi.mocked(agentStart).mock.calls.find(([arg]) => arg.disabledSkills?.length && arg.resumeCliSessionId === "remember");
    expect(renewed?.[0].disabledSkills).toEqual(["internal"]);
    expect(renewed?.[0].permissionMode).toBe(first.permissionMode);
  } finally { localStorage.removeItem(skillPreferences); runner.dispose(); }
});

it("起動途中に隠したスキルが変わったら、一通目を送らない", async () => {
  const { runner, send } = setup();
  try {
    await runner.attach();
    vi.mocked(agentStart).mockImplementationOnce(async () => { localStorage.setItem(skillPreferences, '{"private":true}'); });
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).toHaveBeenCalledTimes(1);
    expect(agentStop).toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(skillPreferences); runner.dispose(); }
});

it("MCPとスキルの両方を反映し、同じ指定では接続し直さない", async () => {
  const { runner, send, finish, member } = setup();
  member.provider = "codex";
  const key = mcpCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(skillPreferences, '{"test":true}');
    localStorage.setItem(key, '{"docs":true}');
    send();
    await vi.advanceTimersByTimeAsync(5);
    const initial = vi.mocked(agentStart).mock.calls[0][0];
    expect(initial).toMatchObject({ provider: "codex", disabledMcp: ["docs"], disabledSkills: ["test"] });
    finish();
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).not.toHaveBeenCalledWith(initial.sessionId);
    finish();
    localStorage.setItem(key, '{"extra":true}');
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).toHaveBeenCalledWith(initial.sessionId);
    expect(vi.mocked(agentStart).mock.calls.at(-1)![0]).toMatchObject({
      provider: "codex", disabledMcp: ["extra"], disabledSkills: ["test"], resumeCliSessionId: "remember",
    });
  } finally { localStorage.removeItem(key); localStorage.removeItem(skillPreferences); runner.dispose(); }
});

it("MCP の除外一覧が読めないときは、直接の依頼を別の AI にも送らない", async () => {
  const { runner, send, member } = setup();
  member.provider = "codex";
  const key = mcpCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(key, "{");
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).not.toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

function mockServer(enabled: boolean) {
  return JSON.stringify({ "uc-all-test": { id: crypto.randomUUID(), enabled, kind: "http", value: "https://example.test/mcp" } });
}

it("確認した AI の接続だけに追加登録を渡し、オフにすると再起動して外す", async () => {
  const { runner, send, finish, member, state } = setup();
  member.provider = "codex";
  const key = extraCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(key, mockServer(true));
    send();
    await vi.advanceTimersByTimeAsync(5);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first).toMatchObject({ provider: "codex", confirmInJapanese: true,
      extraMcp: [{ name:"uc-all-test",kind:"http",value:"https://example.test/mcp" }] });
    expect(JSON.stringify(state())).not.toContain("example.test");
    finish();
    localStorage.setItem(key, mockServer(false));
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).toHaveBeenCalledWith(first.sessionId);
    expect(vi.mocked(agentStart).mock.calls.at(-1)![0].extraMcp).toBeUndefined();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

it.each(["MCP_DECLINED","MCP_NAME_TAKEN","MCP_LOCAL_ONLY","MCP_NAMES_FAILED"])("起動時の確認が通らない場合は本人からの依頼を送らない %s", async (reason) => {
  const { runner, send, member } = setup();
  member.provider = "codex";
  const key = extraCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(key, mockServer(true));
    vi.mocked(agentStart).mockRejectedValueOnce(reason);
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).toHaveBeenCalledTimes(1);
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

it("無人の予約で追加登録が有効な AI を呼ばない", async () => {
  const { runner, lead } = setup();
  lead.provider = "claude";
  const key = extraCommonKey("claude");
  try {
    await runner.attach();
    localStorage.setItem(key, mockServer(true));
    runner.dispatch({ t: "boss", text: "確認", at: Date.now(), routine: { id: "workflow.123", label: "1回だけ", manual: false } });
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).not.toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

it("作業中の相手の窓だけに結果を表示。形式違い、遅れた依頼、設定変更を止める", async () => {
  const prefs = { conversationTools: true, conversationJson: '{"ok":"boolean"}' };
  const { office, runner, send, member, state } = setup(undefined, "subscription", prefs);
  member.provider = "codex";
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    loadRun(office);
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(3);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.conversationTools).toBe(true);
    expect(first.systemPrompt).toContain(prefs.conversationJson);
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const request = { kind:"conversation_tool" as const, session_id:first.sessionId, request_id:"test",
      action:"submit_output", arguments:{ json:'{"ok":true}' } };
    receive({ ...request, session_id: first.sessionId + ".other" });
    expect(answerConversationTool).not.toHaveBeenCalled();
    receive({ ...request, arguments:{json:'{"ok":1}'} });
    expect(answerConversationTool).toHaveBeenLastCalledWith(expect.anything(),false,expect.stringContaining(prefs.conversationJson));
    receive(request);
    expect(answerConversationTool).toHaveBeenLastCalledWith(request,true,expect.any(String));
    const current = state();
    expect(current.threads?.[member.id].at(-1)?.text).toEqual(request.arguments.json);
    expect(current.threads?.[member.id].at(-1)?.publication?.form).toBe("json");
    expect(current.log.some((m) => m.publication)).toBe(false);
    localStorage.setItem(key, "{}");
    receive(request);
    expect(answerConversationTool).toHaveBeenLastCalledWith(request,false,expect.any(String));
    expect(state()).toBe(current);
    expect(agentSend).toHaveBeenCalledTimes(1);
  } finally {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    localStorage.removeItem("unicrew.projects.run.v1." + office.id);
    runner.dispose();
  }
});

it("設定の道具は元の接続と作業中の会話に限り、内容を確認した後で1回だけ使える", async () => {
  const prefs = { conversationTools: true, settingsTools: true };
  const { office, runner, send, member, state, event } = setup(undefined, "subscription", prefs);
  member.provider = "codex";
  const key = "unicrew.settings.v2";
  const runKey = "unicrew.projects.run.v1." + office.id;
  const old = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    loadRun(office);
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(3);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.settingsTools).toBe(true);
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const call = (ok: boolean, changes?: Record<string, unknown>) => {
      const request = { kind: "conversation_tool" as const, session_id: first.sessionId, request_id: crypto.randomUUID(),
        action: changes ? "settings_change" : "settings_read", arguments: changes ? { changes } : {} };
      receive(request);
      expect(answerConversationTool).toHaveBeenLastCalledWith(request, ok, expect.any(String));
    };
    const change = { colorMode: "dark" };
    call(false, change);
    call(true);
    localStorage.setItem(key, JSON.stringify({ ...prefs, chatWidth: "wide" }));
    call(false, change);
    call(true);
    localStorage.setItem(key, JSON.stringify({ ...prefs, chatWidth: "wide", appearance: { preset: "mint" } }));
    call(false, { textScale: 1.3 });
    localStorage.setItem(key, JSON.stringify({ ...prefs, chatWidth: "wide" }));
    call(true);
    const save = Storage.prototype.setItem;
    for (const blocked of [runKey, key]) {
      const previous = state();
      const failed = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, data) {
        if (name === blocked) throw new Error("容量不足");
        save.call(this, name, data);
      });
      try { call(false, change); } finally { failed.mockRestore(); }
      expect(state()).toBe(previous);
      expect(JSON.parse(localStorage.getItem(key)!)).not.toHaveProperty("appearance");
      expect(localStorage.getItem(runKey) ?? "").not.toContain("AI が設定を変えました");
      call(true);
    }
    call(true, change);
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ appearance: { preset: "dark" }, chatWidth: "wide" });
    expect(state().threads?.[member.id].at(-1)?.text).toContain("明るい → 暗い");
    expect(state().log.some((item) => item.publication)).toBe(false);
    call(false, { colorMode: "light" });
    call(true);
    localStorage.setItem(key, JSON.stringify({ ...prefs, settingsTools: false }));
    call(false, change);
    call(false);
    localStorage.setItem(key, JSON.stringify(prefs));
    event({ kind: "result", subtype: "success" });
    call(false);
  } finally {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    localStorage.removeItem(runKey);
    runner.dispose();
  }
});

it.each(["手動", "予約", "直接", "設定オフ", "取消", "変更"])("会話名の取得と提案は許した主会話だけ（%s）", async (mode) => {
  const prefs = { conversationTools: true, projectTools: mode !== "設定オフ" };
  const { office, runner, offerProject, send } = setup("dest629", "subscription", prefs);
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  const projects = localStorage.getItem(PROJECTS_KEY);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    expect(saveOffices([office])).toBe(true);
    loadRun(office);
    await runner.attach();
    if (mode === "直接") send();
    else runner.dispatch({ t: "boss", text: "会話を追加", at: Date.now(),
      ...(mode === "予約" ? { routine: { id: "workflow.629", label: "予約", manual: false } } : {}) });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    const call = (action: string, ok: boolean) => {
      const args = action === "project_read" ? {} : { action: "create", title: "地図" };
      const request = { kind: "conversation_tool" as const, session_id: first.sessionId,
        request_id: crypto.randomUUID(), action, arguments: args };
      vi.mocked(listenAgentEvents).mock.calls[0][0](request);
      expect(answerConversationTool).toHaveBeenLastCalledWith(request, ok, expect.any(String));
    };
    call("project_propose", false);
    call("project_read", ["手動", "取消", "変更"].includes(mode));
    if (mode === "取消") localStorage.setItem(key, JSON.stringify({ ...prefs, projectTools: false }));
    if (mode === "変更") saveOffices([{ ...office, name: "他の窓で変更" }]);
    const before = localStorage.getItem(PROJECTS_KEY);
    call("project_propose", mode === "手動");
    call("project_propose", false);
    expect(offerProject).toHaveBeenCalledTimes(mode === "手動" ? 1 : 0);
    expect(localStorage.getItem(PROJECTS_KEY)).toBe(before);
  } finally {
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    if (projects === null) localStorage.removeItem(PROJECTS_KEY); else localStorage.setItem(PROJECTS_KEY, projects);
    localStorage.removeItem("unicrew.projects.run.v1.dest629");
    runner.dispose();
  }
});

it.each(["手動", "予約", "直接", "設定オフ", "取消", "変更"])("MCP の読み取りと変更案は許した主会話だけ（%s）", async (mode) => {
  const prefs = { conversationTools: true, mcpTools: mode !== "設定オフ" };
  const { office, runner, offerMcp, send } = setup("dest630", "subscription", prefs);
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  const projects = localStorage.getItem(PROJECTS_KEY);
  const shared = mcpCommonKey("claude");
  const codexShared = mcpCommonKey("codex");
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    expect(saveOffices([office])).toBe(true);
    loadRun(office);
    await runner.attach();
    if (mode === "直接") send();
    else runner.dispatch({ t: "boss", text: "docs を止めて", at: Date.now(),
      ...(mode === "予約" ? { routine: { id: "workflow.630", label: "予約", manual: false } } : {}) });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    const call = async (action: string, ok: boolean) => {
      const args = action === "mcp_read" ? {} : { name: "docs", use: "off", scope: "shared" };
      const request = { kind: "conversation_tool" as const, session_id: first.sessionId,
        request_id: crypto.randomUUID(), action, arguments: args };
      vi.mocked(listenAgentEvents).mock.calls[0][0](request);
      await vi.advanceTimersByTimeAsync(1);
      expect(answerConversationTool).toHaveBeenLastCalledWith(request, ok, expect.any(String));
    };
    await call("mcp_propose", false);
    await call("mcp_read", ["手動", "取消", "変更"].includes(mode));
    if (mode === "取消") localStorage.setItem(key, JSON.stringify({ ...prefs, mcpTools: false }));
    if (mode === "変更") { localStorage.setItem(shared, JSON.stringify({ other: true })); localStorage.setItem(codexShared, JSON.stringify({ other: true })); }
    const before = [localStorage.getItem(shared), localStorage.getItem(codexShared)];
    await call("mcp_propose", mode === "手動");
    await call("mcp_propose", false);
    expect(offerMcp).toHaveBeenCalledTimes(mode === "手動" ? 1 : 0);
    expect([localStorage.getItem(shared), localStorage.getItem(codexShared)]).toEqual(before);
  } finally {
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    if (projects === null) localStorage.removeItem(PROJECTS_KEY); else localStorage.setItem(PROJECTS_KEY, projects);
    localStorage.removeItem(shared);
    localStorage.removeItem(codexShared);
    localStorage.removeItem("unicrew.projects.run.v1.dest630");
    runner.dispose();
  }
});

it.each(["手動", "別の本文", "予約", "取消", "設定オフ"])("別の会話からの質問の読み取りを限定する（%s）", async (mode) => {
  const prefs = { conversationTools: true, questionTools: true };
  const { office, runner } = setup("dest628", "subscription", prefs);
  const source = { ...office, id: "src628" };
  const question = { kind: "question" as const, text: "どこから？", id: "q", at: 1, staffId: source.staff[0].id };
  const key = "unicrew.settings.v2";
  const sourceKey = "unicrew.projects.run.v1.src628";
  const old = localStorage.getItem(key);
  const projects = localStorage.getItem(PROJECTS_KEY);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    localStorage.setItem(sourceKey, JSON.stringify({ ...emptyRun(source), log: [question] }));
    expect(saveOffices([source, office])).toBe(true);
    expect(shareQuestion(source, question, office)).toBe(true);
    loadRun(office);
    await runner.attach();
    runner.dispatch({ t: "boss", text: mode === "別の本文" ? "別の仕事" : "共有した質問に答えて", at: Date.now(),
      ...(mode === "予約" ? { routine: { id: "workflow.628", label: "予約", manual: false } } : {}) });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    if (mode === "取消") stopShare();
    if (mode === "設定オフ") localStorage.setItem(key, JSON.stringify({ ...prefs, questionTools: false }));
    const call = { kind: "conversation_tool" as const, session_id: first.sessionId, request_id: crypto.randomUUID(),
      action: "question_read", arguments: {} };
    vi.mocked(listenAgentEvents).mock.calls[0][0](call);
    expect(answerConversationTool).toHaveBeenLastCalledWith(call, mode === "手動", expect.any(String));
  } finally {
    stopShare();
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    if (projects === null) localStorage.removeItem(PROJECTS_KEY); else localStorage.setItem(PROJECTS_KEY, projects);
    localStorage.removeItem(sourceKey);
    localStorage.removeItem("unicrew.projects.run.v1.dest628");
    runner.dispose();
  }
});

it("予約の実行に設定を変える道具を渡さない", async () => {
  const prefs = { conversationTools: true, settingsTools: true };
  const { office, lead, runner } = setup(undefined, "subscription", prefs);
  lead.provider = "claude";
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    await runner.attach();
    runner.dispatch({ t: "boss", text: "確認", at: Date.now(), routine: { id: "workflow.123", label: "予約", manual: false } });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.claudeConnection).toBe("sdk");
    expect(first.conversationTools).toBe(true);
    expect(first.settingsTools).toBeUndefined();
    expect(first.systemPrompt).not.toContain("settings_change");
  } finally {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    localStorage.removeItem("unicrew.projects.run.v1." + office.id);
    runner.dispose();
  }
});

it("選んだ WSL は Codex だけに渡し、場所を変えたら前の会話番号を使わずに始める", async () => {
  const prefs: Partial<AppSettings> = { codexWsl: "Ubuntu" };
  const { runner, member, office, lead, send, finish, state } = setup(undefined, "subscription", prefs);
  member.provider = lead.provider = "codex";
  await runner.attach();
  const starts = () => vi.mocked(agentStart).mock.calls.map(([row]) => row).filter((row) => row.sessionId.startsWith(officeSid(office.id, member.id)));
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(starts().at(-1)).toMatchObject({ provider: "codex", wslDistro: "Ubuntu" });
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(starts().at(-1)).toMatchObject({ wslDistro: "Ubuntu", resumeCliSessionId: "remember" });
  finish();
  await vi.advanceTimersByTimeAsync(1);
  prefs.codexWsl = undefined;
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(starts()).toHaveLength(3);
  expect(starts().at(-1)).not.toHaveProperty("wslDistro");
  expect(starts().at(-1)!.resumeCliSessionId ?? null).toBeNull();
  expect(state().staff[member.id].cliPlace).toBeUndefined();
  expect(state().log.filter((row) => row.text.includes("Codex を動かす場所をこの PC に変えた"))).toHaveLength(1);
  runner.dispose();
});

it.each([["MODEL_UNAVAILABLE", "codexPlace.unread"], ["PROVIDER_STATUS_TIMEOUT", "codexPlace.unread"], ["MODEL_UNSUPPORTED", "model.unavailable"]] as const)(
  "WSL の Codex を送る直前に確かめられないとき（%s）は、原因に合う文を出し、使い回した一覧を捨てる", async (reason, key) => {
  for (const codexWsl of ["Ubuntu", undefined]) {
    const { runner, member, lead, send, state } = setup(undefined, "subscription", { codexWsl });
    member.provider = lead.provider = "codex";
    keepCatalog("Ubuntu", { version: "1.0.0", models: [] }, catalogRound());
    vi.mocked(agentStart).mockRejectedValueOnce(reason);
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.stringify(state())).toContain(officeT(codexWsl ? key : "model.unavailable", "ja"));
    expect(keptCatalog("Ubuntu") === undefined).toBe(codexWsl !== undefined);
    runner.dispose();
  }
});

it.each([["MODEL_UNSUPPORTED", "model"], ["MODEL_UNAVAILABLE", "model"], ["PROVIDER_STATUS_TIMEOUT", undefined],
  ['session error: kimi ACP error: Error { data: Some(String("LOGIN_NEEDED")) }', "login"], ["ANTIGRAVITY_LOGIN_NEEDED", "login"], ["なぞの失敗", undefined]] as const)(
  "起動の失敗（%s）は、文に直した後も種類を会話に残す", async (reason, failure) => {
  const { runner, lead, state } = setup();
  lead.provider = "claude";
  vi.mocked(agentStart).mockRejectedValueOnce(reason);
  await runner.attach();
  runner.dispatch({ t: "boss", text: "頼む", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)).toMatchObject({ kind: "system" });
  expect(state().log.at(-1)!.text).toContain("止まりました");
  expect(state().log.at(-1)!.failure).toBe(failure);
  runner.dispose();
});

it("WSL の Codex を読めなかっただけのときは、モデルのせいと言わない", async () => {
  const { runner, lead, state } = setup(undefined, "subscription", { codexWsl: "Ubuntu" });
  lead.provider = "codex";
  vi.mocked(agentStart).mockRejectedValueOnce("MODEL_UNAVAILABLE");
  await runner.attach();
  runner.dispatch({ t: "boss", text: "頼む", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)!.text).toContain(officeT("codexPlace.unread", "ja"));
  expect(state().log.at(-1)).not.toHaveProperty("failure");
  runner.dispose();
});

it("Codex 以外には WSL の名前を渡さない", async () => {
  const { runner, member, lead, send } = setup(undefined, "subscription", { codexWsl: "Ubuntu", conversationTools: false });
  member.provider = lead.provider = "claude";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalled();
  expect(vi.mocked(agentStart).mock.calls.every(([row]) => !("wslDistro" in row))).toBe(true);
  runner.dispose();
});

it.each([["tools", { codexWsl: "Ubuntu", conversationTools: true }], ["invalid", { codexWsl: "--exec" }]] as const)(
  "WSL で動かせない設定（%s）では、起動も送信もせず理由を出す", async (why, prefs) => {
  const { runner, member, lead, send, state } = setup(undefined, "subscription", prefs);
  member.provider = lead.provider = "codex";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  expect(JSON.stringify(state())).toContain(officeT(`codexPlace.blocked.${why}`, "ja"));
  expect(JSON.stringify(state())).not.toContain("CODEX_PLACE");
  runner.dispose();
});

it.each(["ask", "tools", "full"] as const)("許可はその1回だけにして、次からも聞く設定を AI に書かせない（%s）", async (level) => {
  const { runner, office, lead, state, event } = setup();
  office.autoLevel = level;
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "permission_request", tool_name: "Write", request_id: "p", input: {} }, lead.id);
  if (level === "ask") runner.dispatch({ t: "permission", askId: state().permissions[0].id, allow: true, at: 2 });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentPermissionResponse).mock.calls.map((call) => call.slice(1))).toEqual([["p", "allow_once"]]);
  runner.dispose();
});
