import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { agentStart, agentStop, listenAgentEvents } from "../tauri";
import type { AppSettings } from "../types";
import { contextSample } from "./context-sample";
import { forkConversation } from "./conversation-fork";
import { publish } from "./conversation-tools";
import { emptyRun } from "./engine";
import { IDLE_STOP_MS, OfficeRunner } from "./runner";
import { deleteRun, loadRun, saveOffices, saveRun, __resetStoreForTest } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("../tauri", () => ({ answerConversationTool: vi.fn(async () => {}), agentMcpNames: vi.fn(async () => ({ entries: {}, partial: false })), isTauri: () => true,
  agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => "docs"), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}),
  agentStart: vi.fn(), agentSend: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

const PREFIX = "unicrew.projects.run.v1.";
const ids = ["a", "b", "c"].map((c) => c.repeat(32));
const card = (id: string) => ({ id, server: "graph", tool: "show" });
const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
const lead = office.staff.find((s) => s.lead)!;
const member = office.staff.find((s) => !s.lead)!;

beforeEach(() => {
  localStorage.clear();
  __resetStoreForTest();
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function talk(settings: Partial<AppSettings>, background = false) {
  expect(saveOffices([office])).toBe(true);
  let run = loadRun(office);
  const now = { authMode: "subscription", autoPreview: false, ...settings } as AppSettings;
  const runner = new OfficeRunner({ ...(background ? { background } : {}), onInterrupted: vi.fn(), offerProject: vi.fn(() => true), offerMcp: vi.fn(() => true),
    getRun: () => run, setRun: (r) => { run = r; }, getOffice: () => office, getLocale: () => "ja",
    getSettings: () => now });
  await runner.attach();
  expect(runner.screenSession(lead.id)).toEqual({ error: "session" });
  runner.dispatch({ t: "boss", text: "図を出して", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const started = vi.mocked(agentStart).mock.calls[0][0];
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  return { runner, started, receive, now, log: () => run.log.filter((l) => l.publication), run: () => run };
}

it("道具の画面は、動いている接続から届いた物だけを閉じた札として残す", async () => {
  const { runner, started, receive, log } = await talk({});
  expect(started.mcpApps).toBe(true);
  expect(runner.screenSession(lead.id)).toEqual({ wire: started.sessionId });
  expect(runner.screenSession(member.id)).toEqual({ error: "session" });
  const event = { kind: "mcp_app" as const, tool_use_id: "t1", ...card(ids[0]) };
  receive({ ...event, session_id: started.sessionId + "0" });
  receive({ ...event, id: "../x", session_id: started.sessionId });
  expect(log()).toEqual([]);
  receive({ ...event, session_id: started.sessionId });
  expect(log()).toEqual([expect.objectContaining({ kind: "lead", staffId: lead.id, text: "graph · show", publication: { form: "app", ...card(ids[0]), workspace: "D:/work" } })]);
  expect(loadRun(office).log.find((l) => l.publication)?.publication).toEqual({ form: "app", ...card(ids[0]), workspace: "D:/work" });
  runner.dispose();
  expect(runner.screenSession(lead.id)).toEqual({ error: "session" });
});

it("設定でオフなら起動時に頼まず、届いても出さない", async () => {
  const { runner, started, receive, log } = await talk({ mcpApps: false });
  expect(started.mcpApps).toBeUndefined();
  receive({ kind: "mcp_app", tool_use_id: "t1", ...card(ids[0]), session_id: started.sessionId });
  expect(log()).toEqual([]);
  expect(vi.mocked(invoke)).toHaveBeenCalledWith("mcp_app_forget", { ids: [ids[0]] });
  // 動いてはいるので「止まっている」とは言わない。
  expect(runner.screenSession(lead.id)).toEqual({ error: "off" });
  runner.dispose();
});

it("動いた後で設定をオンにしたら、次の一言で使えるようになると分けて返す", async () => {
  const { runner, now } = await talk({ mcpApps: false });
  now.mcpApps = true;
  expect(runner.screenSession(lead.id)).toEqual({ error: "restart" });
  runner.dispose();
});

it("裏で動く仕事の会話でも画面を残し、保存は受け取る側に任せる", async () => {
  const { runner, started, receive, log } = await talk({}, true);
  localStorage.setItem(PREFIX + office.id, "別の会話を選んでいる");
  receive({ kind: "mcp_app", tool_use_id: "t1", ...card(ids[0]), session_id: started.sessionId });
  expect(log()).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalledWith("mcp_app_forget", expect.anything());
  expect(localStorage.getItem(PREFIX + office.id)).toBe("別の会話を選んでいる");
  runner.dispose();
});

it("次の道具の許可を待っている間に届いた画面も、待ったまま残す", async () => {
  const { runner, started, receive, log, run } = await talk({});
  receive({ kind: "permission_request", session_id: started.sessionId, request_id: "p1", tool_name: "Bash", input: { command: "dir" } } as never);
  expect(run().staff[lead.id].status).toBe("waiting");
  receive({ kind: "mcp_app", tool_use_id: "t1", ...card(ids[0]), session_id: started.sessionId });
  expect(log()).toHaveLength(1);
  expect(run().staff[lead.id].status).toBe("waiting");
  expect(run().permissions).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalledWith("mcp_app_forget", expect.anything());
  runner.dispose();
});

it("画面を開いている間は、手が空いた担当の AI を止めない。閉じてから数え直す", async () => {
  const { runner, started, receive, run } = await talk({});
  receive({ kind: "result", subtype: "success", session_id: started.sessionId } as never);
  await vi.advanceTimersByTimeAsync(1);
  runner.dispatch({ t: "direct", staffId: member.id, text: "図を", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const own = vi.mocked(agentStart).mock.calls.at(-1)![0];
  receive({ kind: "result", subtype: "success", session_id: own.sessionId } as never);
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS - 10);
  const close = runner.holdScreen(member.id), second = runner.holdScreen(member.id);
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS * 5);
  expect(runner.screenSession(member.id)).toEqual({ wire: own.sessionId });
  close(); close();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS * 2);
  expect(runner.screenSession(member.id)).toEqual({ wire: own.sessionId });
  second();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS - 10);
  expect(agentStop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  expect(agentStop).toHaveBeenCalledWith(own.sessionId);
  expect(run().staff[member.id]).toBeTruthy();
  runner.dispose();
});

it("巻き戻し・行数の上限で履歴から外れた画面も、会話を消すときに消す", () => {
  expect(saveOffices([office])).toBe(true);
  let run = loadRun(office);
  run.staff[lead.id] = { ...run.staff[lead.id], status: "working", started: true };
  run = publish(run, office, lead, { text: "x", publication: { form: "app", ...card(ids[0]) } }, 1)!;
  run = { ...run, log: [], rewind: undefined };
  expect(saveRun(run)).toBe(true);
  expect(loadRun(office).screens).toEqual([{ id: ids[0] }]);
  deleteRun(office.id);
  expect(invoke).toHaveBeenLastCalledWith("mcp_app_forget", { ids: [ids[0]] });
});

it("会話を消したら、その会話だけの画面の保存を消す。分けた会話が使う物は残す", () => {
  const save = (officeId: string, log: string[], thread: string[]) => {
    const run = { ...emptyRun(office), officeId };
    run.log = log.map((id) => ({ id: "l" + id, kind: "lead", at: 1, text: "x", staffId: lead.id, publication: { form: "app", ...card(id) } }));
    run.threads = { [member.id]: thread.map((id) => ({ id: "t" + id, role: "out", text: "x", at: 1, publication: { form: "app", ...card(id) } })) };
    localStorage.setItem(PREFIX + officeId, JSON.stringify(run));
  };
  save("one", [ids[0]], [ids[1], ids[2]]);
  save("two", [], [ids[1]]);
  deleteRun("one");
  expect(vi.mocked(invoke).mock.calls).toEqual([["mcp_app_forget", { ids: [ids[0], ids[2]] }]]);
  deleteRun("two");
  expect(invoke).toHaveBeenLastCalledWith("mcp_app_forget", { ids: [ids[1]] });
});

it("壊れて読めない会話からも番号を拾い、ほかの壊れた控えが使う物だけを残す", () => {
  localStorage.setItem(PREFIX + "broken", '{"log":[' + JSON.stringify({ publication: { form: "app", ...card(ids[2]) } }));
  deleteRun("broken");
  expect(localStorage.getItem(PREFIX + "broken")).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith("mcp_app_forget", { ids: [ids[2]] });
  const run = { ...emptyRun(office), officeId: "one" };
  run.log = [0, 1].map((n) => ({ id: "l" + n, kind: "lead" as const, at: 1, text: `"id":"${ids[2]}"`, staffId: lead.id, publication: { form: "app" as const, ...card(ids[n]) } }));
  localStorage.setItem(PREFIX + "one", JSON.stringify(run));
  localStorage.setItem(PREFIX + "other.broken", '{"log":[{"id":"' + ids[1] + '"');
  deleteRun("one");
  expect(localStorage.getItem(PREFIX + "one")).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith("mcp_app_forget", { ids: [ids[0]] });
});

it("分けた会話にも同じ画面の札が残る", () => {
  const run = { ...emptyRun(office), log: [
    { id: "q", kind: "boss" as const, instruction: true, at: 1, text: "図を", staffId: null },
    { id: "s", kind: "lead" as const, at: 2, text: "graph · show", staffId: lead.id, publication: { form: "app" as const, ...card(ids[0]) } },
    { id: "r", kind: "lead" as const, at: 3, text: "出しました", staffId: lead.id }] };
  const split = forkConversation(office, run, "r", "next", 4, "ja");
  // ほかの会話で作られた画面だと、開いたときに分かるようにする。
  expect(split?.state.log.map((m) => m.publication)).toEqual([undefined, { form: "app", ...card(ids[0]), other: true }, undefined, undefined]);
  expect(split?.state.screens).toEqual([{ id: ids[0] }]);
});

it("返事の途中に画面の札が入っても、会話の長さを数え続ける", () => {
  const staff = { ...emptyRun(office).staff[lead.id], latestInput: 250_000, turnSource: { provider: "claude" } } as never;
  const ask = { id: "q", kind: "boss" as const, instruction: true, at: 1, text: "図を", staffId: null };
  const screen = { id: "s", kind: "lead" as const, at: 2, text: "graph · show", staffId: lead.id, publication: { form: "app" as const, ...card(ids[0]) } };
  const reply = { id: "r", kind: "lead" as const, at: 3, text: "出しました", staffId: lead.id };
  expect(contextSample(staff, [ask, screen, reply], 3)).toEqual({ tokens: 250_000, turns: [{ question: "q", reply: "r" }] });
});
