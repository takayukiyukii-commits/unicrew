// @vitest-environment node
import { expect, it } from "vitest";
import { emptyRun, step } from "./engine";
import { failedRequest } from "./failed-request";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeInput, OfficeRun } from "./types";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1 });
const lead = office.staff.find((s) => s.lead)!;
const NETWORK = "claude_error:server_error::API Error: Connection refused (ECONNREFUSED)";

type Step = (run: OfficeRun, at: number) => OfficeInput;
const say = (text: string, more: object = {}): Step => (_, at) => ({ t: "boss", text, at, ...more });
const result = (subtype: string): Step => (_, at) => ({ t: "agent", staffId: lead.id, at, ev: { kind: "result", subtype } });
const done = result("success"), fails = result(NETWORK);
const revise = (change: "edit" | "remove", text?: string): Step => (run, at) => ({ t: "revise_queue", queue: run.pending!, index: 0, change, text, at });
/** 本物の流れを1つずつ進め、最後の失敗の行から、戻す本文を求める。 */
function restored(...steps: Step[]) {
  const run = steps.reduce((now, next, i) => {
    const at = 1000 + i * 10;
    let after = now;
    const input = next(now, at);
    // 実物と同じく、返事が終わる前に途中の文が届いている
    if (input.t === "agent") after = step(after, office, { t: "agent", staffId: lead.id, at, ev: { kind: "assistant_text", text: "途中" } }).run;
    return step(after, office, input).run;
  }, emptyRun(office));
  const at = run.log.findLastIndex((m) => m.failure);
  expect(run.log[at]?.failure).toBe("network");
  return failedRequest(run, at);
}

it("止まった指示そのものを戻す", () => {
  expect(restored(say("A"), fails)).toBe("A");
  expect(restored(say("A"), done, say("B"), fails)).toBe("B");
});

it("添付つき・定期の仕事・確認への返事が止まったとき、もう終わった前の指示を戻さない", () => {
  expect(restored(say("A"), done, say("この画像を直して", { attached: true }), fails)).toBeNull();
  expect(restored(say("A"), done, say("毎朝のまとめ", { routine: { id: "r", label: "朝", manual: false } }), fails)).toBeNull();
  const approval: Step = (_, at) => ({ t: "agent", staffId: lead.id, at, ev: { kind: "assistant_text", text: "[[確認: 案]]\n見てください\n[[/確認]]" } });
  const ok: Step = (run, at) => { expect(run.approval).not.toBeNull(); return { t: "approve", ok: true, comment: "", at }; };
  expect(restored(say("A"), approval, done, ok, fails)).toBeNull();
});

it("順番待ちだった指示は、その本文を戻す。前の仕事が止まったときは、まだ渡していない指示を戻さない", () => {
  expect(restored(say("A"), say("B"), done, fails)).toBe("B");
  expect(restored(say("A"), say("B"), fails)).toBe("A");
  expect(restored(say("A"), say("B"), done, say("C"), fails)).toBe("B");
});

it("どの指示が渡ったかを1つに決められないときは戻さない", () => {
  // まとめて渡した
  expect(restored(say("A"), say("B"), say("C"), done, fails)).toBeNull();
  // 前の失敗で残っていた B と、あとから送った C を一緒に渡した
  expect(restored(say("A"), say("B"), fails, say("C"), fails)).toBeNull();
  // 渡す前に直した・外した
  expect(restored(say("A"), say("B"), revise("edit", "B を直した文"), done, fails)).toBeNull();
  expect(restored(say("A"), say("B"), revise("remove"), fails)).toBeNull();
  expect(restored(say("A"), say("B"), fails, revise("remove"))).toBeNull();
});

it("受け箱から頼んだ相談が止まったかもしれないときは、もう終わった前の指示を戻さない", () => {
  const inquiry: Step = (_, at) => ({ t: "inquiry", text: "納期はいつですか", at });
  expect(restored(say("A"), done, inquiry, fails)).toBeNull();
  // 作業中に預かり、A の完了後に渡った
  expect(restored(say("A"), inquiry, done, fails)).toBeNull();
  // 同じ文の相談をもう1件預かっている
  expect(restored(say("A"), done, inquiry, inquiry, fails)).toBeNull();
  expect(restored(inquiry, fails)).toBeNull();
  // 止まったのは A か B。相談はまだ渡っていない・先に終わっている・止まった後に届いた
  expect(restored(say("A"), inquiry, fails)).toBe("A");
  expect(restored(inquiry, done, say("B"), fails)).toBe("B");
  expect(restored(say("A"), fails, inquiry)).toBe("A");
});

it("確認や質問に自動で答えた後に止まったときは、まだ終わっていないその仕事の指示を戻す", () => {
  const ask = (text: string): Step => (_, at) => ({ t: "agent", staffId: lead.id, at, ev: { kind: "assistant_text", text } });
  office.autoLevel = "full";
  try {
    expect(restored(say("A"), done, say("B"), ask("[[確認: 案]]\n見てください\n[[/確認]]"), done, fails)).toBe("B");
    expect(restored(say("A"), ask("[[確認: 案]]\n見てください\n[[/確認]]"), done, done, say("この画像", { attached: true }), fails)).toBeNull();
  } finally { delete office.autoLevel; }
});

it("戻した指示をもう一度送って、また止まったときも戻せる", () => {
  expect(restored(say("A"), say("B"), done, fails, say("B"), fails)).toBe("B");
});
