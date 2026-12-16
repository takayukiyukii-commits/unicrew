// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 原本：T3 Code 64fe9a63 の packages/provider-pi/src/server/mcpExtensionSource.ts（tool_call の確認と組み込みの道具の見分け）
//
// Pi は既定で確認なしに道具を使う。読むだけの道具のほかは、使う前に UNICREW の許可の画面に聞く。
// Pi に渡す拡張なので、Pi の部品も UNICREW の部品も読み込まない。

interface Tool {
  name: string;
  sourceInfo?: { source?: string; path?: string };
}
interface Context {
  signal?: AbortSignal;
  ui: {
    setStatus(key: string, text: string): void;
    confirm(title: string, message: string, options?: { signal?: AbortSignal }): Promise<boolean>;
  };
}
interface ToolCall {
  toolName: string;
  input: unknown;
}
type Verdict = { block: true; reason: string } | undefined;
interface Pi {
  on(event: "session_start", run: (event: unknown, ctx: Context) => void): void;
  on(event: "tool_call", run: (event: ToolCall, ctx: Context) => Promise<Verdict>): void;
  getAllTools?(): Tool[];
}

const READ_ONLY = new Set(["read", "grep", "find", "ls"]);
/** 1行の上限（pi.rs の MAX_LINE）に、文字の置き換えで膨らんでも収まる長さ。 */
const MAX_INPUT = 500_000;
/** 全体が長すぎるときの、1項目の上限。 */
const MAX_FIELD = 50_000;

/** 名前だけでは決めない。ほかの拡張が同じ名前で置き換えた道具は、読むだけとは限らない。 */
function isBuiltin(pi: Pi, name: string): boolean {
  return (pi.getAllTools?.() ?? []).some((tool) => tool.name === name && tool.sourceInfo?.source === "builtin" &&
    (tool.sourceInfo.path === `builtin:${name}` || tool.sourceInfo.path === `<builtin:${name}>`));
}

/** 切ったことを先頭に書く。文字の途中（2つで1文字になる組の前半）では切らない。 */
function head(text: string, max: number): string {
  if (text.length <= max) return text;
  return `(Only the first ${max} of ${text.length} characters are shown)\n${text.slice(0, max).replace(/[\ud800-\udbff]$/, "")}`;
}

function describe(input: unknown): string {
  const text = JSON.stringify(input) ?? "";
  if (text.length <= MAX_INPUT || typeof input !== "object" || input === null) return head(text, MAX_INPUT);
  // 長い項目だけを切り、場所などの短い項目は残す。画面は JSON の項目を見て説明を作る。
  const parts = Object.entries(input).map(([key, value]) => {
    const whole = typeof value === "string" ? value : JSON.stringify(value) ?? "";
    return [key, whole.length <= MAX_FIELD ? value : head(whole, MAX_FIELD)];
  });
  const short = JSON.stringify(Object.fromEntries(parts));
  return short.length <= MAX_INPUT ? short : head(text, MAX_INPUT);
}

export default function permissionGate(pi: Pi): void {
  // この合図が届くまで、UNICREW は依頼を送らない。
  pi.on("session_start", (_event, ctx) => ctx.ui.setStatus("unicrew-permission-gate", "ready:1"));
  pi.on("tool_call", async (event, ctx) => {
    try {
      if (READ_ONLY.has(event.toolName) && isBuiltin(pi, event.toolName)) return undefined;
      const allowed = await ctx.ui.confirm(event.toolName, describe(event.input), { signal: ctx.signal });
      if (allowed === true) return undefined;
    } catch {
      return { block: true, reason: "This action was blocked because the user could not be asked." };
    }
    return { block: true, reason: "The user did not allow this action." };
  });
}
