import { agentAddress } from "./agents";
import { beforeEach, expect, it } from "vitest";
import { emptyRun, reconcileRun, step } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeInput, OfficeRun } from "./types";
import { readResults, RESULT_LIMIT } from "./routine-history";
import { isRunCurrent, loadRun, saveRun, savedResults } from "./store";

const office = buildOffice({ template: OFFICE_TEMPLATES.find((v) => v.id === "site")!, name: "作業", workspace: "D:/sample", now: 1 });
const lead = office.staff.find((s) => s.lead)!.id;
const child = office.staff.find((s) => !s.lead)!;
const routine = { id: "daily", label: "朝の報告", manual: false };
const start: OfficeInput = { t: "boss", text: "報告して", at: 10, routine };
const reply = (text: string, at: number, staffId = lead): OfficeInput[] => [
  { t: "agent", staffId, at, ev: { kind: "assistant_text", text } },
  { t: "agent", staffId, at: at + 1, ev: { kind: "result", subtype: "success" } },
];
const drive = (run: OfficeRun, ...inputs: OfficeInput[]) => inputs.reduce((r, i) => step(r, office, i).run, run);
const state = (run: OfficeRun) => run.routineResults![0].state;
beforeEach(() => localStorage.clear());

it("送っただけの時、返信、合図での完了、エラー、停止を区別する", () => {
  const run = drive(emptyRun(office), start);
  expect(state(run)).toBe("running");
  expect(state(drive(run, ...reply("完了しました", 11)))).toBe("replied");
  expect(state(drive(run, ...reply("[[完了]]", 11)))).toBe("reported");
  expect(state(drive(run, ...reply("", 11)))).toBe("empty");
  expect(state(drive(run, { t: "agent", staffId: lead, at: 12, ev: { kind: "result", subtype: "error" } }))).toBe("failed");
  expect(state(drive(run, { t: "start_failed", staffId: lead, at: 13, message: "失敗" }))).toBe("failed");
  expect(state(drive(run, { t: "stop", at: 14 }))).toBe("stopped");
  expect(state(reconcileRun(run, office, { afterRestart: true }))).toBe("unknown");
});

it.each(["interrupted", "success"])("許可を断られて終わったら（%s）、断られたことを結果に残し、送り直せる失敗にする", (subtype) => {
  const run = drive(emptyRun(office), start, { t: "agent", staffId: lead, at: 11, ev: { kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "x" } } });
  const ended = drive(run, { t: "permission", askId: run.permissions[0].id, allow: false, at: 12 }, { t: "agent", staffId: lead, at: 13, ev: { kind: "result", subtype } });
  expect(state(ended)).toBe("failed");
  expect(ended.log.find((m) => m.id === ended.routineResults![0].messageId)?.text).toContain("許可が断られた");
});

it("担当の報告だけで完了にしない。質問への回答後も一つの記録", () => {
  const run = drive(emptyRun(office), start, ...reply("[[依頼:" + agentAddress(child) + "]]調査[[/依頼]]", 12));
  expect(run.awaiting).toEqual([child.id]);
  const reports = drive(run, ...reply("結果", 13, child.id));
  expect(state(reports)).toBe("running");
  const waiting = drive(reports, ...reply("[[質問]]次へ進めますか[[/質問]]", 16));
  expect(state(waiting)).toBe("waiting");
  expect(state(reconcileRun(waiting, office, { afterRestart: true }))).toBe("waiting");
  const cancelled = drive(waiting, { t: "stop", at: 18 });
  expect(state(cancelled)).toBe("stopped");
  expect(cancelled.log.some((m) => m.kind === "question" && !m.answered)).toBe(false);
  const done = drive(waiting, { t: "boss", text: "進める", at: 18 }, ...reply("報告です。[[完了]]", 20));
  expect(done.routineResults).toHaveLength(1);
  expect(state(done)).toBe("reported");
});

it("待ち列から次の指示が始まっても元の依頼の結果が残る。読むだけでは別窓の照合先を変えない", () => {
  const run = drive(emptyRun(office), start, { t: "boss", text: "次の仕事", at: 11 },
    ...reply("最初の結果[[完了]]", 14), ...reply("後の結果", 16));
  loadRun(office);
  expect(saveRun(run)).toBe(true);
  loadRun({ ...office, id: "other" });
  expect(savedResults(office.id)[0]).toMatchObject({ state: "reported", text: "最初の結果" });
  expect(isRunCurrent("other")).toBe(true);
  expect(JSON.stringify(run.routineResults)).not.toContain("最初の結果");
  loadRun(office);
  expect(saveRun({ ...run, log: [] })).toBe(true);
  expect(savedResults(office.id)[0].text).toBeUndefined();
});

it("別の窓で開いただけでは実行中の記録を変えず、他窓で完了後に古い変更を保存しない", () => {
  const live = drive(loadRun(office), start);
  expect(saveRun(live)).toBe(true);
  const other = loadRun(office);
  expect(state(other)).toBe("unknown");
  expect(saveRun(other)).toBe(true);
  expect(saveRun(drive(other, { t: "boss", text: "別の窓からの変更", at: 12 }))).toBe(false);
  expect(savedResults(office.id)[0].state).toBe("running");
  const done = drive(live, ...reply("できました[[完了]]", 14));
  localStorage.setItem("unicrew.projects.run.v1." + office.id, JSON.stringify(done));
  expect(saveRun(other, true)).toBe(false);
  expect(saveRun({ ...other, log: [] })).toBe(false);
  expect(savedResults(office.id)[0]).toMatchObject({ state: "reported", text: "できました" });
});

it("不正な行と上限を超えた古い行を除く", () => {
  let run = emptyRun(office);
  for (let i = 0; i <= RESULT_LIMIT; i++) {
    const at = 100 + i * 3;
    run = drive(run, { ...start, at }, ...reply("返事", at + 1));
  }
  const row = run.routineResults![0];
  expect(run.routineResults).toHaveLength(RESULT_LIMIT);
  expect(row.startedAt).toBe(100 + RESULT_LIMIT * 3);
  expect(readResults([null, { ...row, state: "ok" }, { ...row, updatedAt: -1 }, { ...row, manual: 1 }, row])).toEqual([row]);
});
