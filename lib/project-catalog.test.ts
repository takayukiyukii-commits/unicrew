import { afterEach, expect, it, vi } from "vitest";
import { listProjects, projectAt, projectTitle, readScope, revealProject, saveScope, scopedProject, subscribeScope } from "./office/project-list";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import type { Office } from "./office/types";
import { catalogKey, copyProjectPreferences, forgetProject, nameProject, parseCatalog, registerProject, relocateProject, savedProject } from "./project-catalog";
import { preferencesChanged, sectionPreferenceKey, preferenceKey } from "./project-preferences";
import { projectStartKey, sharedStartKey, startSelection, startSnapshot } from "./office/new-chat";
import { shortcutKey } from "./shortcuts";

const saved = () => parseCatalog(localStorage.getItem(catalogKey))!;
const base = buildOffice({ name: "会話", workspace: "D:/one", template: OFFICE_TEMPLATES[0] });
const office = (id: string, workspace: string | null, at: number): Office => ({ ...base, id, name: id, workspace, createdAt: at, updatedAt: at });
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it("同じフォルダは1つだけ。番号は、名前・場所・書き方を替えても変わらない", () => {
  expect(registerProject("D:/One", "家計簿", 1)).toBe("saved");
  const { id } = saved()[0];
  expect(registerProject("d:\\one\\", "別の名前", 2)).toBe("saved");
  expect(saved()).toEqual([{ id, root: "D:/One", name: "家計簿", createdAt: 1 }]);
  expect(nameProject("d:/one", "家計簿アプリ")).toBe("saved");
  expect(relocateProject("D:/one", "E:/new")).toBe("saved");
  expect(saved()).toEqual([{ id, root: "E:/new", name: "家計簿アプリ", createdAt: 1 }]);
  expect(savedProject("D:/one")).toBeUndefined();
  // 同じ名前のプロジェクトは作れる。場所だけが重ならない。
  expect(registerProject("D:/two", "家計簿アプリ")).toBe("saved");
  expect(relocateProject("E:/new", "D:/TWO/")).toBe("taken");
  expect(nameProject("E:/new", undefined)).toBe("saved");
  expect(saved()[0]).toEqual({ id, root: "E:/new", createdAt: 1 });
  expect(forgetProject("E:/new")).toBe("saved");
  expect(forgetProject("D:/two")).toBe("saved");
  expect(localStorage.getItem(catalogKey)).toBeNull();
});

it("使えない場所と名前は登録しない。名前だけ使えないときは、フォルダ名で登録する", () => {
  for (const root of ["", "relative/path", "D:/", "D:/a/../b"]) expect(registerProject(root, "x")).toBe("invalid");
  expect(nameProject("D:/one", "a\u202eb")).toBe("invalid");
  expect(localStorage.getItem(catalogKey)).toBeNull();
  expect(registerProject("D:/one", "[[完了]]")).toBe("saved");
  expect(saved()[0].name).toBeUndefined();
});

it("読めない記録は控えを残してから作り直し、保存できないときは何も変えない", () => {
  localStorage.setItem(catalogKey, "{broken");
  expect(registerProject("D:/one")).toBe("saved");
  expect(saved()).toHaveLength(1);
  expect(Object.keys(localStorage).some((k) => k !== catalogKey && localStorage.getItem(k) === "{broken")).toBe(true);
  const before = localStorage.getItem(catalogKey);
  const heard = vi.fn();
  window.addEventListener(preferencesChanged, heard);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  expect(registerProject("D:/two")).toBe("failed");
  expect(localStorage.getItem(catalogKey)).toBe(before);
  expect(heard).not.toHaveBeenCalled();
  window.removeEventListener(preferencesChanged, heard);
});

it("前の版の会話も登録なしで出る。空のプロジェクトも残り、別フォルダの会話は元のプロジェクトに入る", () => {
  registerProject("D:/empty", "これから", 5);
  registerProject("d:/ONE", "ひとつ目", 1);
  const tree = { ...office("tree", "D:/trees/x", 30), worktree: { root: "D:/trees/x", source: "D:/one", branch: "b" } };
  const list = listProjects([office("a", "D:/one", 10), tree, office("b", "D:/two", 20), office("free", null, 40)], []);
  expect(list.map((p) => [p.name, p.named, p.conversations.map((o) => o.id)])).toEqual([
    ["ひとつ目", true, ["a", "tree"]], ["two", false, ["b"]], ["これから", true, []],
  ]);
  expect(projectAt(list, "D:\\ONE\\")?.name).toBe("ひとつ目");
  expect(projectAt(list, null)).toBeUndefined();
  registerProject("D:/plain");
  expect(listProjects([], [])).toContainEqual(expect.objectContaining({ name: "plain", named: false }));
  const same = [{ ...list[0], name: "two" }, list[1]];
  expect(projectTitle(same[1], same)).toBe("two · D:/two");
  expect(projectTitle(list[1], list)).toBe("two");
});

