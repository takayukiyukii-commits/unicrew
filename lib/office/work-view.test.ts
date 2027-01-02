// @vitest-environment node
import { agentAddress } from "./agents";
import { describe, expect, it } from "vitest";
import { emptyRun, MAX_WORK_TOOLS, reconcileRun, step } from "./engine";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent } from "./types";
import { askedAt, formatWorkTime, loadToolView, saveToolView, workSince } from "./work-view";

const office = () => buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 });
const ev = (staffId: string, e: unknown, at: number) => ({ t: "agent" as const, staffId, ev: e as OfficeAgentEvent, at });

describe("取りまとめ役の返事に付ける作業の記録", () => {
  it("最初に道具か返事が来てから終わるまでの時間と、使った道具（失敗の印つき）を返事に付ける", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    let run = step(emptyRun(o), o, { t: "boss", text: "調べて", at: 1000 }, "ja").run;
    for (const input of [
      ev(lead.id, { kind: "tool_use", tool_use_id: "a", tool_name: "Read", tool_input: { file_path: "a.md" } }, 2000),
      ev(lead.id, { kind: "tool_result", tool_use_id: "a", is_error: false, content: "" }, 2100),
      ev(lead.id, { kind: "tool_use", tool_use_id: "b", tool_name: "Bash", tool_input: { command: "ls" } }, 3000),
      ev(lead.id, { kind: "tool_result", tool_use_id: "b", is_error: true, content: "x" }, 3100),
      ev(lead.id, { kind: "assistant_text", text: "調べました。" }, 4000),
      ev(lead.id, { kind: "result", subtype: "success" }, 14000),
    ]) run = step(run, o, input, "ja").run;
    const reply = run.log.filter((m) => m.kind === "lead").at(-1)!;
    expect(reply.text).toBe("調べました。");
    expect(reply.work?.ms).toBe(12000);
    expect(reply.work?.tools.map((x) => x.error)).toEqual([false, true]);
    expect(run.staff[lead.id].turnAt ?? null).toBeNull();
  });

  it.each(["[[質問]]どれ？[[/質問]]", "[[確認:見てください]]下書き[[/確認]]", "[[依頼:担当]]調べて[[/依頼]]"])("本文なしでも作業の失敗を保存する %s", (marker) => {
    const o = office();
    const id = o.staff.find((s) => s.lead)!.id;
    const text = marker.replace("担当", agentAddress(o.staff.find((s) => !s.lead)!));
    let run = step(emptyRun(o), o, { t: "boss", text: "確認", at: 1 }).run;
    for (const input of [
      ev(id, { kind: "tool_use", tool_use_id: "a", tool_name: "Read", tool_input: { file_path: "missing.md" } }, 2),
      ev(id, { kind: "tool_result", tool_use_id: "a", is_error: true, content: "" }, 3),
      ev(id, { kind: "assistant_text", text }, 4),
      ev(id, { kind: "result", subtype: "success" }, 5),
    ]) run = step(run, o, input).run;
    const log = repairRun(JSON.parse(JSON.stringify(run)), o)!.log.filter((m) => m.work);
    expect(log).toHaveLength(1);
    expect(log[0].work?.tools[0].error).toBe(true);
    expect(log[0].text).not.toContain("[[");
  });

  it.each(["stop", "suspend", "restart"] as const)("%s の前の時間を持ち越さない", (action) => {
    const o = office();
    const id = o.staff.find((s) => s.lead)!.id;
    let run = step(emptyRun(o), o, { t: "boss", text: "開始", at: 1000 }).run;
    const read = (at: number) => ev(id, { kind: "tool_use", tool_use_id: "a", tool_name: "Read", tool_input: {} }, at);
    run = step(run, o, read(2000)).run;
    run = action === "restart" ? reconcileRun(repairRun(JSON.parse(JSON.stringify(run)), o)!, o, { afterRestart: true }) : step(run, o, { t: action, at: 3000 }).run;
    expect(run.staff[id].turnAt ?? null).toBeNull();
    run = step(run, o, { t: "boss", text: "再開", at: 3600000 }).run;
    for (const input of [read(3601000), ev(id, { kind: "assistant_text", text: "確認済み" }, 3602000), ev(id, { kind: "result", subtype: "success" }, 3603000)]) {
      run = step(run, o, input).run;
    }
    expect(run.log.findLast((m) => m.work)?.work?.ms).toBe(2000);
  });

  it.each(["success", "error"])("31回目の失敗と総数が再読込後も残る %s", (subtype) => {
    const o = office();
    const id = o.staff.find((s) => s.lead)!.id;
    let run = step(emptyRun(o), o, { t: "boss", text: "確認", at: 1 }).run;
    for (let i = 0; i <= MAX_WORK_TOOLS; i++) {
      run = step(run, o, ev(id, { kind: "tool_use", tool_use_id: String(i), tool_name: "Read", tool_input: {} }, 2)).run;
      run = step(run, o, ev(id, { kind: "tool_result", tool_use_id: String(i), is_error: i === MAX_WORK_TOOLS }, 3)).run;
    }
    run = step(run, o, ev(id, { kind: "result", subtype }, 4)).run;
    const m = repairRun(JSON.parse(JSON.stringify(run)), o)!.log.find((x) => x.work);
    expect(m?.workOnly).toBe(true);
    expect(m?.work).toMatchObject({ total: MAX_WORK_TOOLS + 1, failures: 1 });
    expect(m?.work?.tools.at(-1)?.error).toBe(true);
  });

  it("道具を使っていない返事には付けない。保存から戻すとき、形の合わない記録は外して返事は残す", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    let run = step(emptyRun(o), o, { t: "boss", text: "こんにちは", at: 1 }, "ja").run;
    run = step(run, o, ev(lead.id, { kind: "assistant_text", text: "はい" }, 2), "ja").run;
    run = step(run, o, ev(lead.id, { kind: "result", subtype: "success" }, 3), "ja").run;
    expect(run.log.filter((m) => m.kind === "lead").at(-1)!.work).toBeUndefined();
    const many = Array.from({ length: MAX_WORK_TOOLS + 5 }, () => ({ text: "x", error: false }));
    const saved = { ...run, log: [{ id: "a", kind: "lead", staffId: lead.id, text: "ok", at: 1, work: { ms: "壊れ", tools: [] } }, { id: "b", kind: "lead", staffId: lead.id, text: "ok2", at: 2, work: { ms: 5, tools: many } }] };
    const back = repairRun(JSON.parse(JSON.stringify(saved)), o)!;
    expect(back.log[0].text).toBe("ok");
    expect("work" in back.log[0]).toBe(false);
    expect(back.log[1].work?.tools).toHaveLength(MAX_WORK_TOOLS);
  });
});

