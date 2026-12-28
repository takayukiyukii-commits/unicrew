// @vitest-environment node
import { expect, it } from "vitest";
import { historyId, historyLines, withPage } from "./terminal-history";
import { conversationTerminal, currentStaffTerminal, sameStaffTerminal } from "./staff-terminal";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], workspace: "D:/work", name: "test", now: 5 });
const lead = office.staff.find((s) => s.lead)!;
const owner = conversationTerminal(office, lead)!;

it("主会話の端末を切り分け、改名だけなら前の出力を見られる", async () => {
  expect(owner.main).toBe(true);
  expect(currentStaffTerminal(owner, [office])).toBe(true);
  expect(currentStaffTerminal(owner, [{ ...office, id: "another" }])).toBe(false);
  const key = await historyId(owner);
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(await historyId({ ...owner, staffName: "new", target: { ...owner.target, name: "changed" } })).toBe(key);
  for (const next of [
    { ...owner, main: undefined }, { ...owner, staffId: "other" }, { ...owner, createdAt: 6 },
    { ...owner, target: { ...owner.target, workspace: "E:/new" } },
    { ...owner, target: { ...owner.target, branch: "next" } },
    { ...owner, target: { ...owner.target, folderVisit: "different" } },
  ]) {
    expect(sameStaffTerminal(owner, next)).toBe(false);
    expect(await historyId(next)).not.toBe(key);
  }
});

it("折り返しを先に戻し、秘密の候補、先頭が欠けた行、制御文字は保存しない", () => {
  const text = ["fragment", "Hello", "there", "pass", "word: dummy", "good", "x\u001btest", "end", ""];
  const lines = historyLines({ length: text.length, getLine: (i) => ({
    isWrapped: [0, 2, 4].includes(i), translateToString: () => text[i],
  }) });
  expect(lines).toEqual(["[…]", "Hellothere", "[…]", "good", "[…]", "end"]);
});

it("同じ表示を二重に記録せず、再起動をまたぎ全体で5000行と8MiB以内", () => {
  const a = { id: "first", at: 1, lines: Array(5000).fill("line") };
  const once = withPage({ revision: "id", pages: [] }, a);
  const next = withPage(withPage(once, a), { id: "next", at: 2, lines: ["new"] });
  expect(next.pages.map((p) => p.lines.length)).toEqual([1, 4999]);
  const large = withPage(next, { id: "another", at: 3, lines: Array(3000).fill("一".repeat(1100)) });
  expect(large.pages).toHaveLength(1);
  expect(large.pages[0].lines.length).toBe(Math.floor(8 * 1024 * 1024 / 3301));
});
