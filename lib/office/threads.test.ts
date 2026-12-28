// @vitest-environment node
import { agentAddress, agentName } from "./agents";
import { describe, expect, it } from "vitest";
import { emptyRun, MAX_THREAD_LINES, MAX_THREAD_TEXT, step } from "./engine";
import { assignedWork, memberAt, requestSender } from "./assigned-work";
import { repairRun, withOneLead } from "./store";
import { isStaffIdle, IDLE_STOP_MS } from "./runner";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeAgentEvent, OfficeRun } from "./types";

function office(): Office {
  return buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 });
}

function drive(o: Office, run: OfficeRun, inputs: Parameters<typeof step>[2][]): OfficeRun {
  for (const i of inputs) run = step(run, o, i, "ja").run;
  return run;
}

const say = (staffId: string, text: string, at: number) => [
  { t: "agent" as const, staffId, ev: { kind: "assistant_text", text } as OfficeAgentEvent, at },
  { t: "agent" as const, staffId, ev: { kind: "result", subtype: "success" } as OfficeAgentEvent, at: at + 1 },
];

describe("社員ごとの会話（束ね役のチャット）", () => {
  it("渡された仕事・使った道具・返事が、その社員の会話に順に残る", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const ogawa = o.staff.find((s) => s.taskKind === "デザイン設計")!;
    let run = emptyRun(o);
    run = drive(o, run, [
      { t: "boss", text: "サイトを作って", at: 2000 },
      ...say(lead.id, "頼みます。\n[[依頼:" + agentAddress(o.staff[1]) + "]]\n方針を design.md に。\n[[/依頼]]", 2100),
      { t: "agent", staffId: ogawa.id, ev: { kind: "tool_use", tool_use_id: "u1", tool_name: "Write", tool_input: { file_path: "design.md" } } as OfficeAgentEvent, at: 2200 },
      { t: "agent", staffId: ogawa.id, ev: { kind: "tool_result", tool_use_id: "u1", is_error: false, content: "" } as OfficeAgentEvent, at: 2201 },
      ...say(ogawa.id, "design.md に方針を書きました。", 2300),
    ]);
    const lines = run.threads?.[ogawa.id] ?? [];
    expect(lines.map((l) => l.role)).toEqual(["in", "tool", "out"]);
    expect(lines[0].text).toContain("design.md");
    expect(lines[2].text).toBe("design.md に方針を書きました。");
    // 取りまとめ役の会話は今までどおり log に残り、threads には入らない
    expect(run.threads?.[lead.id]).toBeUndefined();
  });

  it("右欄は依頼したときの名前を保ち、いまの取りまとめ役や別の会話で補わない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const before = agentName(o, lead);
    const worker = o.staff.find((s) => s.taskKind === "デザイン設計")!;
    let run = drive(o, emptyRun(o), [
      { t: "boss", text: "依頼", at: 1 }, ...say(lead.id, "[[依頼:" + agentAddress(o.staff[1]) + "]]確認を[[/依頼]]", 2),
    ]);
    const oldName = agentName(o, worker);
    lead.provider = "gemini";
    worker.provider = "codex";
    const saved = repairRun(JSON.parse(JSON.stringify(run)), o)!;
    const [row] = assignedWork(o, saved);
    expect(row.member.id).toBe(worker.id);
    expect(row.live).toBe(true);
    expect(memberAt(row.request, agentName(o, worker))).toBe(oldName);
    expect(memberAt(undefined, agentName(o, worker))).toBe("Codex");
    const failed = drive(o, run, [{ t: "agent", staffId: worker.id, at: 5, ev: { kind: "error", message: "停止" } }]);
    expect(assignedWork(o, failed)[0].failed).toBe(true);
    expect(requestSender(row.request!)).toBe(before);
    expect(requestSender({ ...row.request!, sender: undefined })).toBeNull();
    expect(requestSender({ ...row.request!, role: "direct" })).toBeNull();
    expect(assignedWork({ ...o, id: "別" }, run)).toEqual([]);
    expect(assignedWork({ ...o, staff: [lead] }, run)).toEqual([]);
    run = drive(o, run, [...say(worker.id, "結果", 10), ...say(lead.id, "完了。[[完了]]", 20),
      { t: "direct", staffId: worker.id, text: "今度は直接依頼", at: 30 }]);
    const current = assignedWork(o, run)[0];
    expect(current.request).toMatchObject({ role: "direct", text: "今度は直接依頼" });
    expect(current.lines.map((m) => m.role)).toEqual(["in", "out", "direct"]);
  });

  it("長すぎる返事は切り、行数にも上限がある", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const ogawa = o.staff.find((s) => s.taskKind === "デザイン設計")!;
    let run = emptyRun(o);
    run = drive(o, run, [{ t: "boss", text: "x", at: 1 }, ...say(lead.id, "[[依頼:" + agentAddress(o.staff[1]) + "]]\nやって\n[[/依頼]]", 2), ...say(ogawa.id, "あ".repeat(MAX_THREAD_TEXT + 50), 3)]);
    const out = run.threads![ogawa.id].find((l) => l.role === "out")!;
    expect(out.text.length).toBe(MAX_THREAD_TEXT + 1);
    const many = { ...run, threads: { [ogawa.id]: Array.from({ length: MAX_THREAD_LINES + 20 }, (_, i) => ({ id: `t${i}`, role: "out" as const, text: "x", at: i })) } };
    const back = repairRun(JSON.parse(JSON.stringify(many)), o)!;
    expect(back.threads![ogawa.id]).toHaveLength(MAX_THREAD_LINES);
  });

  it("保存から戻すとき、形の合わない行は捨てる。古い保存（threads 無し）でも読める", () => {
    const o = office();
    const run = emptyRun(o);
    const sid = o.staff[1].id;
    const saved = { ...run, threads: { [sid]: [{ id: "a", role: "out", text: "ok", at: 1 }, { id: "b", role: "hack", text: "x", at: 2 }, "壊れた行"] } };
    expect(repairRun(JSON.parse(JSON.stringify(saved)), o)!.threads![sid].map((l) => l.id)).toEqual(["a"]);
    const old = { ...run } as Partial<OfficeRun>;
    delete old.threads;
    expect(repairRun(JSON.parse(JSON.stringify(old)), o)!.threads).toEqual({});
  });

  it("名簿から消えた社員の会話は、名簿を合わせたときと読み戻すときに捨てる", () => {
    const o = office();
    const gone = o.staff[1];
    const kept = o.staff[2];
    const run = { ...emptyRun(o), threads: { [gone.id]: [{ id: "a", role: "out" as const, text: "x", at: 1 }], [kept.id]: [{ id: "b", role: "out" as const, text: "y", at: 2 }] } };
    const smaller: Office = { ...o, staff: o.staff.filter((s) => s.id !== gone.id) };
    const synced = step(run, smaller, { t: "sync", at: 3 }, "ja").run;
    expect(Object.keys(synced.threads ?? {})).toEqual([kept.id]);
    expect(Object.keys(repairRun(JSON.parse(JSON.stringify(run)), smaller)!.threads!)).toEqual([kept.id]);
  });

  it("同じ失敗の知らせが続けて来ても、会話には1行だけ残す", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const ogawa = o.staff.find((s) => s.taskKind === "デザイン設計")!;
    let run = emptyRun(o);
    const err = { t: "agent" as const, staffId: ogawa.id, ev: { kind: "error", message: "Error: connection failed" } as OfficeAgentEvent, at: 10 };
    run = drive(o, run, [{ t: "boss", text: "x", at: 1 }, ...say(lead.id, "[[依頼:" + agentAddress(o.staff[1]) + "]]\nやって\n[[/依頼]]", 2), err, { ...err, at: 11 }]);
    expect(run.threads![ogawa.id].filter((l) => l.role === "system")).toHaveLength(1);
  });
});

