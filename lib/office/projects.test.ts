import { beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { groupProjects, canSeparate, isolatedConversation } from "./projects";
import { PROJECTS_KEY, loadOffices, loadActiveOfficeId, saveActiveOfficeId, saveOffices, loadRun, saveRun, legacyHistory, deleteRun, __resetStoreForTest } from "./store";

const a = buildOffice({ template: OFFICE_TEMPLATES[0], name: "A", workspace: "D:\\Work\\", now: 1 });
const b = { ...a, id: "b", name: "B", workspace: "d:/work", autoLevel: "full" as const };
const key = "unicrew.office.run.v1." + a.id;

beforeEach(() => {
  localStorage.clear();
  __resetStoreForTest();
  localStorage.setItem("unicrew.offices.v1", JSON.stringify([a, b]));
  localStorage.setItem("unicrew.offices.active.v1", JSON.stringify(b.id));
  const run = emptyRun(a);
  run.log.push({ id: "msg", kind: "boss", at: 10, text: "前の依頼", staffId: null });
  const s = a.staff[1].id;
  run.threads = { [s]: [{ id: "line", role: "out", text: "昔の返事", at: 11 }] };
  run.staff[s].task = "調べる";
  localStorage.setItem(key, JSON.stringify(run));
});

it("同じフォルダの会話と権限は混ぜず、未設定を一括りにしない", () => {
  const rows = groupProjects([a, b, { ...a, id: "c", workspace: null }, { ...b, id: "d", workspace: null }]);
  expect(rows).toHaveLength(3);
  expect(rows[0].conversations.map((x) => x.autoLevel)).toEqual([undefined, "full"]);
});

it("移行を繰り返しても当時の依頼・担当の会話・作業を壊さず、削除後に復活しない", () => {
  const old = localStorage.getItem(key);
  const oldList = localStorage.getItem("unicrew.offices.v1");
  expect(loadActiveOfficeId()).toBe(b.id);
  const first = loadOffices();
  expect(saveOffices(first)).toBe(true);
  expect(JSON.parse(localStorage.getItem(PROJECTS_KEY)!)).toHaveLength(1);
  saveActiveOfficeId(a.id);
  expect(loadActiveOfficeId()).toBe(a.id);
  expect(loadOffices()).toEqual(first);
  const run = loadRun(loadOffices()[0]);
  expect(run.log[0].text).toBe("前の依頼");
  run.log = [];
  expect(saveRun(run)).toBe(true);
  expect(loadRun(loadOffices()[0]).log).toEqual([]);
  const history = legacyHistory(a)!;
  expect(history.log[0].text).toBe("前の依頼");
  expect(history.threads?.[a.staff[1].id][0].text).toBe("昔の返事");
  expect(history.staff[a.staff[1].id].task).toBe("調べる");
  deleteRun(a.id);
  expect(saveOffices([])).toBe(true);
  expect(loadOffices()).toEqual([]);
  expect(localStorage.getItem(key)).toBe(old);
  expect(localStorage.getItem("unicrew.offices.v1")).toBe(oldList);
  expect(JSON.parse(localStorage.getItem("unicrew.offices.active.v1")!)).toBe(b.id);
});

it("保存できないときも旧記録を使え、壊れた新一覧は空で上書きしない", () => {
  const original = Storage.prototype.setItem;
  const mock = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (k === PROJECTS_KEY) throw new Error("full");
    original.call(this, k, v);
  });
  try {
    expect(saveOffices(loadOffices())).toBe(false);
    expect(loadRun(loadOffices()[0]).log[0].text).toBe("前の依頼");
  } finally { mock.mockRestore(); }
  localStorage.setItem(PROJECTS_KEY, "{");
  expect(loadOffices()).toEqual([]);
  expect(saveOffices([])).toBe(false);
  expect(localStorage.getItem(PROJECTS_KEY)).toBe("{");
});

it("別の作業場所では権限と会話番号を引き継がず、元プロジェクトの下に残す", () => {
  const location = { path: "D:/job", workspace: "D:/job/sub", branch: "unicrew/abc/chat" };
  const fork = isolatedConversation(b, "abc", "分離", location, 100);
  expect(fork).toMatchObject({ workspace: "D:/job/sub", autoLevel: "ask", autoMode: false });
  expect(fork.legacy).toBeUndefined();
  expect(groupProjects([b, fork])).toHaveLength(1);
  expect(() => isolatedConversation(fork, "xyz", "", location, 101)).toThrow();
  const r = emptyRun(fork);
  expect(canSeparate(r)).toBe(true);
  expect(canSeparate({ ...r, busy: true })).toBe(false);
  expect(canSeparate({ ...r, pending: ["保留"] })).toBe(false);
  expect(canSeparate({ ...r, log: [{ id: "q", staffId: null, kind: "question", text: "?", at: 1 }] })).toBe(false);
});
