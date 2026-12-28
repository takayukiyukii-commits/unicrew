// @vitest-environment node
import { agentSessionKey } from "./agents";
import { expect, it } from "vitest";
import { handoffWindow, shortConversation, shortDraft } from "./conversation-fork";
import { lastMessageInput, validSample } from "./context-sample";
import { emptyRun, step } from "./engine";
import { relocatedRun } from "./handoff";
import { freshSession } from "./rewind";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent, OfficeInput } from "./types";

function fixture() {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/docs", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  let state = emptyRun(office);
  let at = 10;
  const input = (item: OfficeInput) => { state = step(state, office, item).run; };
  const event = (ev: OfficeAgentEvent) => input({ t: "agent", staffId: lead.id, at: ++at, ev });
  input({ t: "started", staffId: lead.id, sessionKey: agentSessionKey(office, lead) });
  event({ kind: "cli_session_id", cli_session_id: "original-session" });
  const ask = (text: string, reply: string, n = 200000, attached = false, omit = false, minutes?: number) => {
    input({ t: "boss", at: ++at, text, attached });
    event({ kind: "assistant_text", text: "途中の報告" });
    event({ kind: "usage_delta", input_tokens: 400000 });
    event({ kind: "tool_use", tool_use_id: "t", tool_name: "Read", tool_input: {} });
    event({ kind: "usage_delta", input_tokens: 300000 });
    event({ kind: "assistant_text", text: reply });
    if (!omit) event({ kind: "usage_delta", input_tokens: n - 500, cache_read_tokens: 480, cache_creation_tokens: 20, cache_ttl_minutes: minutes });
    event({ kind: "result", subtype: "success", usage: { input_tokens: 600000, output_tokens: 100 } });
  };
  return { office, lead, event, ask, state: () => state, draft: () => shortDraft(office, state, "ja") };
}

it("同じ仕事の最新の入力を使う。使用量の合計や一時的な最大値では勧めない", () => {
  const f = fixture();
  f.ask("依頼", "返事", 199999);
  expect(f.state().usage.inputTokens).toBe(600000);
  expect(f.draft()).toBeNull();
  f.ask("続き", "回答");
  expect(f.draft()).toMatchObject({ tokens: 200000, count: 2 });
  expect(f.state().usage.inputTokens).toBe(1200000);
  f.ask("最後", "もう一度", 190000);
  expect(f.draft()).toBeNull();
  expect(lastMessageInput({ kind: "usage_delta", output_tokens: 999999 })).toBeUndefined();
  expect(lastMessageInput({ kind: "usage_delta", input_tokens: -1, cache_read_tokens: 300000 })).toBeUndefined();
  expect(validSample({ tokens: 200000, turns: [null] })).toBe(false);
});

it("最後の返事に使用量がなければ途中の数字だけで引き継ぎを勧めない", () => {
  const f = fixture();
  f.ask("最初の指示", "以前の返事");
  expect(f.draft()).not.toBeNull();
  f.ask("次の指示", "最後の返事", 200000, false, true);
  expect(f.draft()).toBeNull();
  expect(f.state().staff[f.lead.id].context).toBeUndefined();
});

it("3往復に絞り、履歴を残したまま別の会話を開く。AI への送信や接続の引継ぎはしない", () => {
  const f = fixture();
  f.ask("古い依頼", "古い返事");
  for (const key of ["甲", "乙", "丙"]) f.ask(key + "依頼" + "あ".repeat(440), key + "返事\u200b" + "き".repeat(900));
  const original = JSON.stringify(f.state());
  const draft = f.draft()!;
  expect(draft.count).toBe(3);
  expect(draft.draft).toMatch(/甲依頼.*…/);
  expect(draft.draft).toContain("丙返事");
  expect(draft.draft).not.toMatch(/古い|\u200b/);
  expect(draft.draft.length).toBeLessThanOrEqual(4000);
  const restored = repairRun(JSON.parse(original), f.office)!;
  expect(shortDraft(f.office, restored, "ja")).toEqual(draft);
  const fork = shortConversation(f.office, restored, draft.replyId, "fork", 90, "ja", [f.office])!;
  expect(fork.state.log).toHaveLength(1);
  expect(fork.state.log[0].handoffDraft).toBe(draft.draft);
  expect(fork.office.autoLevel).toBe("ask");
  expect(fork.state.busy).toBe(false);
  expect(JSON.stringify(fork)).not.toMatch(/original-session|古い/);
  expect(JSON.stringify(f.state())).toBe(original);
  expect(shortConversation(f.office, restored, "wrong", "fork", 90, "ja", [f.office])).toBeNull();
});

