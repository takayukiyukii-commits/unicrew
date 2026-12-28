// @vitest-environment node
import { agentAddress } from "./agents";
import { describe, expect, it } from "vitest";
import { emptyRun, step } from "./engine";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { assignedWork } from "./assigned-work";
import { validBudget } from "./token-budget";
import type { OfficeAgentEvent, OfficeInput } from "./types";

function fixture(limit = 10000, scheduled = false) {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/sample", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  let run = emptyRun(office);
  let at = 2;
  const command = (input: OfficeInput, budget = limit) => {
    const result = step(run, office, input, "ja", budget);
    run = result.run;
    return result.effects;
  };
  const receive = (ev: OfficeAgentEvent, staffId = lead.id) => command({ t: "agent", staffId, ev, at: ++at });
  const boss = (text: string, budget = limit) => command({ t: "boss", text, at: ++at }, budget);
  command({ t: "boss", text: "始めてください", at: ++at,
    routine: scheduled ? { id: "workflow.1", manual: false, label: "試験" } : undefined });
  return { office, lead, receive, boss, state: () => run,
    reload: () => { run = repairRun(JSON.parse(JSON.stringify(run)), office)!; } };
}

const instruction = (o: ReturnType<typeof fixture>["office"]) => "ここまで確認しました。\n[[依頼:" + agentAddress(o.staff[1]) + "]]\n方針を。\n[[/依頼]]\n[[依頼:" + agentAddress(o.staff[2]) + "]]\n文を。\n[[/依頼]]";

