/**
 * どの仕事への指示かを決める前の番（振り分けの番）では、取りまとめ役の道具（delegate_task・task_resume）を断る。
 * 断っても頼めなくならないこと（同じ番の最後の返事の [[依頼]]・答えのあとの番・付け替えのあとの番で頼める）を、
 * runner から CLI への送信まで通して確かめる（engine だけの試験では、道具の答えと実際の送信の食い違いが見えない）。
 */
import { afterEach, expect, it, vi } from "vitest";
import { agentSend, agentStart, answerConversationTool, listenAgentEvents } from "../tauri";
import { agentAddress } from "./agents";
import { emptyRun } from "./engine";
import { OfficeRunner } from "./runner";
import { loadRun, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { AppSettings } from "../types";

vi.mock("../tauri", () => ({
  isTauri: () => true, currentBranch: async () => "main", agentSend: vi.fn(), agentStart: vi.fn(), agentStop: vi.fn(), agentPermissionResponse: vi.fn(),
  answerConversationTool: vi.fn(), listenAgentEvents: vi.fn(async () => () => {}),
}));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

let dispose: (() => void) | undefined;
const tick = (ms = 5) => vi.advanceTimersByTimeAsync(ms);
afterEach(async () => {
  dispose?.();
  await tick();
  dispose = undefined;
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
});

const ask = (to: string, body: string) => `[[依頼:${to}]]\n${body}\n[[/依頼]]`;

async function setup(tools: boolean) {
  vi.useFakeTimers();
  // 並行受付（parallelJobs）は既定のまま（オン）
  const settings = { conversationTools: tools, authMode: "subscription" } as AppSettings;
  localStorage.setItem("unicrew.settings.v2", JSON.stringify(settings));
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "/fixture", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const [a, b, c] = office.staff.filter((s) => !s.lead);
  saveOffices([office]);
  loadRun(office);
  let run = emptyRun(office);
  const runner = new OfficeRunner({
    getOffice: () => office, getRun: () => run, setRun: (next) => { run = next; },
    getLocale: () => "ja", getSettings: () => settings,
  });
  dispose = () => runner.dispose();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  // 宛先ごとの接続（agentStart の順）。0 は取りまとめ役。依頼の本文は agentSend で届く
  const starts = () => vi.mocked(agentStart).mock.calls.map((c) => c[0]);
  const sends = () => vi.mocked(agentSend).mock.calls.map((c) => ({ id: c[0], text: String(c[1]) }));
  const wireOf = (text: string) => sends().find((s) => s.text.includes(text))?.id;
  const leadWire = () => starts()[0].sessionId;
  /** 本文を含む送信の数 */
  const delivered = (text: string) => sends().filter((s) => s.text.includes(text)).length;
  const lastToLead = () => sends().filter((s) => s.id === leadWire()).at(-1)?.text ?? "";
  let count = 0;
  const tool = async (action: string, args: Record<string, unknown>) => {
    receive({ kind: "conversation_tool", session_id: leadWire(), request_id: String(++count), action, arguments: args });
    await tick();
    return vi.mocked(answerConversationTool).mock.calls.at(-1)!;
  };
  const say = async (wire: string, parts: Array<string | { tool: string }>) => {
    let n = 0;
    for (const p of parts) {
      if (typeof p === "string") receive({ kind: "assistant_text", session_id: wire, text: p });
      else {
        const id = `t${wire}-${++n}`;
        receive({ kind: "tool_use", session_id: wire, tool_use_id: id, tool_name: p.tool, tool_input: {} } as never);
        receive({ kind: "tool_result", session_id: wire, tool_use_id: id, is_error: false, content: "ok" } as never);
      }
    }
    receive({ kind: "result", session_id: wire, subtype: "success", cost_usd: null, usage: null });
    await tick();
  };
  const boss = async (text: string) => { runner.dispatch({ t: "boss", text, at: Date.now() }); await tick(); };
  // 画面の答え欄と同じく、表示中の質問の番号を付けて答える
  const answer = async (text: string) => {
    runner.dispatch({ t: "boss", text, at: Date.now(), askId: run.asks?.find((q) => q.state === "shown")?.id });
    await tick();
  };
  await boss("仕事A：トップページの見出しを考えて");
  await say(leadWire(), [ask(agentAddress(a), "見出し案を3つ")]);
  expect(delivered("見出し案を3つ")).toBe(1);
  return { a, b, c, tool, say, boss, answer, leadWire, wireOf, delivered, lastToLead, getRun: () => run };
}

const FIX = "問い合わせ文の修正メモ";

it("A を待つ間の B：振り分けの番は道具の依頼・止める道具を断り、同じ番の最後の返事（道具のあと）の [[新規]] と [[依頼]] で B の担当を起動する", async () => {
  const w = await setup(true);
  await w.boss("仕事B：お問い合わせの文を直して");
  expect(w.getRun().leadTurn?.choices?.length).toBeGreaterThan(0);
  expect(w.lastToLead()).toContain("道具で担当に頼む・頼み直す・止めることはできません");
  const [, ok, body] = await w.tool("delegate_task", { address: agentAddress(w.b), task: FIX });
  expect(ok).toBe(false);
  expect(body).toContain("Not done");
  expect(body).toContain("[[新規]]");
  expect(body).toContain("[[依頼]]");
  expect(w.delivered(FIX)).toBe(0);
  const [, resumed] = await w.tool("task_resume", { taskId: "x" });
  expect(resumed).toBe(false);
  // A の担当の本物の依頼番号でも、止める道具は断る（理由と代わりの書き方を返す）
  const rowA = w.getRun().threads![w.a.id].findLast((l) => l.delegation)!;
  const [, cancelled, why] = await w.tool("task_cancel", { taskId: rowA.id });
  expect(cancelled).toBe(false);
  expect(why).toContain("Not done");
  expect(why).toContain("[[取消:番号]]");
  expect(w.getRun().threads![w.a.id].findLast((l) => l.delegation)!.delegation!.state).toBe("working");
  // 道具を使ったあとの最後の返事に書いた [[依頼]] は送る（最後の道具の後の文で依頼が失われない）
  await w.say(w.leadWire(), ["確かめます。", { tool: "Read" }, `[[新規]]\n${ask(agentAddress(w.b), FIX)}`]);
  expect(w.delivered(FIX)).toBe(1);
  expect(w.getRun().jobs?.length).toBe(1);
  // A の担当は止めずに待ったまま。B の担当も待つ
  expect(w.getRun().awaiting).toEqual(expect.arrayContaining([w.a.id, w.b.id]));
});

it("会話の道具がオフ（既定）でも、A を待つ間の B を、道具のあとの最後の返事の [[新規]] と [[依頼]] で起動できる", async () => {
  const w = await setup(false);
  await w.boss("仕事B：お問い合わせの文を直して");
  expect(w.getRun().leadTurn?.choices?.length).toBeGreaterThan(0);
  await w.say(w.leadWire(), ["確かめます。", { tool: "Read" }, `[[新規]]\n${ask(agentAddress(w.b), FIX)}`]);
  expect(w.delivered(FIX)).toBe(1);
});

it("どれのことか曖昧なら [[質問]] で確かめ、答えの番（候補つき）で [[新規]] と [[依頼]] で起動できる", async () => {
  const w = await setup(true);
  await w.boss("それ直して");
  expect(w.getRun().leadTurn?.choices?.length).toBeGreaterThan(0);
  await w.say(w.leadWire(), ["[[質問]]\nどの仕事のことですか？\n理由: 対象が分からない\n1. 見出し\n2. 新しい仕事\n[[/質問]]"]);
  expect(w.getRun().log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
  await w.answer("新しい仕事です。お問い合わせの文を直して");
  // 決めずに聞いた質問への答えは、もう一度どの仕事かを選ぶ番になる（道具は断る）
  expect(w.getRun().leadTurn?.choices?.length).toBeGreaterThan(0);
  const [, ok] = await w.tool("delegate_task", { address: agentAddress(w.b), task: FIX });
  expect(ok).toBe(false);
  await w.say(w.leadWire(), [`[[新規]]\n${ask(agentAddress(w.b), FIX)}`]);
  expect(w.delivered(FIX)).toBe(1);
});

it("新しい仕事と決めたうえで聞いた質問への答えの番は、選び直さず、道具で頼める", async () => {
  const w = await setup(true);
  await w.boss("仕事B：お問い合わせの文を直して");
  await w.say(w.leadWire(), ["[[新規]]\n[[質問]]\nどの文ですか？\n理由: 対象のページが分からない\n1. 上の段\n2. 下の段\n[[/質問]]"]);
  expect(w.getRun().asks?.find((q) => q.state === "shown")?.job).toBe(w.getRun().jobId);
  await w.answer("下の段");
  expect(w.getRun().leadTurn?.choices).toBeUndefined();
  const [, ok] = await w.tool("delegate_task", { address: agentAddress(w.b), task: FIX });
  expect(ok).toBe(true);
  await tick();
  expect(w.delivered(FIX)).toBe(1);
});

it("止めて置いた仕事へ付け替えた番の [[依頼]] は送らず知らせ、自動で来る次の番に道具で正しい相手へ頼める", async () => {
  const w = await setup(true);
  await w.boss("仕事B：お問い合わせの文を直して");
  await w.say(w.leadWire(), [`[[新規]]\n${ask(agentAddress(w.b), FIX)}`]);
  const jobA = w.getRun().jobs!.find((j) => j.title?.includes("仕事A"))!;
  await w.boss("見出しに英訳も付けて");
  const n = w.getRun().leadTurn!.choices!.indexOf(jobA.id) + 1;
  expect(n).toBeGreaterThan(0);
  await w.say(w.leadWire(), [`[[対象:${n}]]\n${ask(agentAddress(w.c), "見出しの英訳メモ")}`]);
  expect(w.delivered("見出しの英訳メモ")).toBe(0);
  expect(w.getRun().jobId).toBe(jobA.id);
  // 付け替えの知らせ（送っていない旨つき）を添えた次の番が自動で来る
  expect(w.lastToLead()).toContain("[[依頼]] は送っていません");
  expect(w.getRun().leadTurn?.choices).toBeUndefined();
  const [, ok] = await w.tool("delegate_task", { address: agentAddress(w.c), task: "見出しの英訳メモ" });
  expect(ok).toBe(true);
  await tick();
  expect(w.delivered("見出しの英訳メモ")).toBe(1);
  // 英訳の担当の依頼は A の仕事の依頼として記録する（B には混ぜない）
  const row = w.getRun().threads![w.c.id].findLast((l) => l.delegation);
  expect(row?.delegation?.job).toBe(jobA.id);
});
