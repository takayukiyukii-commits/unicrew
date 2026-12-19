// 端末で事前に登録する連携は、CLIが持つ設定のうち公式アドレスと一致するものだけを案内する。
import { validServer, type McpNames, type McpProvider } from "./agent-mcp";
import { extraValue, type ExtraServer } from "./agent-servers";
import { isTauri } from "./tauri";

export const connections = {
  docs: {
    name: "Google Docs",
    value: "https://docsmcp.googleapis.com/mcp/v1",
    guide: "https://developers.google.com/workspace/guides/configure-mcp-servers",
  },
  slack: {
    name: "Slack",
    value: "https://mcp.slack.com/mcp",
    guide: "https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/",
  },
} as const;
export type Connector = keyof typeof connections;
export type AccountAction = "login" | "logout";
export type ServerAccess = { provider: McpProvider; server: ExtraServer; registered: boolean };

export function readyService(provider: McpProvider, data: McpNames, kind: Connector): ServerAccess[] {
  if (!data.canAdd || data.partial || !Object.hasOwn(connections, kind)) return [];
  const names = Object.keys(data.entries);
  return names.flatMap(name => {
    const row = data.entries[name];
    if (row.service !== kind || !row.user || row.project || row.disabledInCli ||
        !validServer(provider, name) || !/^[a-zA-Z0-9]/.test(name) ||
        names.some(other => other !== name && other.toLowerCase() === name.toLowerCase())) return [];
    return [{ provider, server: { name, kind: "http", value: connections[kind].value }, registered: true }];
  });
}

export function addedService(provider: McpProvider, server: ExtraServer): ServerAccess | null {
  if (server.kind !== "http" || !/^uc-(all|project)-[a-z][a-z0-9_-]{0,31}$/.test(server.name) ||
      !server.value.startsWith("https://") || extraValue("http", server.value) !== server.value ||
      Object.values(connections).some(item => item.value === server.value)) return null;
  return { provider, server: { name: server.name, kind: "http", value: server.value }, registered: false };
}

export async function requestAccount(access: ServerAccess, action: AccountAction, current: () => boolean) {
  if (!isTauri()) return "connector.failed";
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    if (!current()) return "connector.changed";
    await invoke("agent_mcp_auth", { request: { ...access, action } });
    return action === "login" ? "connector.signedIn" : "connector.signedOut";
  } catch (error) {
    switch (String(error)) {
      case "MCP_AUTH_CHANGED": return "connector.changed";
      case "MCP_AUTH_BUSY": return "connector.busy";
      case "MCP_DECLINED": return "connector.cancelled";
      default: return "connector.failed";
    }
  }
}
