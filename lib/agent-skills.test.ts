import { afterEach, expect, it, vi } from "vitest";
import { disabledSkills, effectiveSkills, parseSkillRules, saveSkills, setSkillChoice, skillChoice, skillList, skillPreferences,
  skillSnapshot, validSkillName } from "./agent-skills";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { projectTarget, sectionPreferenceKey } from "./project-preferences";
import { skillQuery, skillsForMenu, slashSkills } from "./office/skill-menu";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "Sample", workspace: "D:/main", now: 1 });
const target = projectTarget(office)!;
const snap = () => skillSnapshot(target.root);
const key = sectionPreferenceKey(target.root, "skills")!;
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("共通・プロジェクト・別作業場所を分け、CLI 側の設定に戻す", () => {
  expect(saveSkills("shared", undefined, [], snap(), { a: true, b: true })).toBe("saved");
  expect(saveSkills("project", target, [office], snap(), { A: false, X: true })).toBe("saved");
  expect(effectiveSkills(snap())).toEqual(["X", "b"]);
  const folder = "D:/tmp";
  const tree = { ...office, workspace: folder, worktree: { source: target.root, branch: "a", root: folder } };
  for (const provider of ["claude", "codex"]) {
    expect(skillList(tree, provider)).toEqual(["X", "b"]);
    expect(skillList({ workspace: "d:\\MAIN" }, provider)).toEqual(["X", "b"]);
    expect(skillList({ workspace: "D:/other" }, provider)).toEqual(["a", "b"]);
  }
  expect(skillList(office, "gemini")).toEqual([]);
  expect(saveSkills("project", target, [office], snap(), {})).toBe("saved");
  expect(localStorage.getItem(key)).toBeNull();
  expect(skillList(office, "claude")).toEqual(["a", "b"]);
  expect(saveSkills("shared", target, [office], snap(), {})).toBe("saved");
  expect(localStorage.getItem(skillPreferences)).toBeNull();
});

it("設定の競合、作業場所変更、保存失敗で設定を戻さない", () => {
  const first = snap();
  expect(saveSkills("project", target, [], first, { a: true })).toBe("missing");
  expect(saveSkills("project", target, [{ ...office, workspace: "D:/else" }], first, { a: true })).toBe("missing");
  expect(saveSkills("project", target, [office], first, { b: true })).toBe("saved");
  expect(saveSkills("shared", target, [office], first, { a: true })).toBe("conflict");
  expect(saveSkills("project", target, [office], first, {})).toBe("conflict");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("capacity"); });
  expect(saveSkills("shared", target, [office], snap(), { a: true })).toBe("failed");
  expect(effectiveSkills(snap())).toEqual(["b"]);
});

it("壊れたデータは止めて、明示して戻す時だけ控えを残す", () => {
  for (const [scope, id] of [["project", key], ["shared", skillPreferences]] as const) {
    localStorage.setItem(id, "invalid");
    expect(skillList(office, "claude")).toBeNull();
    expect(saveSkills(scope, target, [office], snap(), {})).toBe("invalid");
    expect(localStorage.getItem(id)).toBe("invalid");
    expect(saveSkills(scope, target, [office], snap(), {}, true)).toBe("saved");
    expect(localStorage.getItem(id)).toBeNull();
    expect(Object.values(localStorage)).toContain("invalid");
  }
});

it("スキルを同じ名前で上書きし、余分な文字と大きすぎる一覧を通さない", () => {
  expect(disabledSkills({ Name: true }, { name: true })).toEqual(["Name"]);
  expect(setSkillChoice({ name: true }, "Name", "cli")).toEqual({ Name: false });
  expect(setSkillChoice({ name: true }, "Name", "inherit")).toEqual({});
  expect(skillChoice({ name: false }, "Name")).toBe("cli");
  expect(skillChoice({ a: true }, "A")).toBe("off");
  for (const n of ["", "x ", "%X%", "$X", "a::x", "a,", "a'b", 'a"b', "x=0", "a/1", "\u200b", "..", "a\n", "__proto__", "constructor", "信".repeat(43)]) expect(validSkillName(n)).toBe(false);
  expect(validSkillName("task:調査-1")).toBe(true);
  for (const value of ["[]", "true", '{"name":1}', '{"__proto__":true}', '{"a":true,"A":false}', undefined]) expect(parseSkillRules(value)).toBeNull();
  const names = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ["skill" + i, true]));
  expect(parseSkillRules(JSON.stringify(names))).toBeTruthy();
  expect(disabledSkills(names, { more: true })).toBeNull();
  expect(saveSkills("shared", target, [office], snap(), names)).toBe("saved");
  expect(saveSkills("project", target, [office], snap(), { more: true })).toBe("limit");
});

it("スラッシュは文頭だけ。手入力禁止、オフ、同じコマンドを除外。$ の候補と別に切り替える", () => {
  for (const text of ["/2", "/data/path", "/first arg", "test /abc", "//", "/d\n", "/$1"]) expect(skillQuery(text, true, "codex")).toBeUndefined();
  expect(skillQuery("/", false, "claude")).toBeUndefined();
  expect(skillQuery("/", true, "codex-acp")).toBeUndefined();
  expect(skillQuery(" /調査", true, "claude")).toBe("調査");
  expect(skillQuery("/", true, "codex")).toBe("");
  const list = { entries: ["clear", "abc", "abc", "secret", "hide"].map((name, i) =>
    ({ name, kind: i === 2 ? "project" as const : "user" as const, userInvocable: name !== "secret" })), truncated: false };
  expect(slashSkills(list, ["hIde"], "")).toEqual([{ name: "abc", kind: "project", userInvocable: true }]);
  expect(slashSkills(list, [], undefined)).toEqual([]);
  expect(skillsForMenu(list, ["hide"]).entries.map((v) => v.name)).toEqual(["clear", "abc", "abc"]);
  expect(skillsForMenu(list, null).entries).toEqual([]);
  expect(list.entries.length).toBe(5);
});
