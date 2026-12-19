import { beforeEach, expect, it, vi } from "vitest";
import { adoptPreviousRoutines, fireDueRoutines, loadRoutines, markFired, routineSnapshot, routinesReadable, saveRoutines, shouldFire, storedRoutineRecords, type Routine } from "./routines";
import { targetOf } from "./routine-target";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";

const V1 = "unicrew.routines.v1";
const V2 = "unicrew.routines.v2";
const COPY = "unicrew.routines.v1.copy";
const daily = (id: string, patch: Partial<Routine> = {}, schedule: Partial<Routine["schedule"]> = {}): Routine => ({
  id, label: id, prompt: "指示 " + id, enabled: true, createdAt: 1, threadId: "",
  schedule: { type: "daily", hour: 9, minute: 0, ...schedule }, ...patch,
});
const target = targetOf(buildOffice({ template: OFFICE_TEMPLATES[0], name: "調査", workspace: "D:/work", now: 1 }))!;
const weekly = daily("w", {}, { type: "weekly", days: [1] });
const fixed = daily("f", { target });
/** 0.9.3 の読み書き：v1 だけを使い、v2 も控えも知らない。 */
const before = (change: (list: Routine[]) => Routine[]) =>
  localStorage.setItem(V1, JSON.stringify(change(JSON.parse(localStorage.getItem(V1) ?? "[]"))));
const find = (id: string) => loadRoutines().find((r) => r.id === id);
const noon = new Date(2026, 11, 15, 12);

beforeEach(() => localStorage.clear());

const once = daily("once", {}, { type:"once", date:"2027-01-20", hour:11 });
const guarded = { ...fixed, reviewedTeam: "7".repeat(64) };
const separate = "unicrew.routines.guarded.v1";

it.each([false,true])("0.10.0でほかの予定を編集した後も一度限りの宛先と実行状態を保つ（宛先固定 %s）", (addressed) => {
  const single = addressed ? {...once, target} : once;
  expect(saveRoutines([daily("a"),single,weekly,guarded])).toBe(true);
  expect(loadRoutines()).toEqual([daily("a"),single,weekly,guarded]);
  // 旧版には、担当・権限を再照合できない予定や、一度限りの指示を渡さない。
  const previous = JSON.parse(localStorage.getItem(V2)!);
  expect(previous.map((r:Routine)=>r.id)).toEqual(["a","w"]);
  const stopped = daily("a",{enabled:false});
  localStorage.setItem(V2, JSON.stringify([stopped,weekly]));
  for (const key of [V1,COPY]) localStorage.setItem(key, JSON.stringify([stopped]));
  expect(loadRoutines()).toEqual([stopped,single,weekly,guarded]);
  const due = new Date(2027,0,20,11);
  expect(saveRoutines(markFired(loadRoutines(),single.id,due))).toBe(true);
  localStorage.setItem(V2,JSON.stringify([stopped]));
  expect(find(single.id)?.enabled).toBe(false);
  expect(find(single.id)?.schedule.lastFiredAt).toBe(due.getTime());
  expect(find("w")).toBeUndefined();
  expect(find("f")).toEqual(guarded);
  expect(saveRoutines([stopped])).toBe(true);
  expect(localStorage.getItem(separate)).toBeNull();
  expect(loadRoutines()).toEqual([stopped]);
});

it("接続先を分けた会話の予定も、接続を確認できる版だけが実行する", () => {
  const selected = { ...fixed, target:{ ...target, connections:"a".repeat(64) } };
  expect(saveRoutines([selected, weekly])).toBe(true);
  expect(loadRoutines()).toEqual([selected, weekly]);
  expect(JSON.parse(localStorage.getItem(V2)!)).toEqual([weekly]);
  const prior = routineSnapshot()!.stamp;
  expect(saveRoutines([weekly, {...selected,enabled:false}])).toBe(true);
  expect(routineSnapshot()?.stamp).not.toBe(prior);
  expect(loadRoutines()[1].enabled).toBe(false);
});

