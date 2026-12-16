import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { markText } from "./agent-marks";
import { emptyRun, step } from "./office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import type { OfficeAgentEvent } from "./office/types";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1 });
const lead = office.staff.find((s) => s.lead)!;
const worker = office.staff.find((s) => !s.lead)!;
const working = step(emptyRun(office), office, { t: "boss", text: "頼む", at: 2 }).run;
const receive = (staffId: string, ev: OfficeAgentEvent, lang: "ja" | "en" = "ja") =>
  step(working, office, { t: "agent", staffId, ev, at: 3 }, lang).run;

it("Rust が送る Pi の印は、すべて日英の言葉になる", () => {
  const marks = [...readFileSync("src-tauri/src/providers/pi.rs", "utf8").matchAll(/&str = "(PI_[A-Z_]+)"/g)].map((m) => m[1]);
  expect(marks).toHaveLength(9);
  for (const mark of marks) {
    expect(markText(mark, "ja")).toMatch(/Pi.*。$/);
    expect(markText(mark, "en")).toMatch(/Pi.*\.$/);
  }
  for (const other of ["", "toString", "CLI が落ちた"]) expect(markText(other, "ja")).toBeNull();
});

it.each(["ja", "en"] as const)("失敗の印は、言葉にして会話に残す（%s）", (lang) => {
  const run = receive(lead.id, { kind: "error", message: "PI_GATE" }, lang);
  expect(run.log.at(-1)?.text).toContain(markText("PI_GATE", lang)!);
  expect(JSON.stringify(run)).not.toContain("PI_GATE");
  expect(receive(lead.id, { kind: "error", message: "CLI が落ちた" }, lang).log.at(-1)?.text).toContain("CLI が落ちた");
});

it("送信や起動の失敗として届いた印も、言葉にする", () => {
  expect(markText("session error: PI_ENDED", "ja")).toBe(markText("PI_ENDED", "ja"));
  expect(markText("session error: ACP loop not running", "ja")).toBeNull();
});

it.each(["PI_LOGIN_FAILED", "PI_LIMIT_FAILED", "PI_CUT_FAILED", "PI_FAILED"])("返事の失敗 %s は、理由の言葉を会話に残して止まる", (subtype) => {
  for (const who of [lead, worker]) {
    // 頼まれた AI の失敗は、依頼を受ける AI にも報告として渡る
    const base = { ...working, awaiting: who.lead ? [] : [who.id], staff: { ...working.staff, [who.id]: { ...working.staff[who.id], status: "working" as const } } };
    const { run, effects } = step(base, office, { t: "agent", staffId: who.id, ev: { kind: "result", subtype }, at: 3 });
    expect(run.staff[who.id].status).toBe("idle");
    expect(JSON.stringify([run, effects])).toContain(markText(subtype, "ja")!);
    expect(JSON.stringify([run, effects])).not.toContain(subtype);
  }
});

it("知らせは1行だけ足し、仕事は止めない。知らない印は出さない", () => {
  const run = receive(lead.id, { kind: "notice", code: "PI_QUESTION" });
  expect(run.log).toHaveLength(working.log.length + 1);
  expect(run.log.at(-1)).toMatchObject({ kind: "system", text: markText("PI_QUESTION", "ja") });
  expect(run.staff).toEqual(working.staff);
  expect(run.busy).toBe(working.busy);
  expect(receive(worker.id, { kind: "notice", code: "PI_QUESTION" }).threads?.[worker.id]?.at(-1)).toMatchObject({ role: "system", text: markText("PI_QUESTION", "ja") });
  expect(receive(lead.id, { kind: "notice", code: "なぞ" })).toEqual(working);
});
