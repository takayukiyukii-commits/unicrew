import { afterEach, expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { activity, arrangement, orderChats, revise, type ConversationRow } from "./conversation-list";
import { emptyRun } from "./engine";
import { loadRun, PROJECT_RUN } from "./store";
import { nearby, placeRows } from "./list-actions";

afterEach(() => localStorage.clear());

function setup() {
  const first = buildOffice({ template: OFFICE_TEMPLATES[0], name: "仕事", workspace: "D:/one", now: 1 });
  const offices = ["a", "b", "c", "d", "e"].map((id, index) => ({
    ...first, id, workspace: id === "c" ? "D:/two" : first.workspace, updatedAt: 10 - index,
  }));
  const rows = orderChats(offices, office => ({ activity: activity(office, null), revision: arrangement(office) }),
    {chatGrouping: "flat", chatIdleDays: 0}, 100, "ja");
  return { rows, run: loadRun(offices[1]), visible: rows.map(row => row.office.id) };
}

it("同じ場所の次の会話、前の会話、見えている別の場所の順。消した時だけ畳んだ会話にも戻る", () => {
  const { rows, visible } = setup();
  expect(visible).toEqual(["a","b","c","d","e"]);
  expect(nearby(rows, visible, "b", ["b"])).toBe("d");
  expect(nearby(rows, visible, "d", ["d","e"])).toBe("b");
  expect(nearby(rows, visible, "b", ["a","b","d","e"])).toBe("c");
  expect(nearby(rows, ["b"], "b", ["b"])).toBeUndefined();
  expect(nearby(rows, ["b"], "b", ["b"], true)).toBe("d");
  expect(nearby(rows, visible, "b", ["a"])).toBeUndefined();
  expect(nearby(rows, visible, "b", visible, true)).toBeUndefined();
});

it("選んだ分を同じ時刻に置く。印を外しても話題とタグは変えない", () => {
  const { rows, run } = setup();
  const at = new Date(2026, 11, 17, 20, 15).getTime();
  rows[0].revision = revise(rows[0].revision, {unread:true, topic:"明日", tags:["質問"]})!;
  const saved = placeRows(rows.slice(0,2), "tomorrow", { chatReminders: {tomorrow:"08:20"} }, "b", run, at)!;
  expect(saved).toHaveLength(2);
  for (const {after} of saved) expect(after.value.position).toEqual({
    mode:"later", at, until:new Date(2026,11,18,8,20).getTime(),
  });
  expect(arrangement(rows[0].office).value).toMatchObject({topic:"明日",tags:["質問"]});
  expect(arrangement(rows[0].office).value.unread).toBeUndefined();
  expect(arrangement(rows[2].office).value.position).toBeUndefined();
});

it("別の窓で増えた発言・作業中・読めない記録・重複選択は他の行も変えない", () => {
  const {rows,run} = setup();
  const a = rows[0], b = rows[1];
  const many = (v:ConversationRow[]) => placeRows(v,"archived",{},"b",run);
  expect(many([a,a])).toBeNull();
  expect(many([{...a,activity:{...a.activity,attention:"waiting"}},b])).toBeNull();
  for (const raw of ["{", JSON.stringify({...emptyRun(a.office),busy:true}),
    JSON.stringify({...emptyRun(a.office), log:[{kind:"boss",text:"追加",id:"1",at:120}]})]) {
    localStorage.setItem(PROJECT_RUN+a.office.id, raw);
    expect(many([a,b])).toBeNull();
    expect(arrangement(b.office).raw).toBeNull();
  }
  localStorage.removeItem(PROJECT_RUN+a.office.id);
  localStorage.setItem(PROJECT_RUN+"b", JSON.stringify(run));
  expect(many([a,b])).toBeNull();
  expect(arrangement(a.office).raw).toBeNull();
});