describe("作業の見せ方と時間の言い方", () => {
  it("既定は「失敗だけ」。知らない値・読めない保存も既定に戻す", () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(loadToolView(s)).toBe("errors");
    expect(saveToolView("all", s)).toBe(true);
    expect(loadToolView(s)).toBe("all");
    m.set("unicrew.office.toolView.v1", "hack");
    expect(loadToolView(s)).toBe("errors");
    expect(loadToolView({ getItem: () => { throw new Error("x"); }, setItem: () => {} })).toBe("errors");
  });

  it("秒・分・時間で短く言う", () => {
    expect(formatWorkTime(0, "ja")).toBe("1秒");
    expect(formatWorkTime(12_400, "ja")).toBe("12秒");
    expect(formatWorkTime(125_000, "ja")).toBe("2分5秒");
    expect(formatWorkTime(120_000, "en")).toBe("2m");
    expect(formatWorkTime(3_900_000, "ja")).toBe("1時間5分");
  });
});

describe("頼んだ時刻", () => {
  it("返事がまだなら頼んだ時刻から、返事の後の続きの作業ならその始まりから数える", () => {
    expect(workSince(10, undefined, 22)).toBe(10);
    expect(workSince(10, 5, null)).toBe(10);
    expect(workSince(10, 30, 40)).toBe(40);
    expect(workSince(10, 30, null)).toBe(10);
    expect(workSince(undefined, undefined, 40)).toBe(40);
    expect(workSince(undefined, undefined, null)).toBeUndefined();
  });

  it("いちばん新しい指示か相談から数える。預かっている分と、作業中に足した一言では数え直さない", () => {
    const o = office();
    let run = emptyRun(o);
    expect(askedAt(run)).toBeUndefined();
    const send = (input: Parameters<typeof step>[2]) => { run = step(run, o, input).run; return askedAt(run); };
    expect(send({ t: "boss", text: "続けて", at: 10 })).toBe(10);
    expect(send({ t: "steer", text: "急いで", at: 20 })).toBe(10);
    expect(send({ t: "boss", text: "続けて", at: 30 })).toBe(10);
    expect(send({ t: "inquiry", text: "お客さんの相談", at: 40 })).toBe(10);
    const id = o.staff.find((s) => s.lead)!.id;
    // 手が空くと、預かっていた指示を渡す。相談は、その次の番に1件だけで渡す
    expect(send(ev(id, { kind: "result", subtype: "success" }, 50))).toBe(30);
    expect(send(ev(id, { kind: "result", subtype: "success" }, 60))).toBe(40);
  });
});
