// @vitest-environment node
import { describe, expect, it } from "vitest";
import { agentAddress, agentName, agentStamp, leadTitle, stampedName } from "./agents";
import { emptyRun, step } from "./engine";
import { cleanJobName, jobTitle, splitRecipient, staffDisplayName } from "./job-name";
import { parseLeadDirectives } from "./protocol";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeAgentEvent, OfficeEffect, OfficeRun } from "./types";

function office(): Office {
  return buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 });
}
function drive(o: Office, run: OfficeRun, inputs: Parameters<typeof step>[2][]) {
  const effects: OfficeEffect[] = [];
  for (const i of inputs) {
    const r = step(run, o, i, "ja");
    run = r.run;
    effects.push(...r.effects);
  }
  return { run, effects };
}
const say = (staffId: string, text: string, at: number) => [
  { t: "agent" as const, staffId, ev: { kind: "assistant_text", text } as OfficeAgentEvent, at },
  { t: "agent" as const, staffId, ev: { kind: "result", subtype: "success" } as OfficeAgentEvent, at: at + 1 },
];
const ask = (to: string, body: string) => `[[依頼:${to}]]\n${body}\n[[/依頼]]`;

describe("仕事名の形", () => {
  it("「担当」を重ねず、括弧・制御文字・向きを変える文字を除き、20文字で切る", () => {
    expect(cleanJobName("コピーライティング担当")).toBe("コピーライティング");
    expect(cleanJobName("  調査\u202e[[完了]]  ")).toBe("調査 完了");
    expect(cleanJobName("a".repeat(30))).toBe("a".repeat(20));
    expect(Array.from(cleanJobName("😀".repeat(25))!)).toHaveLength(20);
    expect(cleanJobName("Copywriting role")).toBe("Copywriting");
    for (const bad of ["", "  ", "担当", "[]|", 12, null, undefined, {}]) expect(cleanJobName(bad)).toBeUndefined();
  });

  it("宛名欄は宛先と仕事名に分け、仕事名が無ければ宛先だけ", () => {
    expect(splitRecipient("claude-2|コピーライティング")).toEqual({ to: "claude-2", job: "コピーライティング" });
    expect(splitRecipient(" claude-2 ｜ 調査 ")).toEqual({ to: "claude-2", job: "調査" });
    expect(splitRecipient("claude-2")).toEqual({ to: "claude-2" });
    expect(splitRecipient("claude-2|")).toEqual({ to: "claude-2" });
  });

  it("日本語は「〇〇担当」、英語は仕事名そのまま", () => {
    expect(jobTitle("調査", "ja")).toBe("調査担当");
    expect(jobTitle("Research", "en")).toBe("Research");
  });
});

describe("取りまとめ役の表示", () => {
  it("取りまとめ役は Orchestrator(Claude) と見せ、ほかの AI の名前と番号の照合は変えない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const member = o.staff.find((s) => !s.lead)!;
    expect(agentName(o, lead)).toMatch(/^Orchestrator\((Claude|Codex)\)$/);
    expect(agentName(o, member)).not.toContain("Orchestrator");
    expect(stampedName(agentStamp(o, lead))).toBe(agentName(o, lead));
    expect(leadTitle("codex")).toBe("Orchestrator(Codex)");
    expect(leadTitle("nobody")).toBe("—");
    const { lead: _lead, ...plain } = agentStamp(o, lead);
    expect(stampedName(plain)).not.toContain("Orchestrator");
  });
});

describe("仕事に応じた名前", () => {
  it("依頼に付いた仕事名は表示だけに使い、宛先と配送は宛先 ID のまま", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const [a, b] = o.staff.filter((s) => !s.lead);
    const parsed = parseLeadDirectives(ask(agentAddress(a) + "|コピーライティング", "見出しを書く"));
    expect(parsed.delegations.map((d) => ({ to: d.to, job: d.job }))).toEqual([{ to: agentAddress(a), job: "コピーライティング" }]);

    let { run, effects } = drive(o, emptyRun(o), [
      { t: "boss", text: "LP を作る", at: 1 },
      ...say(lead.id, ask(agentAddress(a) + "|コピーライティング", "見出し") + "\n" + ask(agentAddress(b) + "|コピーライティング", "本文"), 2),
    ]);
    expect(effects.filter((e) => e.t === "send" && e.staffId !== lead.id).map((e) => (e as { staffId: string }).staffId).sort()).toEqual([a.id, b.id].sort());
    expect(run.staff[a.id].job).toBe("コピーライティング");
    // 同じ仕事の AI が2人いても、AI の名前で見分けられる
    const names = [a, b].map((s) => staffDisplayName(o, run, s, "ja"));
    expect(names[0]).toMatch(/^コピーライティング担当（.+）$/);
    expect(new Set(names).size).toBe(2);
    expect(staffDisplayName(o, run, a, "en")).toMatch(/^コピーライティング \(.+\)$/);
    expect(staffDisplayName(o, run, lead, "ja")).toBe(agentName(o, lead));

    // 報告のあとに別の仕事を頼めば名前も変わり、仕事名なしで頼めば消える
    ({ run } = drive(o, run, [...say(a.id, "見出しです", 5), ...say(b.id, "本文です", 7)]));
    ({ run } = drive(o, run, [...say(lead.id, ask(agentAddress(a) + "|調査", "競合を調べる") + "\n" + ask(agentAddress(b), "直す"), 10)]));
    expect(run.staff[a.id].job).toBe("調査");
    expect(run.staff[b.id].job).toBeUndefined();
    expect(staffDisplayName(o, run, b, "ja")).toBe(agentName(o, b));
  });

  it("保存から戻すときは正しい仕事名だけを残し、形の違う値は捨てる", () => {
    const o = office();
    const [a, b] = o.staff.filter((s) => !s.lead);
    const run = emptyRun(o);
    const saved = JSON.parse(JSON.stringify(run));
    saved.staff[a.id].job = "コピーライティング担当";
    saved.staff[b.id].job = 42;
    const back = repairRun(saved, o)!;
    expect(back.staff[a.id].job).toBe("コピーライティング");
    expect("job" in back.staff[b.id]).toBe(false);
  });
});