it("一度限りに移すとき容量不足なら以前の予定をそのまま保つ", () => {
  expect(saveRoutines([daily("a")])).toBe(true);
  const saved = [V1, V2, COPY, separate].map(k=>localStorage.getItem(k));
  const original=Storage.prototype.setItem;
  const full=vi.spyOn(Storage.prototype,"setItem").mockImplementation(function(this:Storage,key,value){
    if(key===V2)throw new Error("full");
    original.call(this,key,value);
  });
  try {expect(saveRoutines([{...once,id:"a"}],false)).toBe(false)} finally {full.mockRestore()}
  expect([V1, V2, COPY, separate].map(k=>localStorage.getItem(k))).toEqual(saved);
  expect(loadRoutines()).toEqual([daily("a")]);
});

const CHANGE = "unicrew.routines.change.v1";
/** 保存の n 回目の書き込みの直後にアプリが終わった状態を作る。後始末も動かない。 */
function stopAfter(writes: number, next: Routine[]) {
  const { setItem, removeItem } = Storage.prototype;
  let done = 0;
  const gone = () => { throw new Error("stopped"); };
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) { if (done++ >= writes) gone(); setItem.call(this, k, v); });
  const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, k) { if (done++ >= writes) gone(); removeItem.call(this, k); });
  try { saveRoutines(next, false); } finally { set.mockRestore(); remove.mockRestore(); }
}

it.each([["一度限りへ", daily("a"), { ...once, id: "a" }], ["毎日へ", { ...once, id: "a" }, daily("a")]])(
  "種類を%s変える保存がどこで終わっても、予定を失わず次の追加もできる", (_, from, to) => {
    for (let writes = 0; writes < 7; writes++) {
      localStorage.clear();
      saveRoutines([from, weekly, guarded]);
      stopAfter(writes, [to, weekly, guarded]);
      expect(routinesReadable()).toBe(true);
      const read = loadRoutines();
      // 書き終えて控えだけが残ったときは、0.10.0で消した場合と見分けられない。止めて残す。
      const unsure = writes === 3 && to.schedule.type === "once";
      expect(read).toEqual([writes > 0 ? { ...to, enabled: !unsure } : from, weekly, guarded]);
      expect(storedRoutineRecords()).toHaveLength(3);
      expect(routineSnapshot()?.rows).toEqual(read);
      expect(saveRoutines([daily("new"), ...read])).toBe(true);
      expect(loadRoutines()).toEqual([daily("new"), ...read]);
      expect(localStorage.getItem(CHANGE)).toBeNull();
    }
  });

it("起動のときに途中の変更を済ませる", () => {
  saveRoutines([daily("a"), weekly]);
  stopAfter(2, [{ ...once, id: "a" }, weekly]);
  expect(JSON.parse(localStorage.getItem(V2)!).map((r: Routine) => r.id)).toEqual(["a", "w"]);
  adoptPreviousRoutines();
  expect(JSON.parse(localStorage.getItem(V2)!).map((r: Routine) => r.id)).toEqual(["w"]);
  expect(localStorage.getItem(CHANGE)).toBeNull();
  expect(loadRoutines()).toEqual([{ ...once, id: "a" }, weekly]);
});

it("途中で終わったあと0.10.0でほかの予定を変えても、その変更と移した予定の両方を残す", () => {
  const changed = { ...weekly, enabled: false };
  saveRoutines([daily("a"), weekly]);
  stopAfter(2, [{ ...once, id: "a" }, weekly]);
  localStorage.setItem(V2, JSON.stringify([daily("a"), changed]));
  expect(loadRoutines()).toEqual([{ ...once, id: "a" }, changed]);
  localStorage.clear();
  saveRoutines([{ ...once, id: "a" }, weekly]);
  stopAfter(2, [daily("a"), weekly]);
  localStorage.setItem(V2, JSON.stringify([daily("a"), changed]));
  expect(loadRoutines()).toEqual([daily("a"), changed]);
  expect(saveRoutines(loadRoutines())).toBe(true);
  expect(localStorage.getItem(separate)).toBeNull();
});

