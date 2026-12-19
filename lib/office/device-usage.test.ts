import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usageSummary } from "./pricing";
import { isRunCurrent, loadRun, needsRecoverySave, PROJECTS_KEY, readDeviceUsage, saveOffices, saveRun } from "./store";
import { step } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

const now = 1797192000000;
const day = 86400000;
const first = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 }), id: "a" };
const next = { ...first, id: "b", legacy: true };
const office = "unicrew.offices.v1";
const old = "unicrew.office.run.v1.";
const current = "unicrew.projects.run.v1.";
const sample = { input: 2, output: 3, provider: "cursor", at: now, cache: { read: 1, write: 0 }, usd: null };
function record(id: string, history: unknown[]) {
  return JSON.stringify({ officeId: id, log: [{ text: "引用しない" }], staff: {}, history });
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it.each(["stop","suspend","error","restart","result"] as const)("途中の使用量は %s と再起動をまたいでも1回だけ明細に残る", (end) => {
  const at = Date.now();
  expect(saveOffices([first])).toBe(true);
  const staffId = first.staff.find(s=>s.lead)!.id;
  let run=step(loadRun(first),first,{t:"boss",text:"この文を明細には含めない",at}).run;
  run=step(run,first,{t:"agent",staffId,at,ev:{kind:"usage_delta",input_tokens:1600,output_tokens:120}}).run;
  if (end === "stop" || end === "suspend") run=step(run,first,{t:end,at}).run;
  else if (end === "error") run=step(run,first,{t:"agent",staffId,at,ev:{kind:"error",message:"通信失敗"}}).run;
  else if (end === "result") run=step(run,first,{t:"agent",staffId,at,ev:{kind:"result",subtype:"success"}}).run;
  expect(saveRun(run)).toBe(true);
  for (let i=0;i<2;i++) {
    const restored=loadRun(first);
    if (needsRecoverySave(restored)) expect(saveRun(restored,true)).toBe(true);
    expect(saveRun(step(restored, first, {t:"stop",at:at+1}).run)).toBe(true);
    const snapshot=readDeviceUsage()!;
    expect(snapshot.incomplete).toBe(false);
    expect(snapshot.rows).toMatchObject([{input:1600,output:120,usd:null}]);
    expect(JSON.stringify(snapshot)).not.toContain("この文");
  }
});

it("引き継いだ会話の使用量を一度だけ読む。非表示の控え、削除済みの会話と本文は含めない", () => {
  localStorage.setItem(office, JSON.stringify([first, next, { ...first, id: "removed" }]));
  localStorage.setItem(old + "removed", record("removed", [sample]));
  localStorage.setItem(old + first.id, record(first.id, [{ ...sample, input: 10 }]));
  localStorage.setItem(old + next.id, record(next.id, [sample]));
  expect(readDeviceUsage()?.rows.map((r) => r.input)).toEqual([10, 2, 2]);
  localStorage.setItem(PROJECTS_KEY, JSON.stringify([{ conversations: [first, next] }]));
  localStorage.setItem(current + first.id, record(first.id, [{ ...sample, input: 7 }]));
  loadRun(first);
  expect(isRunCurrent(first.id)).toBe(true);
  const prior = JSON.stringify(localStorage);
  const snapshot = readDeviceUsage()!;
  expect(snapshot.incomplete).toBe(false);
  expect(snapshot.rows.map((r) => r.input)).toEqual([7, 2]);
  expect(JSON.stringify(snapshot)).not.toContain("引用しない");
  expect(isRunCurrent(first.id)).toBe(true);
  expect(JSON.stringify(localStorage)).toBe(prior);
  localStorage.setItem(PROJECTS_KEY, "[]");
  expect(readDeviceUsage()?.rows).toEqual([]);
});

it("記録が重複したり壊れたりしていても元の内容を残す。読めない記録は0と区別する", () => {
  localStorage.setItem(PROJECTS_KEY, JSON.stringify([{ conversations: [first, next, first] }, null]));
  localStorage.setItem(current + first.id, record(first.id, [null, sample, { ...sample, output: -5 }]));
  localStorage.setItem(current + next.id, "{");
  localStorage.setItem(old + next.id, record(next.id, [sample]));
  const prior = JSON.stringify(localStorage);
  expect(readDeviceUsage()).toMatchObject({ incomplete: true, rows: [sample] });
  expect(JSON.stringify(localStorage)).toBe(prior);
  localStorage.setItem(current + next.id, record(first.id, [sample]));
  expect(readDeviceUsage()?.rows).toHaveLength(1);
  localStorage.setItem(PROJECTS_KEY, "null");
  expect(readDeviceUsage()).toBeNull();
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("保存先を開けない"); });
  expect(readDeviceUsage()).toBeNull();
});

it("期間内の費用を報告、見積もり、価格不明に分け、短い期間に履歴がなくても選んだ AI を保つ", () => {
  const rows = [{ ...sample, provider: "cursor" as const }, { ...sample, provider: undefined, at: now - day },
    { ...sample, provider: "codex" as const, at: now - 2 * day, usd: 0.2 },
    { ...sample, provider: "claude" as const, at: now - 90 * day }, { ...sample, provider: undefined, at: now + 1 }];
  const rates = { cursor: { input: 2, read: 1, output: 3 } };
  expect(usageSummary(rows, now, 7, rates)).toEqual({
    providers: ["codex", "cursor", "unknown"], selected: "",
    total: { input: 6, output: 9, reported: 0.2, estimated: 0.000012, unknown: 1 },
  });
  expect(usageSummary([rows[0]], now, 7, rates, "codex")).toMatchObject({
    providers: ["codex", "cursor"], selected: "codex", total: null,
  });
  expect(usageSummary(rows, now, 1, rates, "codex")).toMatchObject({ selected: "codex", total: null });
  expect(usageSummary(rows, now, 1, rates).total).toMatchObject({ reported: null, estimated: 0.000012, unknown: 0 });
  expect(usageSummary(rows, now, 7, {}, "unknown").total).toMatchObject({ reported: null, estimated: null, unknown: 1 });
});