it("仕事・接続・フォルダを変えたら前の抜粋を流用しない。添付を伴う指示も対象外", () => {
  const f = fixture();
  f.ask("過去の案件", "終了。[[完了]]");
  f.ask("次の案件", "返事");
  expect(f.draft()?.draft).not.toContain("過去の案件");
  const stopped = step(f.state(), f.office, { t: "suspend", at: 400 }).run;
  expect(shortDraft(f.office, stopped, "ja")).not.toBeNull();
  expect(shortDraft(f.office, freshSession(f.office, stopped), "ja")).toBeNull();
  expect(shortDraft(f.office, relocatedRun(stopped), "ja")).toBeNull();
  expect(shortDraft({ ...f.office, workspace: "D:/new" }, stopped, "ja")).toBeNull();
  f.event({ kind: "cli_session_id", cli_session_id: "new" });
  expect(f.draft()).toBeNull();
  f.ask("添付", "役に立つ", 220000, true);
  expect(f.draft()).toBeNull();
});

it("同じ番号の重複と別の AI では開かない", () => {
  const f = fixture();
  f.ask("指示", "回答");
  const state = f.state();
  expect(shortDraft(f.office, { ...state, log: [state.log[0], ...state.log] }, "ja")).toBeNull();
  f.lead.provider = "codex";
  expect(f.draft()).toBeNull();
});

it("最後の返事だけが大きいときに案内し、相談を含む合計は使用量に残す", () => {
  const delta = { kind: "usage_delta" as const, input_tokens: 480000, cache_read_tokens: 20000 };
  expect(lastMessageInput({ ...delta, iteration_input_tokens: 175000 })).toBe(175000);
  for (const n of [-1, 0, 1.5, NaN, Infinity]) {
    expect(lastMessageInput({ ...delta, iteration_input_tokens: n })).toBeUndefined();
  }
  expect(lastMessageInput(delta)).toBe(500000);
});

it("再利用期限は直近の指示から測る。通知がない回や短い回に以前の期限を使わない", () => {
  const f = fixture();
  for (const minutes of [5, 60]) {
    f.ask("依頼", "返事", 200000, false, false, minutes);
    const state = f.state();
    const end = state.log.at(-2)!.at + minutes * 60000;
    const window = { start: end - 120000, end, received: state.log.at(-1)!.at };
    expect(handoffWindow(f.office, state)).toEqual(window);
    expect(handoffWindow(f.office, repairRun(JSON.parse(JSON.stringify(state)), f.office)!)).toEqual(window);
    expect(handoffWindow(f.office, { ...state, usage: { ...state.usage, budgetStopped: true } })).toBeUndefined();
    expect(handoffWindow(f.office, { ...state, log: state.log.map((m) => ({ ...m, at: 0 })) })).toBeUndefined();
    expect(handoffWindow(f.office, { ...state, log: state.log.map((m) => m === state.log.at(-1) ? { ...m, at: end } : m) })).toBeUndefined();
  }
  for (const minutes of [undefined, -5, 0, 1, 10, 300, NaN]) {
    f.ask("新しい依頼", "回答", 200000, false, false, minutes);
    expect(handoffWindow(f.office, f.state())).toBeUndefined();
    expect(f.draft()).not.toBeNull();
  }
  f.ask("短い", "回答", 199999, false, false, 60);
  expect(handoffWindow(f.office, f.state())).toBeUndefined();
  f.ask("/ComPACT ", "回答", 200000, false, false, 60);
  expect(handoffWindow(f.office, f.state())).toBeUndefined();
  f.ask("添付", "返事", 200000, true, false, 5);
  expect(handoffWindow(f.office, f.state())).toBeUndefined();
});
