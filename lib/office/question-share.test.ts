import { afterEach, expect, it } from "vitest";
import { emptyRun } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { saveOffices, PROJECTS_KEY } from "./store";
import { currentShare, questionTool, requestForTurn, shareQuestion, stopShare, takeAnswer } from "./question-share";
import { SETTINGS, APP_SETTINGS_KEYS } from "../settings-registry";

const key = "unicrew.projects.run.v1.src628";
afterEach(() => {
  stopShare();
  localStorage.removeItem(key);
  localStorage.removeItem(PROJECTS_KEY);
});

function fixture() {
  const create = (id: string) => ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "同じ名前", workspace: "D:/sample", now: 1 }), id });
  const source = create("src628"), target = create("dest628"), other = create("other628");
  const lead = target.staff.find((s) => s.lead)!;
  const question = { kind: "question" as const, id: "q", text: "地図の起点は？", at: 3, staffId: source.staff[0].id };
  const run = emptyRun(source);
  run.log = [{ kind: "boss", id: "b", text: "非公開", at: 2, staffId: null }, question];
  localStorage.setItem(key, JSON.stringify(run));
  expect(saveOffices([source, target, other])).toBe(true);
  const start = () => shareQuestion(source, question, target);
  const turn = () => ({ sharedId: requestForTurn(target, lead) });
  const read = (t: ReturnType<typeof turn>) => questionTool({ action: "question_read", arguments: {} }, t, target, lead);
  const answer = (t: ReturnType<typeof turn>, extra = {}) => questionTool({ action: "question_answer",
    arguments: { requestId: t.sharedId, answer: "駅", ...extra } }, t, target, lead)[0];
  return { source, target, other, lead, question, run, start, turn, read, answer };
}
it("画面で選んだ後でも、個別指示を含むと分かった質問を別のAIへ渡さない", () => {
  const {start,question,run,turn}=fixture();
  expect(start()).toBe(true);
  run.log[1]={...question, privateQuote:true};
  localStorage.setItem(key,JSON.stringify(run));
  expect(turn().sharedId).toBeUndefined();
  expect(start()).toBe(false);
});

it("別の許可で、本人の選んだ質問だけを一度読み渡し、元の記録も権限も変えない", () => {
  expect(SETTINGS.find((s) => s.id === "questionTools")?.section).toBe("permissions");
  expect(APP_SETTINGS_KEYS).toContain("questionTools");
  const { start, turn, read, answer, other, target } = fixture();
  const old = turn();
  expect(start()).toBe(true);
  expect(read(old)[0]).toBe(false);
  expect(requestForTurn(other, other.staff.find((s) => s.lead)!)).toBeUndefined();
  expect(requestForTurn(target, target.staff.find((s) => !s.lead)!)).toBeUndefined();
  const t = turn(), before = localStorage.getItem(key);
  expect(answer(t)).toBe(false);
  expect(JSON.parse(read(t)[1])).toEqual({ requestId: t.sharedId, question: "地図の起点は？" });
  for (const extra of [{ allow: true }, { requestId: "other" }, { answer: " " }, { answer: "a".repeat(4001) }])
    expect(answer(t, extra)).toBe(false);
  expect(answer(t)).toBe(true);
  expect(answer(t)).toBe(false);
  expect(takeAnswer(t.sharedId!)).toBe("駅");
  expect(takeAnswer(t.sharedId!)).toBeNull();
  expect(localStorage.getItem(key)).toBe(before);
});
it.each(["許可", "確認", "回答済み", "差替え", "再割当", "取消", "削除", "破損"])("%s 後の回答を受け付けない", (change) => {
  const { start, turn, read, answer, run, lead, source, target } = fixture();
  expect(start()).toBe(true);
  const t = turn();
  expect(read(t)[0]).toBe(true);
  if (change === "許可") localStorage.setItem(key, JSON.stringify({ ...run, permissions: [{}] }));
  if (change === "確認") localStorage.setItem(key, JSON.stringify({ ...run, approval: {} }));
  if (change === "回答済み") localStorage.setItem(key, JSON.stringify({ ...run, log: [{ ...run.log[1], answered: true }] }));
  if (change === "差替え") localStorage.setItem(key, JSON.stringify({ ...run, log: [{ ...run.log[1], text: "別の質問" }] }));
  if (change === "再割当") { lead.provider = "codex"; saveOffices([source, target]); }
  if (change === "取消") { stopShare(); expect(start()).toBe(true); }
  if (change === "削除") saveOffices([target]);
  if (change === "破損") localStorage.setItem(key, "{");
  expect(answer(t)).toBe(false);
  expect(currentShare()?.answer).toBeUndefined();
});
