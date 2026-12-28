// @vitest-environment node
import { describe, expect, it } from "vitest";
import { agentAddress } from "./agents";
import { emptyRun, step } from "./engine";
import { jobViews } from "./job-view";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent, OfficeInput, OfficeRun } from "./types";

const END: OfficeAgentEvent = { kind: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: 2 } };
const ask = (to: string, body: string) => `[[依頼:${to}]]\n${body}\n[[/依頼]]`;

function setup() {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const [a, b] = office.staff.filter((s) => !s.lead);
  let run: OfficeRun = emptyRun(office);
  let clock = 100;
  const send = (input: OfficeInput) => { run = step(run, office, input, "ja").run; };
  const reply = (id: string, text: string) => {
    send({ t: "agent", staffId: id, ev: { kind: "assistant_text", text }, at: clock++ });
    send({ t: "agent", staffId: id, ev: END, at: clock++ });
  };
  send({ t: "boss", text: "仕事A", at: clock++, parallel: true });
  send({ t: "started", staffId: lead.id });
  return { office, lead, a, b, send, reply, tick: () => clock++, get run() { return run; } };
}

describe("仕事の一覧", () => {
  it("ふだんの会話（仕事が1件）では一覧を出さない", () => {
    const w = setup();
    w.reply(w.lead.id, ask(agentAddress(w.a), "A"));
    expect(jobViews(w.run, w.office)).toEqual([]);
  });

  it("別の仕事を受けたら、いまの仕事と止めて置いた仕事を、状態と待っている担当つきで出す", () => {
    const w = setup();
    w.reply(w.lead.id, ask(agentAddress(w.a), "A"));
    w.send({ t: "boss", text: "仕事B", at: w.tick(), parallel: true });
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "B")}\n[[新規]]`);
    const views = jobViews(w.run, w.office);
    expect(views.map((v) => [v.title, v.current, v.state, v.waitingFor])).toEqual([
      ["仕事B", true, "waiting", [w.b.id]],
      ["仕事A", false, "waiting", [w.a.id]],
    ]);
    // 取り消すと「確認中」、止まったと確かめたら一覧から消える
    w.send({ t: "job_cancel", job: views[1].id, at: w.tick() });
    expect(jobViews(w.run, w.office).find((v) => v.id === views[1].id)?.state).toBe("cancelling");
    w.send({ t: "stop_confirmed", staffId: w.a.id, at: w.tick() });
    expect(jobViews(w.run, w.office)).toEqual([]);
  });

  it("全体を止めたら、止めた仕事を「確認中」→「止めた」で出す", () => {
    const w = setup();
    w.reply(w.lead.id, ask(agentAddress(w.a), "A"));
    w.send({ t: "boss", text: "仕事B", at: w.tick(), parallel: true });
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "B")}\n[[新規]]`);
    w.reply(w.a.id, "案です");
    w.reply(w.lead.id, "A をまとめました。");
    w.send({ t: "stop", at: w.tick() });
    expect(jobViews(w.run, w.office).map((v) => v.state)).toEqual(["stopping"]);
  });
});