describe("全員で使う仕事ごとのトークン予算", () => {
  it("Cursor が知らせた合計だけで予算を判定。再利用と保存の内訳は加算しない", () => {
    for (const output of [999, 1000]) {
      const office = buildOffice({ template: OFFICE_TEMPLATES[0], provider: "cursor", name: "集計", workspace: "D:/work", now: 1 });
      const staffId = office.staff.find((member) => member.lead)!.id;
      const initial = step(emptyRun(office), office, { t: "boss", text: "確認", at: 2 }, "ja", 10000).run;
      const usage = { input_tokens: 9000, output_tokens: output, cached_input_tokens: 1200, cache_write_tokens: 100 };
      const ev = { kind: "result", subtype: "success", usage } as const;
      const result = step(initial, office, { t: "agent", staffId, at: 3, ev });
      expect(!!result.run.usage.budgetStopped).toBe(output === 1000);
      expect(result.run.usage.inputTokens).toBe(9000);
      expect(result.run.usage.outputTokens).toBe(output);
      expect(result.run.history).toHaveLength(1);
      expect(result.run.history![0]).toMatchObject({ provider: "cursor", input: 9000, output });
    }
  });

  it("既定と不正な設定は制限なし。最初に決めた予算を途中で変えない", () => {
    for (const n of [0, -1, 1.1, Infinity, "10000", null, 9999]) expect(validBudget(n)).toBe(false);
    const f = fixture(0);
    f.boss("続き", 10000);
    expect(f.receive({ kind: "usage_delta", input_tokens: 30000 })).toEqual([]);
    expect(f.state().usage.tokenBudget).toBe(0);
    expect(f.state().busy).toBe(true);
  });

  it("最終結果で予算に達したら、追加指示や委任・完了を実行せず文章と履歴を残す", () => {
    const f = fixture(10000, true);
    f.receive({ kind: "usage_delta", input_tokens: 9999 });
    f.receive({ kind: "usage_delta", input_tokens: 9999 });
    f.receive({ kind: "tool_use", tool_name: "Write", tool_use_id: "file", tool_input: { file_path: "D:/sample/a.md" } });
    f.receive({ kind: "tool_result", tool_use_id: "file", is_error: false, content: "ok" });
    f.receive({ kind: "assistant_text", text: instruction(f.office) + "\n[[完了]]" });
    f.boss("返信の後に送る追加の仕事", 0);
    const effects = f.receive({ kind: "result", subtype: "success", usage: { input_tokens: 9999, output_tokens: 1 } });
    expect(effects).toEqual([{ t: "stop", staffId: f.lead.id }]);
    const run = f.state();
    expect(run.usage).toMatchObject({ tokenBudget: 10000, inputTokens: 9999, outputTokens: 1, budgetStopped: true });
    expect(run.staff[f.lead.id].status).toBe("idle");
    expect(run.busy).toBe(false);
    expect(run.usage.leadTurns).toBe(1);
    expect(run.staff[f.lead.id].turns).toBe(1);
    expect(run.deliveries[0].artifact.name).toBe("a.md");
    expect(run.log.some((m) => m.text.includes("ここまで確認"))).toBe(true);
    expect(run.log.some((m) => m.text.includes("送る追加の仕事"))).toBe(true);
    expect(run.pending).toEqual([]);
    expect(run.routineResults?.[0].state).toBe("stopped");
    expect(run.history).toHaveLength(1);
    expect(f.receive({ kind: "result", subtype: "success", usage: { input_tokens: 20000 } })).toEqual([]);
    expect(f.state().history).toHaveLength(1);
    f.reload();
    expect(f.state().usage.budgetStopped).toBe(true);
    f.boss("新しい仕事", 25000);
    expect(f.state().usage).toMatchObject({ tokenBudget: 25000, inputTokens: 0, outputTokens: 0 });
    expect(f.state().usage.budgetStopped).toBeUndefined();
    expect(f.state().history).toHaveLength(1);
  });

  it("独立した予約は新しい予算を使い、上限からの再開では残りの予算を引き継ぐ", () => {
    const f = fixture(0);
    f.receive({ kind: "assistant_text", text: "相談への返答です" });
    f.receive({ kind: "result", subtype: "success", usage: { input_tokens: 1234 } });
    const start = (id: string) => step(f.state(), f.office, { t: "boss", text: "確認", at: 30,
      routine: { id, manual: false, label: "計画" } }, "ja", 10000).run;
    expect(start("routine.1").usage).toMatchObject({ inputTokens: 0, tokenBudget: 10000 });
    expect(start("limit.1").usage).toMatchObject({ inputTokens: 1234, tokenBudget: 0 });
  });

  it("完了の合図を受けても、上限待ちからの続きでは予算を使い直さない", () => {
    const f = fixture();
    f.receive({ kind: "assistant_text", text: "ここまで完了。[[完了]]" });
    f.receive({ kind: "result", subtype: "success", usage: { input_tokens: 9000 } });
    expect(f.state().staff[f.lead.id].status).toBe("done");
    const resumed = step(f.state(), f.office, { t: "boss", text: "残りを確認", at: 20,
      routine: { id: "limit.123", manual: false, label: "続き" } }, "ja", 25000).run;
    expect(resumed.usage).toMatchObject({ inputTokens: 9000, tokenBudget: 10000 });
    const stopped = step(resumed, f.office, { t: "agent", staffId: f.lead.id, at: 21,
      ev: { kind: "usage_delta", input_tokens: 1000 } });
    expect(stopped.budgetStop).toBe(true);
    expect(stopped.run.routineResults?.[0].state).toBe("stopped");
  });

  it("担当の失敗と予算到達が重なっても、両方を記録して依頼を続けない", () => {
    const f = fixture();
    f.receive({ kind: "assistant_text", text: instruction(f.office) });
    f.receive({ kind: "result", subtype: "success" });
    const member = f.office.staff.find((s) => s.taskKind === "デザイン設計")!;
    const effects = f.receive({ kind: "result", subtype: "error_final", usage: { input_tokens: 10000 } }, member.id);
    expect(effects.some((effect) => effect.t === "send")).toBe(false);
    f.reload();
    const list = assignedWork(f.office, f.state());
    expect(list).toHaveLength(2);
    expect(list.every((row) => row.failed && row.lines.at(-1)?.text.includes("予算"))).toBe(true);
    expect(list.find((row) => row.member.id === member.id)?.lines.at(-1)?.text).toContain("error_final");
  });

  it("担当者の速報を合算し、作業中の仲間と確認待ちを止める。速報を重複計上しない", () => {
    const f = fixture();
    f.receive({ kind: "assistant_text", text: instruction(f.office) });
    f.receive({ kind: "result", subtype: "success", usage: { input_tokens: 2000 } });
    const [a, b] = f.state().awaiting;
    expect(f.state().awaiting).toHaveLength(2);
    f.receive({ kind: "usage_delta", input_tokens: 3000, cache_read_tokens: 1000 }, a);
    f.receive({ kind: "permission_request", request_id: "q", tool_name: "Read", input: {} }, a);
    f.receive({ kind: "usage_delta", input_tokens: 3999 }, b);
    expect(f.state().busy).toBe(true);
    const effects = f.receive({ kind: "usage_delta", input_tokens: 4000, output_tokens: 20 }, b);
    expect(effects.filter((e) => e.t === "send")).toHaveLength(0);
    for (const id of [a, b]) expect(effects).toContainEqual({ t: "stop", staffId: id });
    expect(f.state().permissions).toEqual([]);
    expect(f.state().awaiting).toEqual([]);
    expect(f.state().usage.budgetStopped).toBe(true);
    expect(f.state().history?.reduce((n, h) => n + h.input + h.output, 0)).toBe(10020);
    expect(f.state().log.at(-1)?.text).toContain("10,020");
  });
});