describe("手の空いた社員の AI を止める", () => {
  it("作業中・確認待ち・許可待ちの社員は止めない", () => {
    const o = office();
    const sid = o.staff[1].id;
    const run = emptyRun(o);
    expect(isStaffIdle(run, sid)).toBe(true);
    expect(isStaffIdle({ ...run, staff: { ...run.staff, [sid]: { ...run.staff[sid], status: "working" } } }, sid)).toBe(false);
    expect(isStaffIdle({ ...run, staff: { ...run.staff, [sid]: { ...run.staff[sid], status: "waiting" } } }, sid)).toBe(false);
    expect(isStaffIdle({ ...run, permissions: [{ id: "p", staffId: sid, requestId: "r", toolName: "Bash", text: "", at: 1 }] }, sid)).toBe(false);
  });

  it("止めるまでの時間は2分", () => {
    expect(IDLE_STOP_MS).toBe(120_000);
  });
});

describe("取りまとめ役をちょうど1人にそろえる", () => {
  it("印の無い会社は名簿の先頭、2人以上なら先の人だけ。そろっていれば同じものを返す", () => {
    const o = office();
    const none: Office = { ...o, staff: o.staff.map((s) => ({ ...s, lead: false })) };
    expect(withOneLead(none).staff.map((s) => s.lead)).toEqual(o.staff.map((_, i) => i === 0));
    const two: Office = { ...o, staff: o.staff.map((s, i) => ({ ...s, lead: i === 1 || i === 2 })) };
    expect(withOneLead(two).staff.map((s) => s.lead)).toEqual(o.staff.map((_, i) => i === 1));
    expect(withOneLead(o)).toBe(o);
  });
});
