// @vitest-environment node
import { expect, it } from "vitest";
import { emptyRun, step } from "./engine";
import { placement, sectionFor } from "./organize";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { repairRun } from "./store";

it("次の月曜、夕方の境界と期限なしを区別する", () => {
  const at = new Date(2026, 11, 14, 18).getTime();
  expect(placement("monday", at).until).toBe(new Date(2026, 11, 21, 9).getTime());
  expect(placement("evening", at).until).toBe(new Date(2026, 11, 15, 18).getTime());
  expect(placement("forever", at)).toEqual({ mode: "later" });
});

it("保存した期限で戻り、仕事中・許可待ちの会話を隠さない", () => {
  const o = buildOffice({ template: OFFICE_TEMPLATES[0], workspace: "D:/test", name: "試験", now: 1 });
  const id = o.staff.find((s) => !s.lead)!.id;
  const input = { t: "organize", staffId: id, choice: "hour", at: 1 } as const;
  const run = step(emptyRun(o), o, input).run;
  const back = repairRun(JSON.parse(JSON.stringify(run)), o)!;
  expect(sectionFor(back, id, 3600000)).toBe("later");
  expect(sectionFor(back, id, 3600001)).toBeNull();
  back.threads = { [id]: [{ id: "x", role: "out", at: 1, text: "報告" }] };
  expect(sectionFor(back, id, 7 * 86400000 + 1)).toBe("archived");
  const restored = step(back, o, { ...input, choice: "normal" }).run;
  expect(sectionFor(restored, id, 8 * 86400000)).toBeNull();
  const working = step(back, o, { t: "direct", staffId: id, text: "依頼", at: 2 }).run;
  expect(step(working, o, input).run.staff[id].placement).toBeUndefined();
  back.permissions.push({ staffId: id, id: "p", requestId: "r", at: 3, text: "", toolName: "" });
  expect(sectionFor(back, id, 4)).toBeNull();
  expect(step(back, o, { ...input, choice: "archived" }).run).toBe(back);
});
