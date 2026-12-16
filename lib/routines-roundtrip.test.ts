import { beforeEach, expect, it, vi } from "vitest";
import { adoptPreviousRoutines, fireDueRoutines, loadRoutines, saveRoutines, type Routine } from "./routines";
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
