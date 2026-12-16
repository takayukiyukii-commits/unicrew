/** Claude のつなぎ方（計画 4.7）。未指定は SDK。src-tauri/src/providers/claude_sdk.rs と同じ名前。 */
export const CLAUDE_CONNECTIONS = ["sdk", "cli"] as const;
export type ClaudeConnection = typeof CLAUDE_CONNECTIONS[number];

export function isClaudeConnection(value: unknown): value is ClaudeConnection {
  return CLAUDE_CONNECTIONS.some((name) => value === name);
}

export function connectionFor(provider: string, value: unknown): ClaudeConnection | undefined {
  if (provider !== "claude") return undefined;
  // 読めない保存値は既定（SDK）に戻す。どちらでも同じ枠・同じ道具で動く。
  return isClaudeConnection(value) ? value : "sdk";
}

export type ConnectionStatus = { bridge: boolean; node: boolean; claude: boolean; last: ClaudeConnection | null; reason: string | null };

export function readStatus(raw: unknown): ConnectionStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.bridge !== "boolean" || typeof v.node !== "boolean" || typeof v.claude !== "boolean") return null;
  return { bridge: v.bridge, node: v.node, claude: v.claude,
    last: isClaudeConnection(v.last) ? v.last : null, reason: typeof v.reason === "string" ? v.reason : null };
}
