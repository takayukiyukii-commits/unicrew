// 試験用。Pi の RPC のうち、UNICREW が使う分だけをまねる。拡張は渡された物をそのまま動かす。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const extension = process.argv[process.argv.indexOf("--extension") + 1];
const { default: install } = await import(pathToFileURL(extension).href);
const say = (record) => process.stdout.write(JSON.stringify(record) + "\n");
const hooks = {}, waiting = new Map();
install({
  on: (event, run) => { hooks[event] = run; },
  getAllTools: () => ["read", "write", "bash"].map((name) => ({ name, sourceInfo: { source: "builtin", path: `builtin:${name}` } })),
});
let asked = 0;
const ctx = { ui: {
  setStatus: (statusKey, statusText) => say({ type: "extension_ui_request", id: "s", method: "setStatus", statusKey, statusText }),
  confirm: (title, message) => new Promise((done) => {
    const id = `ask-${++asked}`;
    waiting.set(id, done);
    say({ type: "extension_ui_request", id, method: "confirm", title, message });
  }),
} };
hooks.session_start({}, ctx);

async function use(toolName, input, act) {
  say({ type: "tool_execution_start", toolCallId: toolName, toolName, args: input });
  const verdict = await hooks.tool_call({ toolName, input }, ctx);
  if (verdict?.block) return say({ type: "tool_execution_end", toolCallId: toolName, toolName, result: { content: verdict.reason }, isError: true });
  await act();
  say({ type: "tool_execution_end", toolCallId: toolName, toolName, result: { content: toolName }, isError: false });
}

async function work() {
  await use("read", { path: "a" }, () => {});
  await use("write", { path: "a" }, () => {});
  await use("bash", { command: "beat" }, async () => {
    spawn(process.execPath, ["-e", "setInterval(() => require('fs').appendFileSync('beat.txt', '.'), 200)"], { stdio: "ignore" });
    while (!existsSync("beat.txt")) await new Promise((done) => setTimeout(done, 50));
    say({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "動かした" } });
    await new Promise(() => {});
  });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  const reply = (data) => say({ type: "response", id: request.id, command: request.type, success: true, data });
  if (request.type === "get_state") reply({ model: { id: "m" }, sessionFile: "/x.jsonl" });
  if (request.type === "prompt") { reply({ disposition: "started" }); void work(); }
  if (request.type === "extension_ui_response") waiting.get(request.id)?.(request.confirmed === true);
  if (request.type === "abort") { say({ type: "agent_settled" }); reply(); }
});
