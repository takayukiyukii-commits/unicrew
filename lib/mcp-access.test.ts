// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { addedService, connections, readyService, requestAccount } from "./mcp-access";
import type { McpNames } from "./agent-mcp";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./tauri", () => ({ isTauri: () => true }));
const server = { kind: "http" as const, name: "uc-all-meeting", value: "https://example.test/mcp" };
const row = { user: true, project: false, disabledInCli: false, service: "docs" as const };
const names: McpNames = { canAdd: true, partial: false, entries: { first: row } };
beforeEach(() => invoke.mockReset());

it("CLIで登録した接続先は、公式アドレス1件だけを確認対象にする", () => {
  expect(readyService("codex", names, "docs")).toEqual([{ provider: "codex", registered: true,
    server: { kind: "http", name: "first", value: connections.docs.value } }]);
  for (const changed of [
    { ...names, partial: true }, { ...names, canAdd: false }, { ...names, entries: { first: row, FIRST: row } },
    { ...names, entries: { first: { ...row, user: false } } },
    { ...names, entries: { first: { ...row, project: true } } },
    { ...names, entries: { first: { ...row, disabledInCli: true } } },
  ]) expect(readyService("claude", changed, "docs")).toEqual([]);
  expect(readyService("claude", names, "slack")).toEqual([]);
});

it("手元のプログラムと認証情報を含むURLは対象にしない", () => {
  for (const value of ["http://127.0.0.1:3000/mcp", "https://example.test/mcp?q=1",
    connections.slack.value, connections.docs.value, "https://user@example.test/mcp", "https://example.test/a#b"]) {
    expect(addedService("codex", { ...server, value })).toBeNull();
  }
  expect(addedService("claude", { ...server, kind: "stdio" })).toBeNull();
  expect(addedService("claude", { ...server, name: "existing" })).toBeNull();
});

it("元の画面を閉じた回を送り直さず、登録IDと不要な値を本体に渡さない", async () => {
  const source = { ...server, extra: "private-test" };
  const access = addedService("claude", source)!;
  expect(await requestAccount(access, "login", () => false)).toBe("connector.changed");
  expect(invoke).not.toHaveBeenCalled();
  invoke.mockRejectedValueOnce("MCP_DECLINED").mockRejectedValueOnce("private-test").mockResolvedValueOnce(null);
  expect(await requestAccount(access, "login", () => true)).toBe("connector.cancelled");
  expect(await requestAccount(access, "login", () => true)).toBe("connector.failed");
  expect(await requestAccount(access, "logout", () => true)).toBe("connector.signedOut");
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith("agent_mcp_auth", { request: { provider: "claude", action: "logout", server, registered: false } });
});
