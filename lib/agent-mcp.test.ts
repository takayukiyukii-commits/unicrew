import { afterEach, expect, it, vi } from "vitest";
import { mcpCommonKey, mcpList, mcpSnapshot, parseMcpRules, resolveMcp, saveMcpRules, validServer } from "./agent-mcp";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { projectTarget, sectionPreferenceKey } from "./project-preferences";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "Demo", workspace: "D:/main", now: 1 });
const project = projectTarget(office)!;
const snap = () => mcpSnapshot("codex", project.root);
const key = sectionPreferenceKey(project.root, "mcp-codex")!;
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("CLI とプロジェクトをまたいで同名の接続先を切り替えない", () => {
  expect(saveMcpRules("codex", "shared", project, [office], snap(), { repo: true, docs: true })).toBe("saved");
  expect(saveMcpRules("codex", "project", project, [office], snap(), { docs: false, DOCS: true })).toBe("saved");
  expect(mcpList(office, "codex")).toEqual(["DOCS", "repo"]);
  expect(mcpList(office, "claude")).toEqual([]);
  expect(mcpList(office, "codex-acp")).toEqual([]);
  expect(mcpList({ workspace: "D:/other" }, "codex")).toEqual(["docs", "repo"]);
  const worktree = { ...office, workspace: "D:/work", worktree: { source: "D:/MAIN", root: "D:/work", branch: "test" } };
  expect(mcpList(worktree, "codex")).toEqual(["DOCS", "repo"]);
  expect(saveMcpRules("codex", "project", project, [office], snap(), {})).toBe("saved");
  expect(localStorage.getItem(key)).toBeNull();
  expect(mcpList(office, "codex")).toEqual(["docs", "repo"]);
});

it("設定を同時に変更した場合、作業場所を切り替えた場合に別の値を上書きしない", () => {
  const before = snap();
  expect(saveMcpRules("codex", "project", project, [], before, { x: true })).toBe("missing");
  expect(saveMcpRules("codex", "project", undefined, [office], before, { x: true })).toBe("missing");
  expect(saveMcpRules("codex", "shared", project, [], before, { x: true })).toBe("saved");
  expect(saveMcpRules("codex", "project", project, [office], before, { a: false })).toBe("conflict");
  expect(saveMcpRules("codex", "shared", project, [], before, {})).toBe("conflict");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("full"); });
  expect(saveMcpRules("codex", "project", project, [office], snap(), { y: true })).toBe("failed");
  expect(mcpList(office, "codex")).toEqual(["x"]);
});

it("名前を設定の一部と間違えず、CLI ごとの書式で扱う", () => {
  for (const value of ["dashboard.", "mcp.env", "fake:local"]) {
    expect(validServer("codex", value)).toBe(false);
    expect(validServer("claude", value)).toBe(true);
  }
  for (const name of ["", "tool a", "a'.foo", "a'","x=true","a%","a?","a;","a\n","constructor","__proto__","x".repeat(101)]) {
    expect(validServer("codex", name)).toBe(false);
    expect(validServer("claude", name)).toBe(false);
  }
  for (const raw of ["", "x", "true", "[]", '{"a":1}', '{"a":{}}', '{"a":null}', undefined]) expect(parseMcpRules("codex", raw)).toBeNull();
  expect(resolveMcp("codex", { shared: '{"a":false}', project: null })).toBeNull();
  expect(parseMcpRules("codex", '{"a":false}', "shared")).toBeNull();
  localStorage.setItem(mcpCommonKey("codex"), '{"a":false}');
  expect(saveMcpRules("codex", "shared", undefined, [], snap(), {})).toBe("invalid");
  expect(saveMcpRules("codex", "shared", undefined, [], snap(), {}, true)).toBe("saved");
  expect(Object.values(localStorage)).toContain('{"a":false}');
  const many = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["s"+i, true]));
  expect(saveMcpRules("codex", "shared", undefined, [], snap(), many)).toBe("saved");
  expect(saveMcpRules("codex", "project", project, [office], snap(), { extra: true })).toBe("limit");
});

it("壊れた接続先を読んだときは止める。復旧時だけ控えを残す", () => {
  for (const [scope, id] of [["project", key], ["shared", mcpCommonKey("codex")]] as const) {
    localStorage.setItem(id, "broken");
    expect(mcpList(office, "codex")).toBeNull();
    expect(mcpList(office, "claude")).toEqual([]);
    expect(saveMcpRules("codex", scope, project, [office], snap(), {})).toBe("invalid");
    expect(saveMcpRules("codex", scope, project, [office], snap(), {}, true)).toBe("saved");
    expect(localStorage.getItem(id)).toBeNull();
    expect(Object.values(localStorage)).toContain("broken");
  }
});