it("一覧から外した物は出さない。同じ場所で会話を始めたら、名前ごと戻る", () => {
  registerProject("D:/one", "ひとつ目");
  const closed = [{ id: "folder:d:/one", workspace: "D:/one", conversations: [office("a", "D:/one", 1)] }];
  expect(listProjects([office("b", "D:/two", 2)], closed).map((p) => p.name)).toEqual(["two"]);
  expect(listProjects([office("c", "D:/one", 3)], closed)).toMatchObject([{ name: "ひとつ目", conversations: [{ id: "c" }] }]);
});

it("場所を替えるとき、設定は写し、許可と既にある設定は変えない", () => {
  const key = (folder: string, section: "writer" | "mcp-added-claude") => sectionPreferenceKey(folder, section)!;
  localStorage.setItem(preferenceKey("D:/one")!, '{"prWriting":true}');
  localStorage.setItem(key("D:/one", "writer"), '{"a":1}');
  localStorage.setItem(key("D:/one", "mcp-added-claude"), '{"b":1}');
  localStorage.setItem(key("E:/new", "mcp-added-claude"), '{"own":1}');
  localStorage.setItem(projectStartKey("D:/one")!, '{"agent":{"provider":"codex","choice":{"model":"codex-default"}},"permission":"fullAuto"}');
  copyProjectPreferences("D:/one", "E:/new");
  expect(localStorage.getItem(preferenceKey("E:/new")!)).toBe('{"prWriting":true}');
  expect(localStorage.getItem(key("E:/new", "writer"))).toBe('{"a":1}');
  expect(localStorage.getItem(key("E:/new", "mcp-added-claude"))).toBe('{"own":1}');
  expect(localStorage.getItem(projectStartKey("E:/new")!)).toBe('{"agent":{"provider":"codex","choice":{"model":"codex-default"}},"permission":"ask"}');
  expect(localStorage.getItem(preferenceKey("D:/one")!)).toBe('{"prWriting":true}');
});

it("共通の設定が広い許可でも、場所を替えた後に前より広い許可で始めない", () => {
  localStorage.setItem(sharedStartKey, '{"permission":"fullAuto"}');
  localStorage.setItem(projectStartKey("D:/one")!, '{"permission":"ask"}');
  localStorage.setItem(projectStartKey("D:/plain")!, '{"agent":{"provider":"codex"}}');
  expect(startSelection(startSnapshot("D:/other"))?.level).toBe("full");
  copyProjectPreferences("D:/one", "E:/new");
  expect(startSelection(startSnapshot("E:/new"))?.level).toBe("ask");
  // 許可を決めていなかった場所は、替えた後も共通の設定のまま。
  copyProjectPreferences("D:/plain", "E:/plain");
  expect(localStorage.getItem(projectStartKey("E:/plain")!)).toBe('{"agent":{"provider":"codex"}}');
});

it("読めない設定が1つあっても、ほかの設定とキー割り当ては写す", () => {
  localStorage.setItem(projectStartKey("D:/one")!, "{broken");
  localStorage.setItem(preferenceKey("D:/one")!, '{"prWriting":true}');
  localStorage.setItem(shortcutKey("pc", "D:/one"), "[1]");
  localStorage.setItem(shortcutKey("mac", "D:/one"), "[2]");
  copyProjectPreferences("D:/one", "E:/new");
  expect(localStorage.getItem(projectStartKey("E:/new")!)).toBe("{broken");
  expect(localStorage.getItem(preferenceKey("E:/new")!)).toBe('{"prWriting":true}');
  expect([localStorage.getItem(shortcutKey("pc", "E:/new")), localStorage.getItem(shortcutKey("mac", "E:/new"))]).toEqual(["[1]", "[2]"]);
});

it("会話の無いプロジェクトには絞らず、足した会話が絞り込みで隠れるときは全部を出す", () => {
  registerProject("D:/empty");
  const list = listProjects([office("a", "D:/one", 1), office("r", "E:/", 2)], []);
  saveScope(projectAt(list, "D:/empty")!.key);
  expect(scopedProject(list)).toBeUndefined();
  saveScope(projectAt(list, "D:/one")!.key);
  expect(scopedProject(list)?.name).toBe("one");
  const heard = vi.fn();
  const stop = subscribeScope(heard);
  window.dispatchEvent(new StorageEvent("storage", { key: "unicrew.project.scope.v1" }));
  expect(heard).toHaveBeenCalledOnce();
  stop();
  revealProject("d:\\ONE");
  expect(readScope()).toBe(projectAt(list, "D:/one")!.key);
  revealProject("D:/two");
  expect(readScope()).toBe("");
  // ドライブの直下の会話も、一覧のその行として選ばれる。
  expect(projectAt(list, "E:\\")?.conversations[0].id).toBe("r");
});