it("途中で終わったあと0.10.0で同じ予定を止めた・直した・消したら、一度限りへ移して動かさない", () => {
  const due = new Date(2027, 0, 20, 11);
  const interrupted = () => {
    localStorage.clear();
    saveRoutines([daily("a"), weekly]);
    stopAfter(2, [{ ...once, id: "a" }, weekly]);
  };
  for (const [changed, expected] of [[{ enabled: false }, false], [{ prompt: "直した指示" }, true]] as const) {
    interrupted();
    localStorage.setItem(V2, JSON.stringify([daily("a", changed), weekly]));
    adoptPreviousRoutines();
    expect(routinesReadable()).toBe(true);
    expect(find("a")).toEqual(daily("a", changed));
    expect(shouldFire(find("a")!, due)).toBe(expected);
    expect(localStorage.getItem(separate)).toBeNull();
  }
  for (const enabled of [false, true]) {
    interrupted();
    // 消した予定のほかは何も変えていないときも、動かさない。
    const left = JSON.parse(localStorage.getItem(V2)!).filter((r: Routine) => r.id !== "a").map((r: Routine) => ({ ...r, enabled }));
    localStorage.setItem(V2, JSON.stringify(left));
    adoptPreviousRoutines();
    expect(find("a")?.enabled).toBe(false);
    expect(shouldFire(find("a")!, due)).toBe(false);
    expect(find("w")?.enabled).toBe(enabled);
  }
});

it("宛先を決めた予定の種類を変える途中で終わり、0.10.0でほかの予定だけを変えても、変更を失わない", () => {
  const here = { ...fixed, id: "a" };
  const moved = { ...here, schedule: { ...once.schedule } };
  saveRoutines([here, weekly]);
  stopAfter(2, [moved, weekly]);
  const rows = JSON.parse(localStorage.getItem(V2)!) as Routine[];
  expect(rows.map((r) => r.id)).toEqual(["a", "w"]);
  localStorage.setItem(V2, JSON.stringify(rows.map((r) => r.id === "w" ? { ...r, enabled: false } : r)));
  adoptPreviousRoutines();
  expect(find("a")).toMatchObject({ schedule: once.schedule, target: here.target, enabled: here.enabled });
  expect(find("w")?.enabled).toBe(false);
});

it("控えの無い重なりは空の一覧と区別し、追加で上書きしない", () => {
  expect(saveRoutines([weekly, once])).toBe(true);
  localStorage.setItem(V2, JSON.stringify([weekly, daily("once")]));
  const saved = [V2, separate].map((k) => localStorage.getItem(k));
  expect(routinesReadable()).toBe(false);
  expect(loadRoutines()).toEqual([]);
  expect(saveRoutines([daily("new")], false)).toBe(false);
  expect([V2, separate].map((k) => localStorage.getItem(k))).toEqual(saved);
});

it("専用の保存先を読めない場合は欠けたまま上書きも自動送信もしない", () => {
  expect(saveRoutines([daily("a"),once])).toBe(true);
  localStorage.setItem(separate,"[{}]");
  expect(routineSnapshot()).toBeNull();
  expect(loadRoutines()).toEqual([]);
  expect(saveRoutines([],false)).toBe(false);
  expect(localStorage.getItem(separate)).toBe("[{}]");
});

it("上げる→戻して止める・消す・足す・動かす→また上げる、を前の版の操作どおりに取り込む", () => {
  saveRoutines([daily("stop"), daily("gone"), daily("fired"), daily("same", {}, { lastFiredDay: "2026-12-15" }), weekly, fixed]);
  before((list) => [daily("new", {}, { lastFiredDay: "2026-12-15" }), ...list.filter((r) => r.id !== "gone").map((r) =>
    r.id === "stop" ? { ...r, enabled: false } :
      r.id === "fired" ? { ...r, schedule: { ...r.schedule, lastFiredDay: "2026-12-15" } } : r)]);

  const first = loadRoutines();
  expect(first.map((r) => r.id)).toEqual(["new", "stop", "fired", "same", "w", "f"]);
  expect(find("stop")!.enabled).toBe(false);
  expect(find("fired")!.schedule.lastFiredDay).toBe("2026-12-15");
  expect(find("w")).toMatchObject(weekly);
  expect(find("f")).toMatchObject(fixed);
  // 読むだけで変わらず、保存まで済ませたあとも、もう一度起動しても同じ
  expect(loadRoutines()).toEqual(first);
  const sent: string[] = [];
  fireDueRoutines(first.filter((r) => r.target === undefined && r.schedule.type === "daily"), (_, __, ___, r) => { sent.push(r.id); return true; }, noon);
  expect(sent).toEqual([]);
  adoptPreviousRoutines();
  const saved = [V1, V2, COPY].map((k) => localStorage.getItem(k));
  expect(loadRoutines()).toEqual(JSON.parse(JSON.stringify(first)));
  expect(JSON.parse(saved[0]!).map((r: Routine) => r.id)).toEqual(["new", "stop", "fired", "same"]);
  adoptPreviousRoutines();
  expect([V1, V2, COPY].map((k) => localStorage.getItem(k))).toEqual(saved);
  // 2回目の行き来も同じように扱う
  before((list) => list.map((r) => r.id === "stop" ? { ...r, enabled: true } : r));
  expect(find("stop")!.enabled).toBe(true);
});

