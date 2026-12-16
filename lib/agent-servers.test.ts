import { afterEach, expect, it, vi } from "vitest";
import { activeExtra, extraCommonKey, extraName, extraSnapshot, extraValue, officeExtra, parseExtra,
  saveExtra, suggestExtra, type SavedExtra } from "./agent-servers";
import { mcpCommonKey, mcpKey, mcpSession } from "./agent-mcp";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { projectTarget } from "./project-preferences";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "Demo", workspace: "D:/main", now: 1 });
const project = projectTarget(office)!;
const before = () => extraSnapshot("codex", project.root);
const server = (enabled = false): SavedExtra => ({ id: crypto.randomUUID(), enabled, kind: "http", value: "https://example.test/mcp" });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("共通の追加登録を個別に使い、削除後に同じ名前で登録しても以前の許可を使わない", () => {
  const name = "uc-all-docs";
  const row = server();
  expect(saveExtra("codex", "shared", project, [office], before(), { [name]: row })).toBe("saved");
  expect(mcpKey(office, "codex")).toBeUndefined();
  expect(saveExtra("codex", "project", project, [office], before(), { [name]: { ref: row.id, enabled: true } })).toBe("saved");
  expect(officeExtra(office, "codex")).toEqual([{ name, value: row.value, kind: row.kind }]);
  expect(officeExtra(office, "codex-acp")).toEqual([]);
  expect(officeExtra(office, "claude")).toEqual([]);
  expect(officeExtra({ workspace: "D:/other" }, "codex")).toEqual([]);
  const tree = { ...office, workspace: "D:/checkout", worktree: { source: "D:/MAIN", root: "D:/checkout", branch: "work" } };
  expect(mcpKey(tree, "codex")).toBe(mcpKey(office, "codex"));
  expect(saveExtra("codex", "shared", project, [office], before(), {})).toBe("saved");
  expect(saveExtra("codex", "shared", project, [office], before(), { [name]: server() })).toBe("saved");
  expect(officeExtra(office, "codex")).toEqual([]);
});

it("共通の接続を一つのプロジェクトだけで止め、無効指定のある同名の接続先も止める", () => {
  const a = server(true);
  const b = server(true);
  expect(saveExtra("codex","shared",project,[office],before(),{ "uc-all-docs": a })).toBe("saved");
  expect(saveExtra("codex","project",project,[office],before(),{
    "uc-all-docs": { ref: a.id, enabled: false }, "uc-project-docs": b,
  })).toBe("saved");
  expect(officeExtra(office, "codex")?.map((r) => r.name)).toEqual(["uc-project-docs"]);
  expect(officeExtra({ workspace: "D:/other" }, "codex")?.map((r) => r.name)).toEqual(["uc-all-docs"]);
  localStorage.setItem(mcpCommonKey("codex"), '{"uc-project-docs":true}');
  expect(mcpSession(office, "codex")).toBeNull();
});

it("登録名・URL・実行ファイル以外の指定を受け取らない", () => {
  for (const s of ["", "x.y", "1", "A", "_a", "x y", "a".repeat(33)]) expect(extraName("project", s)).toBeNull();
  expect(extraName("project", "a_2-b")).toBe("uc-project-a_2-b");
  expect(suggestExtra("shared", "TEST", new Set(["uc-all-test", "uc-all-test-2"]))).toBe("test-3");
  expect(suggestExtra("shared", "1?".repeat(60), new Set())).toBe("server");
  expect(extraValue("http","https://example.test")).toBe("https://example.test/");
  expect(extraValue("http","http://127.0.0.1:9011/mcp")).toBeTruthy();
  expect(extraValue("http","http://[::1]:9011/mcp")).toBeTruthy();
  for (const url of ["https://name@host.test","http://other.test","https://a/?foo=bar","https://a/#x","https://a/b%2F",
    "https://host/a/../b","https://host/x\n", "https://host/$key", "data:text/html,test", "file:///x","http://127.1","http://localhost.server/test"]) {
    expect(extraValue("http",url)).toBeNull();
  }
  for (const file of ["tool.exe", "../bin", "C:/bin/a.bat", "C:/bin/../x.exe","//server/test", "\\\\host\\path", "C:/x.cmd", "/usr/bin/\u202Exe", "D:/f:alt.exe"]) {
    expect(extraValue("stdio",file)).toBeNull();
  }
  for (const f of ["C:/Program Files/Example/tool.exe", "D:\\例\\tool.exe", "/opt/MCP/tool"]) expect(extraValue("stdio", f)).toBe(f);
  for (const r of [{ ...server(), args: ["a"] }, { ...server(), headers: {} }, { ...server(), id: "bad" },
    { ...server(), enabled: "true" }, { ...server(), kind: "shell" }, { ...server(), value: "https://x.test/?k=1" },
    { ref: crypto.randomUUID(), enabled: true }]) {
    expect(parseExtra(JSON.stringify({"uc-all-demo": r}), "shared")).toBeNull();
  }
});

it("件数を守り、端末と作業場所の競合、保存失敗、読み取り失敗を検出する", () => {
  const snap = before();
  const many = Object.fromEntries(Array.from({ length: 9 }, (_,i) => ["uc-all-test-"+i, server(true)]));
  expect(activeExtra({ shared: JSON.stringify(many), project: null })).toBeNull();
  expect(saveExtra("codex","shared",project,[office],snap,many)).toBe("limit");
  expect(saveExtra("codex","project",project,[],snap,{})).toBe("missing");
  expect(saveExtra("codex","shared",project,[office],snap,{"uc-all-test":server()})).toBe("saved");
  expect(saveExtra("codex","project",project,[office],snap,{"uc-project-x":server()})).toBe("conflict");
  localStorage.setItem(extraCommonKey("codex"), "broken");
  expect(officeExtra(office,"codex")).toBeNull();
  expect(saveExtra("codex","shared",project,[office],before(),{})).toBe("invalid");
  expect(saveExtra("codex","shared",project,[office],before(),{},true)).toBe("saved");
  expect(Object.values(localStorage)).toContain("broken");
  vi.spyOn(Storage.prototype,"setItem").mockImplementation(() => { throw Error("full"); });
  expect(saveExtra("codex","shared",project,[office],before(),{"uc-all-test":server()})).toBe("failed");
});
