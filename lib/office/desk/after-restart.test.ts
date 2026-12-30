/**
 * 担当が動いている途中で UNICREW が閉じ、開き直したあと。質問・確認をした仕事は止まっていて、返事を渡す先が無い。
 * PC の画面で開いている会話でも、閉じている会話でも、端末から書いた文を失わず、続きの指示として AI に渡す。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import type { Tables } from "../../remote/desk/contract";
import { loadSettings } from "../../storage";
import { agentSend } from "../../tauri";
import { agentAddress, agentSessionKey } from "../agents";
import { emptyRun, leadOf, reconcileRun, step } from "../engine";
import { LiveConversations } from "../live-conversations";
import { OfficeRunner, type RunnerHost } from "../runner";
import { __resetStoreForTest, loadRun, needsRecoverySave, PROJECT_RUN, saveOffices, saveRun } from "../store";
import type { Office, OfficeAgentEvent, OfficeInput, OfficeRun } from "../types";
import { COMMAND, makeOffice } from "./desk.fixture";
import { OfficeDesk } from "./office";
import { forgetClosed } from "./rows";
import { deskSource } from "./source";

vi.mock("../../tauri", () => ({ answerConversationTool: vi.fn(async () => {}), agentMcpNames: vi.fn(async () => ({ entries: {}, partial: false })), isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => "main"), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(), getApiKeyState: vi.fn(async () => "device"), agentSend: vi.fn(async () => {}), steerAgent: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}) }));
vi.mock("../../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));
vi.mock("../../provider-probe", () => ({ probeForChat: vi.fn(async () => "unknown") }));

let close: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  setLocale("ja");
  __resetStoreForTest();
  forgetClosed();
  localStorage.setItem("unicrew.settings.v2", JSON.stringify({ authMode: "subscription" }));
});
afterEach(() => { close?.(); close = undefined; vi.useRealTimers(); vi.clearAllMocks(); localStorage.clear(); });

/** 担当1人がまだ動いているうちに、取りまとめ役が text で返した記録。 */
function working(office: Office, text: string): OfficeRun {
  let run = emptyRun(office), at = 10;
  const lead = leadOf(office)!, member = office.staff.find((staff) => !staff.lead)!;
  const go = (input: OfficeInput) => { run = step(run, office, input, "ja").run; };
  const reply = (ev: OfficeAgentEvent) => go({ t: "agent", staffId: lead.id, ev, at: at++ });
  go({ t: "boss", text: "作って", at: at++, parallel: true });
  go({ t: "started", staffId: lead.id, sessionKey: agentSessionKey(office, lead) });
  reply({ kind: "cli_session_id", cli_session_id: "s-1" });
  reply({ kind: "assistant_text", text: "担当に頼みます。" });
  go({ t: "delegate", address: agentAddress(member), text: "調べて", at: at++ });
  reply({ kind: "assistant_text", text });
  reply({ kind: "result", subtype: "success" });
  return run;
}

/** 開き直したあとの、端末から見える会話。shown なら PC の画面でその会話を開いている。 */
async function reopened(text: string, shown: boolean) {
  const open = makeOffice("open"), office = makeOffice("work"), offices = [open, office];
  expect(saveOffices(offices)).toBe(true);
  const stopped = reconcileRun(working(office, text), office, { afterRestart: true, locale: "ja" });
  localStorage.setItem(PROJECT_RUN + office.id, JSON.stringify(stopped));
  const front = shown ? office : open;
  let run = loadRun(front);
  if (shown) expect(saveRun(run, needsRecoverySave(run))).toBe(true);
  const host: RunnerHost = { getRun: () => run, setRun: (next) => { run = next; }, getOffice: () => front, getLocale: () => "ja", getSettings: loadSettings };
  const runner = new OfficeRunner(host), live = new LiveConversations(vi.fn(), vi.fn());
  await runner.attach();
  close = () => { live.close(); runner.dispose(); };
  const source = deskSource({ offices: () => offices, office: () => front, run: () => run, runner: () => runner, live: () => live, settings: loadSettings,
    routine: () => false, editing: () => false, moving: () => false, failed: () => ({ run: false, offices: false }), publish: () => {}, assign: () => false,
    begin: (item, saved, input) => live.startForOwner(item, saved, input, host, () => new OfficeRunner(host)) });
  const desk = new OfficeDesk(() => source, () => true, () => false);
  return { desk, id: office.id, table: () => desk.table({ ch: "chat", id: office.id, limit: 60 }) as Tables["chat"],
    current: () => shown ? run : live.deskChat(office)!.run };
}
const sent = () => String(vi.mocked(agentSend).mock.calls.at(-1)?.[1]);

it.each([["PC の画面で開いている", true], ["閉じている", false]] as const)("%s会話：止まった仕事への確認には返事を出させず、中身と、続きを頼めることを見せる", async (_, shown) => {
  const { desk, id, table, current } = await reopened("[[確認:この案で進めます]]\n1. 見出し\n[[/確認]]", shown);
  const { head, order, rows } = table();
  expect(head).toMatchObject({ send: "now", asks: [], asked: null, can: expect.arrayContaining(["chat.send"]) });
  expect(Object.values(rows)).toContainEqual(expect.objectContaining({ kind: "say", text: "この案で進めます\n\n1. 見出し" }));
  expect(rows[order.at(-1)!]).toMatchObject({ kind: "note", problem: true, next: "resume", text: expect.stringContaining("「この案で進めます」への返事は渡せません") });
  // 開き直す前に出ていた札で答えても、渡したことにしない
  expect(desk.act(COMMAND, { op: "chat.answer", args: { id, ask: "a-1", answer: { kind: "deny", note: "3行に収めて" } } })).toBe("changed");
  expect(desk.act(COMMAND, { op: "chat.send", args: { id, text: "3行に収めて", asked: head.asked } })).toBeUndefined();
  await vi.advanceTimersByTimeAsync(5);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(sent()).toContain("3行に収めて");
  expect(current().pausedRequests ?? []).toEqual([]);
  expect(Object.values(table().rows).map((row) => "text" in row ? row.text : "").join("\n")).not.toMatch(/返事は渡せません|どの AI にも/);
});

it.each([["PC の画面で開いている", true], ["閉じている", false]] as const)("%s会話：止まった仕事の質問への答えは、何への答えかを添えて AI に渡す", async (_, shown) => {
  const { desk, id, table, current } = await reopened("[[質問]]見出しをどうしますか？[[/質問]]", shown);
  const { head } = table();
  expect(head).toMatchObject({ send: "now", asked: expect.any(String) });
  expect(desk.act(COMMAND, { op: "chat.send", args: { id, text: "短くして", asked: head.asked } })).toBeUndefined();
  await vi.advanceTimersByTimeAsync(5);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(sent()).toContain("「見出しをどうしますか？」への答えです。\n短くして");
  // PC の「止めた指示」に回さず、「AI に渡していない」とも知らせない
  expect(current().pausedRequests ?? []).toEqual([]);
  expect(current().log.map((line) => line.text).join("\n")).not.toContain("どの AI にも");
  expect(table().head.asked).toBeNull();
});
