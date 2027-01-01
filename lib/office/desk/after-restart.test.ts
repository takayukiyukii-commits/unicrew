/**
 * 質問・確認をした仕事が止まったあとに、端末から届いた返事。
 * UNICREW が途中で閉じて止まったのなら、書いた文を失わず、続きの指示として AI に渡す。
 * 本人が止めたのなら、止める前に書いた返事では動かさない。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import type { Tables } from "../../remote/desk/contract";
import { loadSettings } from "../../storage";
import { agentSend } from "../../tauri";
import { agentAddress, agentSessionKey } from "../agents";
import { emptyRun, leadOf, reconcileRun, step } from "../engine";
import { LiveConversations } from "../live-conversations";
import { askedId, askedMark } from "../owner-ready";
import { OfficeRunner, type RunnerHost } from "../runner";
import { __resetStoreForTest, loadRun, needsRecoverySave, PROJECT_RUN, repairRun, saveOffices, saveRun } from "../store";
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

/** 担当1人がまだ動いているうちに、取りまとめ役が text で返した記録。parallel が false なら、仕事に番号の無い会話。 */
function working(office: Office, text: string, parallel = true): OfficeRun {
  let run = emptyRun(office), at = 10;
  const lead = leadOf(office)!, member = office.staff.find((staff) => !staff.lead)!;
  const go = (input: OfficeInput) => { run = step(run, office, input, "ja").run; };
  const reply = (ev: OfficeAgentEvent) => go({ t: "agent", staffId: lead.id, ev, at: at++ });
  go({ t: "boss", text: "作って", at: at++, parallel });
  go({ t: "started", staffId: lead.id, sessionKey: agentSessionKey(office, lead) });
  reply({ kind: "cli_session_id", cli_session_id: "s-1" });
  reply({ kind: "assistant_text", text: "担当に頼みます。" });
  go({ t: "delegate", address: agentAddress(member), text: "調べて", at: at++ });
  reply({ kind: "assistant_text", text });
  reply({ kind: "result", subtype: "success" });
  return run;
}

/** 端末から見える、record の会話。shown なら PC の画面でその会話を開いている。live なら、UNICREW を閉じずにそのまま。 */
async function desktop(record: (office: Office) => OfficeRun, shown: boolean, live = false) {
  const open = makeOffice("open"), office = makeOffice("work"), offices = [open, office];
  expect(saveOffices(offices)).toBe(true);
  const saved = record(office);
  if (!shown || !live) localStorage.setItem(PROJECT_RUN + office.id, JSON.stringify(saved));
  const front = shown ? office : open;
  let run = loadRun(front);
  if (shown && live) run = saved;
  if (shown) expect(saveRun(run, needsRecoverySave(run))).toBe(true);
  const host: RunnerHost = { getRun: () => run, setRun: (next) => { run = next; }, getOffice: () => front, getLocale: () => "ja", getSettings: loadSettings };
  const runner = new OfficeRunner(host), behind = new LiveConversations(vi.fn(), vi.fn());
  await runner.attach();
  close = () => { behind.close(); runner.dispose(); };
  const source = deskSource({ offices: () => offices, past: () => [], office: () => front, run: () => run, runner: () => runner, live: () => behind, settings: loadSettings,
    routine: () => false, editing: () => false, moving: () => false, failed: () => ({ run: false, offices: false }), publish: () => {}, assign: () => false,
    begin: (item, saved, input) => behind.startForOwner(item, saved, input, host, () => new OfficeRunner(host)) });
  const desk = new OfficeDesk(() => source, () => true, () => false);
  return { desk, office, runner, id: office.id, table: () => desk.table({ ch: "chat", id: office.id, limit: 60 }) as Tables["chat"],
    current: () => shown ? run : behind.deskChat(office)!.run };
}
/** 担当が動いている途中で UNICREW が閉じ、開き直した。 */
const reopened = (text: string, shown: boolean) =>
  desktop((office) => reconcileRun(working(office, text), office, { afterRestart: true, locale: "ja" }), shown);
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

const stop = (run: OfficeRun, office: Office) => step(run, office, { t: "stop", at: 90 }, "ja").run;
const cancel = (run: OfficeRun, office: Office) => step(run, office, { t: "job_cancel", job: run.jobId ?? run.jobs![0].id, at: 90 }, "ja").run;
const restart = (run: OfficeRun, office: Office) => reconcileRun(run, office, { afterRestart: true, locale: "ja" });

