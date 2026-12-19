// UNICREW の Claude を Agent SDK で動かすつなぎ役。Rust とは CLI と同じ stream-json の行でやり取りする。
// 1行目に {"type":"unicrew_start","claude":"<本人が入れた claude>","argv":[...]} を受け取る。
// ログイン情報は読まない・持たない。Claude は本人の PC で本人が入れた claude を起動するだけ。
import { query, type PermissionUpdate, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Apps, type AppSession } from "./apps";
import { permissionResult, translate } from "./args";

type Waiting = { input: Record<string, unknown>; resolve: (reply: unknown) => void };
const waiting = new Map<string, Waiting>();
const queue: SDKUserMessage[] = [];
let wake: (() => void) | null = null;
let ended = false;
// 失敗の結果を渡したあと、次の依頼がまだ無い。Claude がそのまま終わっても、同じ失敗をもう一度知らせない。
let told = false;
let apps: Apps | null = null;
const abort = new AbortController();

const write = (value: unknown) => process.stdout.write(JSON.stringify(value) + "\n");
const fail = (message: string) => {
  write({ type: "unicrew_bridge_error", message });
  process.exitCode = 1;
};

async function* prompts(): AsyncGenerator<SDKUserMessage> {
  while (true) {
    const next = queue.shift();
    if (next) { told = false; yield next; continue; }
    if (ended) return;
    await new Promise<void>((resolve) => { wake = resolve; });
    wake = null;
  }
}

function stopAll() {
  ended = true;
  apps?.close();
  wake?.();
  for (const [, ask] of waiting) ask.resolve({ behavior: "deny", message: "Stopped" });
  waiting.clear();
  abort.abort();
}

async function run(start: { claude: string; argv: string[]; apps: boolean }) {
  const t = translate(start.argv);
  const append = t.appendFile !== undefined ? readFileSync(t.appendFile, "utf8") : t.append;
  const session = query({
    prompt: prompts(),
    options: {
      pathToClaudeCodeExecutable: start.claude,
      cwd: process.cwd(),
      abortController: abort,
      systemPrompt: { type: "preset", preset: "claude_code", ...(append ? { append } : {}) },
      ...(t.resume ? { resume: t.resume } : {}),
      ...(t.permissionMode ? { permissionMode: t.permissionMode } : {}),
      ...(t.allowedTools ? { allowedTools: t.allowedTools } : {}),
      ...(t.promptSuggestions ? { promptSuggestions: true } : {}),
      extraArgs: t.extraArgs,
      // Claude の stderr は Rust 側の読み取り（起動の失敗・再開できない等の知らせ）にそのまま渡す。
      stderr: (data: string) => { process.stderr.write(data); },
      // 画面を出せることを Claude に伝えると、Claude が接続先の MCP にも伝える（追補636）。
      env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "unicrew", ...(start.apps ? { CLAUDE_CODE_MCP_APPS_HOST: "1" } : {}) },
      ...(t.ask ? {
        // 公式の確認欄は、操作1回の二択だけを本人の画面まで渡す。
        // ログイン用URL・自由入力・以後の許可はここでは扱わない。
        onElicitation: (request, options) => new Promise((resolve) => {
          const id = options.requestId;
          if (!id || options.signal.aborted || waiting.has(id) || request.url ||
              (request.mode && request.mode !== "form")) return resolve({ action: "decline" });
          const cancel = () => { if (waiting.delete(id)) resolve({ action: "decline" }); };
          waiting.set(id, { input: {}, resolve: (reply) => {
            options.signal.removeEventListener("abort", cancel);
            const result = reply as { action?: string; content?: { approval_choice?: string } } | undefined;
            const choice = result?.content?.approval_choice;
            if (result?.action === "accept" && (choice === "DENY_ONCE" || choice === "ALLOW_ONCE")) {
              resolve({ action: "accept", content: { approval_choice: choice } });
            } else resolve({ action: "decline" });
          } });
          options.signal.addEventListener("abort", cancel, { once: true });
          write({ type: "control_request", request_id:id, request: {
            subtype: "elicitation", mcp_server_name: request.serverName, mode: "form",
            message: request.message, requested_schema: request.requestedSchema,
          } });
        }),
        canUseTool: (toolName: string, input: Record<string, unknown>,
          options: { signal: AbortSignal; suggestions?: PermissionUpdate[]; toolUseID: string; requestId: string;
            matchedAskRule?: unknown; checkedCallAskOnly?: boolean }) =>
          new Promise((resolve) => {
            // 画面からの呼び出しは UNICREW の画面で聞いてある。ここでは会話の許可として聞き直さない。
            const own = apps?.decide(options.toolUseID, toolName, input, options.checkedCallAskOnly === true && !options.matchedAskRule);
            if (own) return resolve(own === "allow" ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "Not confirmed" });
            const id = options.requestId;
            waiting.set(id, { input, resolve: (reply) => resolve(permissionResult(reply, input)) });
            options.signal.addEventListener("abort", () => {
              if (waiting.delete(id)) resolve({ behavior: "deny", message: "Stopped" });
            }, { once: true });
            write({ type: "control_request", request_id: id, request: {
              subtype: "can_use_tool", tool_name: toolName, input, tool_use_id: options.toolUseID,
              ...(options.suggestions ? { permission_suggestions: options.suggestions } : {}),
            } });
          }),
      } : {}),
    },
  });
  // 利用者の依頼を受け取る用意ができた。この1行が出ないときは、Rust 側が CLI で始め直す（claude_sdk.rs の READY）。
  write({ type: "unicrew_ready" });
  if (start.apps) apps = new Apps(session as unknown as AppSession, write);
  for await (const message of session) {
    if (apps?.quiet(message)) continue;
    write(message);
    if (message.type === "result") told = message.is_error;
    await apps?.after(message);
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let started = false;
lines.on("line", (line) => {
  if (!line.trim()) return;
  let value: Record<string, unknown>;
  try { value = JSON.parse(line); } catch { return fail("INPUT_INVALID"); }
  if (!started) {
    if (value.type !== "unicrew_start" || typeof value.claude !== "string" || !Array.isArray(value.argv)
      || !value.argv.every((a) => typeof a === "string")) return fail("START_INVALID");
    started = true;
    run({ claude: value.claude, argv: value.argv as string[], apps: value.apps === true })
      // 入力を閉じて止めたときの中断は失敗として知らせない。
      .catch((error: unknown) => abort.signal.aborted || told || fail(error instanceof Error ? error.message : "SDK_FAILED"))
      // 書きかけの行を流し切ってから終わる。
      .finally(() => process.stdout.write("", () => process.exit()));
    return;
  }
  if (apps?.receive(value)) return;
  if (value.type === "user") {
    queue.push({ parent_tool_use_id: null, session_id: "", ...value } as SDKUserMessage);
    wake?.();
  } else if (value.type === "control_response") {
    const response = value.response as { request_id?: unknown; response?: unknown } | undefined;
    const id = typeof response?.request_id === "string" ? response.request_id : "";
    const ask = waiting.get(id);
    if (ask) { waiting.delete(id); ask.resolve(response?.response); }
  }
});
// 入力を閉じた＝停止。CLI と違い、動いている依頼も止めて Claude を終わらせる。
lines.on("close", () => { if (started) stopAll(); else process.exit(); });
