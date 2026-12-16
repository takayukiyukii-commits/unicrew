import { beforeEach, expect, it, vi } from "vitest";
import { estimateCost, parsePrices, parseRate, PRICE_KEY, showUsd, updateRate, usageDays } from "./pricing";
import { emptyRun, step } from "./engine";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { readHistory, usageDetail, type UsageRow } from "./usage";

const now = new Date(2026, 11, 14, 0, 30).getTime();
const sample: UsageRow = { at: now, input: 100, output: 10, usd: null, provider: "codex", cache: { read: 40, write: 0 } };
const prices = { codex: { input: 2, output: 5, read: 1 } };
beforeEach(() => localStorage.clear());

it("Codex の再利用分は入力の内数。担当の設定が変わっても過去の記録は変わらない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "codex";
  const initial = step(emptyRun(office), office, { t: "boss", text: "集計", at: now - 1 }).run;
  const ev = { kind: "result", subtype: "success", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } } as const;
  lead.provider = "claude";
  const limited = step(initial, office, { t: "agent", staffId: lead.id, at: now,
    ev: { kind: "rate_limit", window: "seven_day", resets_at: now / 1000 + 60, utilization: 0.7 } }).run;
  expect(limited.limits ?? []).toHaveLength(0);
  const run = step(limited, office, { t: "agent", staffId: lead.id, at: now, ev }).run;
  const back = repairRun(JSON.parse(JSON.stringify(run)), office)!;
  expect(back.history).toEqual([sample]);
  expect(estimateCost(back.history![0], prices)).toBeCloseTo(0.00021, 9);
});

it.each(["qwen", "gemini"] as const)("%s は今回の再利用分と途中の表示を二重に数えない", (provider) => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1, provider });
  const lead = office.staff.find((s) => s.lead)!;
  const initial = step(emptyRun(office), office, { t: "boss", text: "集計", at: now - 2 }).run;
  const live = step(initial, office, { t: "agent", staffId: lead.id, at: now - 1,
    ev: { kind: "usage_delta", input_tokens: 70, output_tokens: 4 } }).run;
  const usage = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 };
  const run = step(live, office, { t: "agent", staffId: lead.id, at: now,
    ev: { kind: "result", subtype: "success", usage } }).run;
  expect(run.usage).toMatchObject({ inputTokens: 100, outputTokens: 10 });
  const row = repairRun(JSON.parse(JSON.stringify(run)), office)!.history![0];
  expect(row).toEqual({ ...sample, provider });
  const rates = { [provider]: prices.codex };
  expect(parsePrices(JSON.stringify(rates))).toEqual(rates);
  expect(estimateCost(row, prices)).toBeNull();
  expect(estimateCost(row, rates)).toBeCloseTo(0.00021, 9);
  for (const cached_input_tokens of [null, 101, undefined, -1, 0.75]) {
    expect(usageDetail(lead, { ...usage, cached_input_tokens }, 100, 10).cache).toBeUndefined();
  }
});

it.each(["ja", "en"] as const)("Gemini が最後に止まると途中の指示を実行せず、使用量と理由を残す（%s）", (lang) => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1, provider: "gemini" });
  const lead = office.staff.find((s) => s.lead)!;
  const initial = step(emptyRun(office), office, { t: "boss", text: "集計", at: now - 2 }, lang).run;
  const live = step(initial, office, { t: "agent", staffId: lead.id, at: now - 1,
    ev: { kind: "assistant_text", text: "途中の回答" } }, lang).run;
  const { run, effects } = step(live, office, { t: "agent", staffId: lead.id, at: now,
    ev: { kind: "result", subtype: "gemini_run_error", usage: { input_tokens: 80, output_tokens: 7 } } }, lang);
  expect(run.history).toEqual([{ provider: "gemini", input: 80, output: 7, at: now, usd: null }]);
  expect(run.log.at(-1)?.text).toContain(lang === "ja" ? "利用上限" : "usage limits");
  expect(run.log.some((entry) => entry.text.includes("途中の回答"))).toBe(false);
  expect(effects.some((e) => e.t === "attention")).toBe(true);
  expect(run.busy).toBe(false);
});

it("Cursor の合計は再利用と保存を含む。内訳が確かな分だけ設定した単価で見積もる", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1, provider: "cursor" });
  const lead = office.staff.find((s) => s.lead)!;
  const initial = step(emptyRun(office), office, { t: "boss", text: "集計", at: now - 1 }).run;
  const usage = { input_tokens: 100, cached_input_tokens: 60, cache_write_tokens: 10, output_tokens: 8 };
  const ev = { kind: "result", subtype: "success", usage } as const;
  const run = step(initial, office, { t: "agent", staffId: lead.id, at: now, ev }).run;
  const row = repairRun(JSON.parse(JSON.stringify(run)), office)!.history![0];
  expect(row).toEqual({ at: now, input: 100, output: 8, cache: { read: 60, write: 10 }, provider: "cursor", usd: null });
  expect(run.usage).toMatchObject({ inputTokens: 100, outputTokens: 8 });
  const rates = { input: 2, output: 5, read: 1, write: 3 };
  expect(estimateCost(row, prices)).toBeNull();
  expect(estimateCost(row, { cursor: rates })).toBeCloseTo(0.00019, 10);
  expect(estimateCost(row, { cursor: prices.codex })).toBeNull();
  expect(parsePrices(JSON.stringify({ ...prices, cursor: rates }))).toEqual({ ...prices, cursor: rates });
  for (const n of [undefined, null, -1, "10", 41]) {
    expect(usageDetail(lead, { ...usage, cache_write_tokens: n }, 100, 8).cache).toBeUndefined();
  }
  expect(usageDetail(lead, { ...usage, cached_input_tokens: undefined }, 100, 8).cache).toBeUndefined();
  expect(usageDetail(lead, usage, 101, 8).cache).toBeUndefined();
});

