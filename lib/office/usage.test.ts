// @vitest-environment node
import { expect, it } from "vitest";
import { usageDays, usageSummary } from "./pricing";
import { totalTokens } from "./token-budget";
import { emptyRun, step } from "./engine";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { appendUsage, readHistory, readLimits, recentUsage, usageDetail } from "./usage";
import type { OfficeAgentEvent } from "./types";

it("接続先から選んだ Claude だけを集計し、不明なモデルに以前の単価を使わない", () => {
  for (const model of ["live:opus", "live:sonnet", "live:haiku", "live:default", "live:fable"] as const) {
    const detail = usageDetail({ provider: "claude", model: "haiku", modelChoice: { model } }, {}, 1, 1);
    expect(detail.model).toBe(["live:default", "live:fable"].includes(model) ? undefined : model.slice(5));
  }
});

it("途中の数字と最終集計を重複させず、期間と費用を再読込できる", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  let run = step(emptyRun(office), office, { t: "boss", text: "開始", at: 1 }).run;
  function receive(ev: OfficeAgentEvent) {
    run = step(run, office, { t: "agent", staffId: lead.id, ev, at: 1000 }).run;
  }
  receive({ kind: "rate_limit", window: "seven_day", utilization: 0.37, resets_at: 2000 });
  receive({ kind: "usage_delta", input_tokens: 4, output_tokens: 2 });
  const result = { kind: "result", subtype: "success", usage: { input_tokens: 5, cache_read_input_tokens: 6, output_tokens: 7 }, cost_usd: 0.03 } as const;
  receive(result);
  receive(result);
  const back = repairRun(JSON.parse(JSON.stringify(run)), office)!;
  expect(back.limits).toEqual([{ window: "seven_day", utilization: 0.37, at: 1000, resetsAt: 2000000 }]);
  expect(back.usage).toMatchObject({ inputTokens: 11, outputTokens: 7 });
  expect(recentUsage(back.history, 2000, 1)).toEqual({ input: 11, output: 7, usd: 0.03 });
  expect(recentUsage(back.history, 86401000, 1)).toEqual({ input: 0, output: 0, usd: null });
  expect(recentUsage(back.history, 86401000, 7).input).toBe(11);
});

it("同じ AI の別の接続と既定の利用枠を独立して保存し、切り替え前の返事は採用しない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find(s => s.lead)!;
  const a = "a".repeat(64), b = "b".repeat(64);
  lead.provider = "codex";
  lead.cliProfile = a;
  const run = step(emptyRun(office), office, { t: "boss", text: "開始", at: 1 }).run;
  const other = { source: "codex", window: "five_hour", at: 100, utilization: 0.2, resetsAt: 1000000 } as const;
  run.limits = [other, { ...other, cliProfile: b }];
  const ev = { kind: "rate_limit", source: "codex", observed_at: 300, window: "five_hour", utilization: 1, resets_at: 1000 } as const;
  const receive = () => step(run, office, { t: "agent", staffId: lead.id, ev, at: 400 }).run;
  const saved = repairRun(JSON.parse(JSON.stringify(receive())), office)!;
  const mine = { ...other, at: 300, cliProfile: a, utilization: 1 };
  expect(saved.limits).toEqual([...run.limits, mine]);
  expect(readLimits([mine, { ...mine, at: 200, utilization: 0 }, { ...other, cliProfile: "別の接続" }])).toEqual([mine]);
  lead.cliProfile = b;
  expect(receive().limits).toEqual(run.limits);
});

it("異常な枠や費用を0として扱わない。古い明細は追加時に除く", () => {
  expect(readLimits([null, { window: "seven_day", utilization: 99, resetsAt: 200, at: 1 }])).toEqual([]);
  const rows = readHistory([{}, null, { at: 1, input: 2, output: -8, usd: "0" }]);
  expect(rows).toEqual([{ at: 1, input: 2, output: 0, usd: null }]);
  expect(appendUsage(rows, 91 * 86400000, 1, 2, 0)).toHaveLength(1);
});

