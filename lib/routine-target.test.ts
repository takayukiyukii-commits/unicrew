import { beforeEach, expect, it, vi } from "vitest";
import { deliveryGate } from "./routine-delivery";
import { fireDueRoutines, loadRoutines, saveRoutines, type Routine } from "./routines";
import { sameTarget, targetOf, isRoutineTarget } from "./routine-target";
import { isRunCurrent, loadRun, saveRun } from "./office/store";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { registerBossReceiver, sendBossInstruction } from "./office/boss-bus";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "調査", workspace: "D:/work", now: 1 });
const target = targetOf({ ...office, worktree: { root: "D:/work", branch: "team/abc/chat", source: "D:/src" } })!;
const task: Routine = { id: "m", label: "毎朝", prompt: "調査", target, createdAt: 1, enabled: true,
  schedule: { type: "daily", hour: 9, minute: 0 } };
const key = "unicrew.routines.v2";
beforeEach(() => { localStorage.clear(); });

it("旧版が送り先を読めない予定は毎日の予定にも通常の予定にも見せない", () => {
  expect(saveRoutines([task, { ...task, id: "d", target: undefined }])).toBe(true);
  expect(JSON.parse(localStorage.getItem("unicrew.routines.v1")!).map((r: Routine) => r.id)).toEqual(["d"]);
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved[0].schedule.type).toBe("fixed");
  expect(saved[0].schedule.hour).toBeUndefined();
  expect(loadRoutines()[0]).toMatchObject(task);
  expect(loadRoutines()[1].target).toBeUndefined();
});

it("壊れた宛先や固定の印を失った予定は表示中の会話に流さない", () => {
  saveRoutines([task]);
  const [saved] = JSON.parse(localStorage.getItem(key)!);
  for (const bad of [undefined, null, {}, { ...target, root: null }, { ...target, id: "" }]) {
    expect(isRoutineTarget(bad)).toBe(false);
    localStorage.setItem(key, JSON.stringify([{ ...saved, target: bad }]));
    expect(loadRoutines()).toEqual([]);
  }
  localStorage.setItem(key, JSON.stringify([task]));
  expect(loadRoutines()).toEqual([]);
});

it("別会話や作業場所の変更時は保留し、同名の会話にも渡さない。戻って受け取れたら一度だけ記録", () => {
  const now = new Date(2026, 10, 21, 10);
  const accepted = vi.fn();
  let current = { ...target };
  const off = registerBossReceiver((text, destination) => {
    if (!destination || !sameTarget(destination, current)) return "differentTarget";
    accepted(text);
    return "accepted";
  });
  const run = (items: Routine[]) => fireDueRoutines(items, (prompt, to) => sendBossInstruction(prompt, to, () => "ready") === "accepted", now);
  const items = [task];
  try {
    for (const patch of [{ id: "x" }, { workspace: "D:/other" }, { branch: "other" }, { root: "D:/other" }]) {
      current = { ...target, ...patch };
      expect(run(items)).toBe(items);
    }
    expect(accepted).not.toHaveBeenCalled();
    current = { ...target, name: "改名" };
    expect(saveRoutines(run(items))).toBe(true);
    const done = loadRoutines();
    expect(done[0].schedule.lastFiredDay).toBe("2026-11-21");
    expect(run(done)).toBe(done);
    expect(accepted).toHaveBeenCalledTimes(1);
  } finally { off(); }
});

it("新しい保存先に書けないときは旧版の予定もそのまま残す", () => {
  const old = "unicrew.routines.v1";
  const daily = { ...task, target: undefined, id: "previous" };
  localStorage.setItem(old, JSON.stringify([daily]));
  const original = Storage.prototype.setItem;
  const mock = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function(this: Storage, k, v) {
    if (k === key) throw new Error("full");
    original.call(this, k, v);
  });
  try {
    expect(saveRoutines([task])).toBe(false);
    expect(loadRoutines()).toEqual([daily]);
  } finally { mock.mockRestore(); }
});

it("実行時の会話を宛先にした予定も通常の入力とは区別する", () => {
  const receive = vi.fn(() => "routineBusy" as const);
  const off = registerBossReceiver(receive);
  try {
    const gate = deliveryGate([task]);
    expect(sendBossInstruction("報告", undefined, gate)).toBe("routineBusy");
    expect(receive).toHaveBeenCalledWith("報告", undefined, gate);
  } finally { off(); }
});

it("同じ会話の窓が複数あるときも保存先が足りないときも送信済みにしない", () => {
  saveRoutines([task]);
  const marked = fireDueRoutines([task], () => true, new Date(2026, 10, 21, 10));
  expect(deliveryGate(marked, [target.id, target.id])(target.id)).toBe("severalWindows");
  expect(deliveryGate(marked, [])(target.id)).toBe("severalWindows");
  expect(loadRoutines()[0].schedule.lastFiredDay).toBeUndefined();
  const mock = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  try {
    expect(deliveryGate(marked, [target.id])(target.id)).toBe("recordFailed");
    expect(loadRoutines()[0].schedule.lastFiredDay).toBeUndefined();
  } finally { mock.mockRestore(); }
  expect(deliveryGate(marked, [target.id, "another"])(target.id)).toBe("ready");
  expect(loadRoutines()[0].schedule.lastFiredDay).toBe("2026-11-21");
});

it("別窓に質問が保存されたら、この窓で読み直すまで古い会話として扱う", () => {
  const run = loadRun(office);
  expect(saveRun(run)).toBe(true);
  expect(isRunCurrent(office.id)).toBe(true);
  const key = "unicrew.projects.run.v1." + office.id;
  localStorage.setItem(key, JSON.stringify({ ...run, log: [{ id: "q", kind: "question", text: "続けますか", at: 1 }] }));
  expect(isRunCurrent(office.id)).toBe(false);
  expect(loadRun(office).log[0].text).toBe("続けますか");
  expect(isRunCurrent(office.id)).toBe(true);
});