it("新しい版で後から動かした日は、前の版の古い日付に戻さない", () => {
  saveRoutines([daily("a", {}, { lastFiredDay: "2026-12-15" })]);
  before((list) => list.map((r) => ({ ...r, enabled: false, schedule: { ...r.schedule, lastFiredDay: "2026-12-10" } })));
  expect(find("a")).toMatchObject({ enabled: false, schedule: { lastFiredDay: "2026-12-15" } });
});

it("控えの無い保存では、v1 だけの予定を足し、どちらかで止めた物と v1 に無い物は止めておく", () => {
  localStorage.setItem(V2, JSON.stringify([daily("on"), daily("offOld"), daily("offNew", { enabled: false }), daily("missing"), weekly]));
  localStorage.setItem(V1, JSON.stringify([daily("on"), daily("offOld", { enabled: false }), daily("offNew"), daily("added")]));
  const state = () => Object.fromEntries(loadRoutines().map((r) => [r.id, r.enabled]));
  const expected = { added: true, on: true, offOld: false, offNew: false, missing: false, w: true };
  expect(state()).toEqual(expected);
  adoptPreviousRoutines();
  expect(state()).toEqual(expected);
  // 取り込みは1回だけ。本人が動かし直した予定を、次の起動でまた止めない
  saveRoutines(loadRoutines().map((r) => ({ ...r, enabled: true })));
  adoptPreviousRoutines();
  expect(Object.values(state()).every(Boolean)).toBe(true);
});

it("v1 に書けなかった予定を、前の版で消した物とも、消した物を足した物とも読まない", () => {
  saveRoutines([daily("a"), daily("b")]);
  const original = Storage.prototype.setItem;
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (k === V1) throw new Error("full");
    original.call(this, k, v);
  });
  try {
    expect(saveRoutines([daily("a"), daily("c")])).toBe(true);
  } finally { full.mockRestore(); }
  expect(loadRoutines().map((r) => r.id)).toEqual(["a", "c"]);
  // このあと前の版で a を止めても、c は残り、新しい版で消した b は戻らない
  before((list) => list.map((r) => r.id === "a" ? { ...r, enabled: false } : r));
  expect(loadRoutines().map((r) => [r.id, r.enabled])).toEqual([["a", false], ["c", true]]);
});

it("容量が足りず取り込みを保存できないときも、v1 も v2 も変えず、読む内容は取り込んだもの", () => {
  saveRoutines([daily("a")]);
  before((list) => [daily("new"), ...list.map((r) => ({ ...r, enabled: false }))]);
  const saved = [V1, V2, COPY].map((k) => localStorage.getItem(k));
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  try { adoptPreviousRoutines(); } finally { full.mockRestore(); }
  expect([V1, V2, COPY].map((k) => localStorage.getItem(k))).toEqual(saved);
  expect(loadRoutines().map((r) => [r.id, r.enabled])).toEqual([["new", true], ["a", false]]);
});

it("普通に上げただけの人の予定は、起動しても書き換えない", () => {
  localStorage.setItem(V1, JSON.stringify([daily("a")]));
  adoptPreviousRoutines();
  expect(localStorage.getItem(V2)).toBeNull();
  expect(loadRoutines()).toEqual([daily("a")]);
});