it.each([
  ["会話を止めた", true, stop],
  ["その仕事だけを取り消した", true, cancel],
  ["仕事に番号の無い会話を止めた", false, stop],
  ["止めたあとに UNICREW を開き直した", true, (run: OfficeRun, office: Office) => restart(stop(run, office), office)],
  ["仕事に番号の無い会話を止めたあとに開き直した", false, (run: OfficeRun, office: Office) => restart(stop(run, office), office)],
] as const)("本人が PC で%s：止める前に見た質問への答えが届いても、AI を動かさない。止まった会話を見てから書いた答えは渡す", async (_, parallel, ended) => {
  for (const shown of [true, false]) {
    vi.mocked(agentSend).mockClear();
    let before: string | undefined;
    const { desk, id, table } = await desktop((office) => {
      const run = working(office, "[[質問]]見出しをどうしますか？[[/質問]]", parallel);
      before = askedId(office, run);
      return ended(run, office);
    }, shown, true);
    const send = (asked: string | null | undefined) => desk.act(COMMAND, { op: "chat.send", args: { id, text: "短くして", asked } });
    expect(before).toBeTruthy();
    // 預かっていた答えを渡すときも、端末は先に会話を読む
    expect(table().head).toMatchObject({ send: "now", asked: expect.any(String) });
    expect(send(before)).toBe("changed");
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).not.toHaveBeenCalled();
    expect(send(table().head.asked)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(1);
    expect(sent()).toContain("短くして");
    close?.();
    close = undefined;
  }
});

/** 担当の1人が報告を終え、もう1人がまだ動いているうちに質問が出た。全部を止めても、報告のある仕事として一覧に残る。 */
function reported(office: Office): OfficeRun {
  let run = emptyRun(office), at = 1;
  const lead = leadOf(office)!, members = office.staff.filter((staff) => !staff.lead).slice(0, 2);
  const go = (input: OfficeInput) => { run = step(run, office, input, "ja").run; };
  const say = (staffId: string, text: string) => {
    go({ t: "agent", staffId, ev: { kind: "assistant_text", text }, at: at++ });
    go({ t: "agent", staffId, ev: { kind: "result", subtype: "success" }, at: at++ });
  };
  go({ t: "boss", text: "資料を作って", at: at++, parallel: true });
  go({ t: "started", staffId: lead.id, sessionKey: agentSessionKey(office, lead) });
  for (const member of members) {
    go({ t: "delegate", address: agentAddress(member), text: "調べて", at: at++ });
    go({ t: "started", staffId: member.id, sessionKey: agentSessionKey(office, member) });
  }
  say(lead.id, "[[質問]]見出しをどうしますか？[[/質問]]");
  say(members[0].id, "調べました。");
  return run;
}
/** 1つ目の仕事の担当が動いている間に、2つ目の仕事で質問が出た。 */
function second(office: Office): OfficeRun {
  let run = working(office, "報告を待ちます。");
  const staffId = leadOf(office)!.id;
  for (const input of [{ t: "boss", text: "記事も作って", at: 50, parallel: true },
    { t: "agent", staffId, ev: { kind: "assistant_text", text: "[[新規]]\n[[質問]]見出しをどうしますか？[[/質問]]" }, at: 51 },
    { t: "agent", staffId, ev: { kind: "result", subtype: "success" }, at: 52 }] as OfficeInput[]) run = step(run, office, input, "ja").run;
  return run;
}

it.each([
  ["全部を止めてから、一覧に残った同じ仕事を取り消した", reported, ["all", "asked"]],
  ["質問した仕事を取り消してから、残りも全部止めた", second, ["asked", "all"]],
] as const)("%s：間に受け取った印の答えでも、AI を動かさない。最後に止めたあとに書いた答えは渡す", async (_, record, ends) => {
  const { desk, office, runner, id, table, current } = await desktop(record, true, true);
  const send = (asked: string | null | undefined) => desk.act(COMMAND, { op: "chat.send", args: { id, text: "短くして", asked } });
  const job = current().asks!.find((ask) => ask.state === "shown")!.job!, marks = [table().head.asked];
  for (const end of ends) {
    if (end === "all") runner.dispatch({ t: "stop", at: Date.now() });
    else expect(runner.cancelJob(job)).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    marks.push(table().head.asked);
  }
  expect(marks.every((mark) => typeof mark === "string")).toBe(true);
  expect(new Set(marks).size).toBe(3);
  // 保存した記録から読み直しても、同じ印になる
  expect(askedMark(office, repairRun(JSON.parse(JSON.stringify(current())), office)!)).toBe(marks[2]);
  expect([send(marks[0]), send(marks[1])]).toEqual(["changed", "changed"]);
  await vi.advanceTimersByTimeAsync(5);
  expect(agentSend).not.toHaveBeenCalled();
  expect(send(marks[2])).toBeUndefined();
  await vi.advanceTimersByTimeAsync(5);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(sent()).toContain("短くして");
});

it("別の仕事を取り消しても、質問の印は変わらず、書いてあった答えはそのまま渡る", async () => {
  const { desk, runner, id, table, current } = await desktop(second, true, true);
  const asked = table().head.asked, job = current().asks!.find((ask) => ask.state === "shown")!.job;
  expect(runner.cancelJob(current().jobs!.find((item) => item.id !== job)!.id)).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(table().head.asked).toBe(asked);
  expect(desk.act(COMMAND, { op: "chat.send", args: { id, text: "短くして", asked } })).toBeUndefined();
  await vi.advanceTimersByTimeAsync(5);
  expect(agentSend).toHaveBeenCalledTimes(1);
});
