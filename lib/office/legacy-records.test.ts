import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRun } from "./engine";
import { PROJECTS_KEY, __resetStoreForTest, deleteLegacyRecords, importOlderConversations, loadOffices, loadRun, saveOffices, saveRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

const a = buildOffice({ template: OFFICE_TEMPLATES[0], name: "A", workspace: "D:/work", now: 1 });
const legacy = (id: string) => "unicrew.office.run.v1." + id;

beforeEach(() => {
  localStorage.clear();
  __resetStoreForTest();
  localStorage.setItem("unicrew.offices.v1", JSON.stringify([a]));
  const run = emptyRun(a);
  run.log.push({ id: "msg", kind: "boss", at: 10, text: "前の依頼", staffId: null });
  localStorage.setItem(legacy(a.id), JSON.stringify(run));
});

it("まだ新しい一覧を保存していない（前の版の一覧をそのまま使っている）ときは何も消さない", () => {
  localStorage.setItem(legacy("gone"), "{}");
  expect(localStorage.getItem(PROJECTS_KEY)).toBeNull();
  expect(deleteLegacyRecords()).toBeNull();
  expect(localStorage.getItem(legacy("gone"))).toBe("{}");
  expect(localStorage.getItem("unicrew.offices.v1")).not.toBeNull();
});

it("いまの会話が読んでいる記録・設定・壊れた記録の控えは残し、使われていない記録だけを消す", () => {
  expect(saveOffices(loadOffices())).toBe(true);
  importOlderConversations((name) => name + "（前の版で進めた分）");
  expect(loadOffices().map((o) => o.id)).toContain(a.id);
  expect(loadRun(loadOffices().find((o) => o.id === a.id)!).log.some((m) => m.text === "前の依頼")).toBe(true);
  localStorage.setItem(legacy("gone"), "{}");
  localStorage.setItem(legacy("gone") + ".broken", "x");
  localStorage.setItem("unicrew.settings.v1", "{}");
  const projects = localStorage.getItem(PROJECTS_KEY);
  const imported = localStorage.getItem("unicrew.projects.imported.v1");

  const done = deleteLegacyRecords();
  expect(done).not.toBeNull();
  expect(done!.removed).toBeGreaterThanOrEqual(1);
  expect(localStorage.getItem(legacy("gone"))).toBeNull();
  expect(localStorage.getItem(legacy("gone") + ".broken")).toBe("x");
  expect(localStorage.getItem("unicrew.settings.v1")).toBe("{}");
  expect(localStorage.getItem(PROJECTS_KEY)).toBe(projects);
  expect(localStorage.getItem("unicrew.projects.imported.v1")).toBe(imported);
  // 消したあとも、いまの会話の中身は読める
  __resetStoreForTest();
  expect(loadOffices().map((o) => o.id)).toContain(a.id);
  expect(loadRun(loadOffices().find((o) => o.id === a.id)!).log.some((m) => m.text === "前の依頼")).toBe(true);
  // 2回目は消す物が無い
  expect(deleteLegacyRecords()).toEqual({ removed: 0, kept: done!.kept });
});

it("いまの会話の一覧が読めないときは何も消さない", () => {
  localStorage.setItem(PROJECTS_KEY, "{壊れた");
  localStorage.setItem(legacy("gone"), "{}");
  expect(deleteLegacyRecords()).toBeNull();
  expect(localStorage.getItem(legacy("gone"))).toBe("{}");
  expect(localStorage.getItem(legacy(a.id))).not.toBeNull();
  expect(localStorage.getItem("unicrew.offices.v1")).not.toBeNull();
});

describe("取り込み済みでも消さない記録", () => {
  const start = () => {
    expect(saveOffices(loadOffices())).toBe(true);
    importOlderConversations((name) => name + "（前の版で進めた分）");
    return loadOffices().find((o) => o.id === a.id)!;
  };

  it("新しい保存が null・空のときは、前の版の記録を読んでいるので残す", () => {
    start();
    for (const value of ["null", ""]) {
      localStorage.setItem("unicrew.projects.run.v1." + a.id, value);
      deleteLegacyRecords();
      expect(localStorage.getItem(legacy(a.id)), value).not.toBeNull();
    }
  });

  it("新しい保存を持った会話の記録は消せるが、そのあと前の版で進めた分があれば残す", () => {
    const cur = start();
    expect(saveRun(loadRun(cur))).toBe(true);
    const old = JSON.parse(localStorage.getItem(legacy(a.id))!);
    old.log.push({ id: "later", kind: "boss", at: 99, text: "前の版で足した依頼", staffId: null });
    localStorage.setItem(legacy(a.id), JSON.stringify(old));
    deleteLegacyRecords();
    expect(localStorage.getItem(legacy(a.id))).not.toBeNull();
    // 取り込みが済めば（控えの印が追いつけば）消せる
    importOlderConversations((name) => name + "（前の版で進めた分）");
    expect(loadOffices().some((o) => o.name.includes("前の版で進めた分"))).toBe(true);
    deleteLegacyRecords();
    expect(localStorage.getItem(legacy(a.id))).toBeNull();
  });

  it("「いま」の記録を消せなかったら、一覧は書き換えずに失敗を返す", () => {
    const cur = start();
    expect(saveRun(loadRun(cur))).toBe(true);
    const list = localStorage.getItem("unicrew.offices.v1");
    const spy = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("locked"); });
    try {
      expect(deleteLegacyRecords()).toBeNull();
    } finally { spy.mockRestore(); }
    expect(localStorage.getItem("unicrew.offices.v1")).toBe(list);
    expect(localStorage.getItem(legacy(a.id))).not.toBeNull();
  });
});