it("Codex と Claude の利用枠を別々に保存し、古い通知や別の AI の通知では上書きしない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "codex";
  const run = step(emptyRun(office), office, { t: "boss", text: "開始", at: 1 }).run;
  const sample = { at: 101, window: "five_hour", utilization: 0.3, resetsAt: 1000000 } as const;
  run.limits = [sample, { ...sample, window: "seven_day" }, { ...sample, window: "seven_day", source: "codex" }];
  const ev = { kind: "rate_limit", source: "codex", observed_at: 300, window: "five_hour", utilization: 1, resets_at: 1000 } as const;
  const updated = step(run, office, { t: "agent", staffId: lead.id, ev, at: 400 }).run;
  expect(updated.limits).toEqual([...run.limits, { ...sample, at: 300, source: "codex", utilization: 1 }]);
  const back = repairRun(JSON.parse(JSON.stringify(updated)), office)!;
  expect(back.limits).toEqual(updated.limits);
  for (const invalid of [{ ...ev, source: undefined }, { ...ev, observed_at: undefined }, { ...ev, observed_at: 200 },
    { ...ev, observed_at: 501 }, { ...ev, resets_at: 0 }, { ...ev, resets_at: 90000 }]) {
    expect(step(back, office, { t: "agent", staffId: lead.id, at: 500, ev: { ...invalid, utilization: 0 } }).run.limits).toEqual(updated.limits);
  }
  expect(readLimits([{ ...sample, source: "unknown" }, { ...sample, at: 0 }, { ...sample, at: sample.resetsAt }])).toEqual([]);
});

it("ACP の合計だけの通知は、各 AI・会話・期間と停止予算で1回だけ数え、内訳も単価も作らない", () => {
  for (const provider of ["goose", "opencode", "codex-acp", "qwen", "kimi", "kiro", "grok", "antigravity"] as const) {
    const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/test", now: 1, provider });
    const staffId = office.staff.find((s) => s.lead)!.id;
    for (const amount of [9999, 10000]) {
      let run = step(emptyRun(office), office, { t: "boss", text: "依頼", at: 2 }, "ja", 10000).run;
      const event = { kind: "result", subtype: "success", usage: { unsplit_tokens: amount } } as const;
      for (const at of [4, 5]) run = step(run, office, { t: "agent", staffId, ev: event, at }).run;
      const saved = repairRun(JSON.parse(JSON.stringify(run)), office)!;
      expect(totalTokens(saved.usage)).toBe(amount);
      expect(totalTokens(saved.staff[staffId])).toBe(amount);
      expect(!!saved.usage.budgetStopped).toBe(amount === 10000);
      expect(saved.history).toEqual([{ at: 4, provider, input: 0, output: 0, usd: null, unsplit: amount }]);
      expect(recentUsage(saved.history, 8, 1)).toEqual({ input: 0, output: 0, usd: null, unsplit: amount });
      const rows = appendUsage(saved.history, 6, 10, 5, 0.125, { provider });
      const prices = { codex: { input: 2, output: 3 } };
      const summary = { input: 10, output: 5, unsplit: amount, reported: 0.125, estimated: null, unknown: 1 };
      expect(usageDays(rows, 8, 1, prices)[0]).toMatchObject(summary);
      expect(usageSummary(rows, 8, 1, prices, provider).total).toEqual(summary);
      expect(recentUsage(rows, 91 * 86400000, 90)).toEqual({ input: 0, output: 0, usd: null });
    }
  }
});

it("合計を入出力の明細と重複して数えず、数値のない古い記録や別方式の AI に適用しない", () => {
  for (const provider of ["claude", "goose"] as const) {
    const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/test", now: 1, provider });
    const staffId = office.staff.find((s) => s.lead)!.id;
    const start = step(emptyRun(office), office, { t: "boss", text: "依頼", at: 2 }, "ja", 10000).run;
    const progress = step(start, office, { t: "agent", staffId, at: 3,
      ev: { kind: "usage_delta", input_tokens: 10, output_tokens: 5 } }).run;
    const ev = { kind: "result", subtype: "success", usage: { unsplit_tokens: 12000 } } as const;
    const run = step(progress, office, { t: "agent", staffId, ev, at: 4 }).run;
    expect(totalTokens(run.usage)).toBe(15);
    expect(run.history?.[0]?.unsplit).toBeUndefined();
    if (provider === "claude") {
      const other = step(start, office, { t: "agent", staffId, ev, at: 4 }).run;
      expect(totalTokens(other.usage)).toBe(0);
    }
    for (const invalid of ["10000", 1.5, -1, false, 2 ** 56]) {
      const bad = JSON.parse(JSON.stringify(run));
      bad.usage.unsplitTokens = bad.staff[staffId].unsplitTokens = invalid;
      const saved = repairRun(bad, office)!;
      expect(totalTokens(saved.usage)).toBe(15);
      expect(totalTokens(saved.staff[staffId])).toBe(15);
    }
  }
  const good = { at: 1000, input: 0, output: 0, usd: 0.5, provider: "goose" };
  const records = readHistory([{ ...good, unsplit: "300" }, { ...good, unsplit: 300, input: 10 },
    { ...good, provider: "claude", unsplit: 300 }]);
  expect(records.map((r) => r.unsplit)).toEqual([undefined, undefined, undefined]);
});
