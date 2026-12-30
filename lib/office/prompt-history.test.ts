// @vitest-environment node
import { expect, it } from "vitest";
import { emptyRun, step } from "./engine";
import { sentPrompts, stepPrompt } from "./prompt-history";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { BossMessage, OfficeRun } from "./types";

const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
const office = { ...base, staff: base.staff.map((s) => ({ ...s, provider: "claude" as const })) };
const member = office.staff.find((s) => !s.lead)!;
const texts = (run: OfficeRun, staffId?: string) => sentPrompts(run, staffId).map((prompt) => prompt.text);
const asked = (...lines: string[]): OfficeRun => ({ ...emptyRun(office),
  log: lines.map((text, i) => ({ id: "m" + i, kind: "boss", staffId: null, text, at: i, instruction: true }) as BossMessage) });

it("本人が打った依頼だけを選ぶ。定期の依頼・確認への返事・担当への依頼の写しは混ぜない", () => {
  let run = emptyRun(office);
  const send = (input: Parameters<typeof step>[2]) => { run = step(run, office, input).run; };
  send({ t: "boss", text: "朝のまとめ", at: 10, routine: { id: "r1", label: "朝", manual: false } });
  send({ t: "boss", text: "作業中に足した依頼", at: 20 });
  send({ t: "steer", text: "いま伝える指示", at: 30 });
  run = { ...run, approval: { id: "a1", staffId: office.staff[0].id, title: "公開", body: "", at: 40 } as never };
  send({ t: "approve", ok: false, comment: "ここを直して", at: 50 });
  expect(run.log.filter((line) => line.kind === "boss")).toHaveLength(4);
  expect(texts(run)).toEqual(["作業中に足した依頼", "いま伝える指示"]);
  const fresh = step(emptyRun(office), office, { t: "direct", staffId: member.id, text: "担当への依頼", at: 60 }).run;
  expect(fresh.log.some((line) => line.kind === "boss")).toBe(true);
  expect(texts(fresh)).toEqual([]);
  expect(texts(fresh, member.id)).toEqual(["担当への依頼"]);
  expect(texts({ ...fresh, threads: { [member.id]: [
    { id: "1", role: "in", text: "取りまとめ役から", at: 1 }, { id: "2", role: "out", text: "返事", at: 2 },
    { id: "3", role: "direct", text: "本人から", at: 3 },
  ] } }, member.id)).toEqual(["本人から"]);
  expect(texts(emptyRun(office), "いない担当")).toEqual([]);
});

it("続けて同じ文は1つにし、戻せない文は除き、添付の件数の札は外す", () => {
  expect(texts(asked("A", "A", "B", "A"))).toEqual(["A", "B", "A"]);
  expect(texts(asked("あ".repeat(4000), "い".repeat(4001), "見え\u200bない", "  "))).toEqual(["あ".repeat(4000)]);
  expect(texts(asked("これを見て\n（添付 2 件）", "See this\n(1 files attached)", "（添付 2 件）の数え方"))).toEqual(["これを見て", "See this", "（添付 2 件）の数え方"]);
  // スマホから付けた資料の名前
  expect(texts(asked("比べて\n\n（添付：a.pdf、b.png）", "Compare these\n\n(Attached: a.pdf)"))).toEqual(["比べて", "Compare these"]);
  // 札を外して空になった物と、外すと前と同じになる物
  expect(texts(asked("見て", "見て\n（添付 1 件）", "\n（添付 1 件）"))).toEqual(["見て"]);
});

it("前へ・新しい方へ動き、最後は空に戻る。いちばん古い所と書きかけでは動かない", () => {
  const prompts = sentPrompts(asked("一", "二", "三"));
  const back = (position: ReturnType<typeof stepPrompt>, current = position?.text ?? "") =>
    stepPrompt("back", prompts, position?.position ?? null, current);
  const one = back(null);
  expect(one?.text).toBe("三");
  const two = back(one);
  expect(two?.text).toBe("二");
  const three = back(two);
  expect(three?.text).toBe("一");
  expect(back(three)).toBeNull();
  expect(stepPrompt("forward", prompts, two!.position, "二")?.text).toBe("三");
  expect(stepPrompt("forward", prompts, one!.position, "三")).toEqual({ position: null, text: "" });
  expect(stepPrompt("forward", prompts, null, "")).toBeNull();
  expect(back(null, "書きかけ")).toBeNull();
  expect(back(two, "二!")).toBeNull();
  expect(stepPrompt("forward", prompts, two!.position, "二!")).toBeNull();
  expect(stepPrompt("back", [], null, "")).toBeNull();
  // 同じ文が離れて2回あっても、見ている方から動く
  const twice = sentPrompts(asked("A", "B", "A"));
  expect(stepPrompt("back", twice, twice[0], "A")).toBeNull();
  // 記録が入れ替わって見ていた行が無くなったら、同じ文の所から続ける
  expect(stepPrompt("back", twice, { id: "消えた", text: "B" }, "B")?.text).toBe("A");
});