it("Claude の普通の入力、出力、保存、再利用の単価を分ける。内訳が足りないときは不明", () => {
  const raw = { input_tokens: 10, cache_creation_input_tokens: 30, cache_read_input_tokens: 60, output_tokens: 10 };
  const who = { provider: "claude", model: "opus" } as const;
  const row = { ...sample, ...usageDetail(who, raw, 100, 10) };
  const rates = { input: 2, output: 8, write: 3, read: 1 };
  expect(estimateCost(row, { "claude.opus": rates })).toBe(0.00025);
  expect(estimateCost(row, { "claude.sonnet": rates })).toBeNull();
  expect(estimateCost(row, { "claude.opus": { ...rates, write: undefined } })).toBeNull();
  expect(estimateCost(row, { "claude.opus": { ...rates, write: 0 } })).toBe(0.00016);
  expect(usageDetail(who, raw, 120, 10).cache).toBeUndefined();
  const partial = { input_tokens: 10, output_tokens: 1 };
  expect(usageDetail(who, partial, 10, 1).cache).toBeUndefined();
  expect(usageDetail(who, { ...partial, cache_read_input_tokens: null, cache_creation_input_tokens: 0 }, 10, 1).cache).toBeUndefined();
  expect(usageDetail(who, { ...partial, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 10, 1).cache).toEqual({ read: 0, write: 0 });
  expect(usageDetail({ ...who, provider: "codex" }, { input_tokens: 100, output_tokens: 10 }, 100, 10).cache).toBeUndefined();
});

it("日付は端末基準。費用が既にある行は見積もらず、価格不明・0ドル・旧記録を区別", () => {
  const prior = now - 3600000;
  const rows = readHistory([sample, { ...sample, usd: 0 }, { ...sample, at: prior, usd: 0.02 },
    { ...sample, cache: undefined }, { ...sample, at: now + 1 }, { ...sample, at: now - 86400000 },
    { ...sample, provider: "constructor", model: "opus", cache: { read: 500, write: 1 } }]);
  const daily = usageDays(rows, now, 1, prices);
  expect(daily).toHaveLength(3);
  expect(daily[0]).toMatchObject({ provider: undefined, unknown: 1, estimated: null, reported: null });
  expect(daily[1]).toEqual({ day: "2026-12-14", provider: "codex", input: 300, output: 30, reported: 0, estimated: 0.00021, unknown: 1 });
  expect(daily[2]).toMatchObject({ day: "2026-12-13", provider: "codex", reported: 0.02, estimated: null });
  expect(showUsd(0)).toBe("$0.00");
  expect(showUsd(0.0000003)).toBe("< $0.000001");
});

it("値のない欄とゼロを区別し、無効な数や知らない項目は保存しない", async () => {
  for (const value of ["-1", "1e2", "0.0000001", "1000001", "NaN", "Infinity", "円", "1,234"]) expect(parseRate(value)).toBe(false);
  expect(parseRate(".125")).toBe(0.125);
  expect(parseRate("0")).toBe(0);
  expect(parseRate(" ")).toBeNull();
  for (const raw of ["{}", "null", "[]", '{"codex":{"bad":1}}', '{"codex":{"read":-3}}', '{"__proto__":{}}']) {
    if (raw === "{}") expect(parsePrices(raw)).toEqual({});
    else expect(parsePrices(raw)).toBeNull();
  }
  expect(await updateRate("codex", "input", undefined, "-2")).toBe("invalid");
  expect(localStorage.getItem(PRICE_KEY)).toBeNull();
});

it("同じ欄の別窓での変更を守り、別の欄の入力と合流する。保存失敗や壊れた記録は上書きしない", async () => {
  expect(await updateRate("codex", "output", undefined, "1")).toBe("saved");
  expect(await updateRate("codex", "output", undefined, "2")).toBe("changed");
  expect(await updateRate("codex", "input", undefined, "0")).toBe("saved");
  expect(parsePrices(localStorage.getItem(PRICE_KEY))).toEqual({ codex: { output: 1, input: 0 } });
  expect(await updateRate("codex", "input", 0, "")).toBe("saved");
  expect(await updateRate("codex", "output", 1, "")).toBe("saved");
  expect(localStorage.getItem(PRICE_KEY)).toBeNull();
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("容量不足"); });
  try { await expect(updateRate("codex", "input", undefined, "1")).rejects.toThrow("容量不足"); }
  finally { set.mockRestore(); }
  localStorage.setItem(PRICE_KEY, "bad");
  expect(await updateRate("codex", "input", undefined, "1")).toBe("changed");
  expect(localStorage.getItem(PRICE_KEY)).toBe("bad");
});
