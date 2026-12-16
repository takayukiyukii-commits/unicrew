#!/usr/bin/env node
// Claude をつなぐ SDK のつなぎ役（npm run build:claude-sdk の出力）が、用意のできた合図を出すところまで動くかを見る。
// 失敗で終わった返事を1回だけ知らせることも見る。AI にはつながない。Claude の代わりに、下の部品を指定する。
// --selftest は、壊れたつなぎ役を見分けられるかを先に確かめる。
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bridge = join(root, "src-tauri", "resources", "claude-sdk", "bridge.mjs");
// 合図の文字は Rust 側が正本。ずれると、いつも CLI で動いてしまう。
const ready = /const READY: &str = r#"(.+?)"#;/.exec(readFileSync(join(root, "src-tauri", "src", "providers", "claude_sdk.rs"), "utf8"))?.[1];
if (!ready) throw new Error("claude_sdk.rs の READY を読めません");
const temp = mkdtempSync(join(tmpdir(), "unicrew-claude-sdk-"));

// 依頼を受けたら、失敗の結果を返して終わる。
const FAILING = `import { createInterface } from "node:readline";
const say = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const value = JSON.parse(line);
  if (value.type === "control_request") say({ type: "control_response", response: { subtype: "success", request_id: value.request_id, response: {} } });
  if (value.type !== "user") return;
  say({ type: "result", subtype: "success", is_error: true, result: "limit", session_id: "s", uuid: "u" });
  setTimeout(() => process.exit(1), 200);
});
`;

/** 最初の1行が合図で、失敗の知らせが1回だけなら空文字、違えば理由。 */
function check(script) {
  const claude = join(temp, "claude.mjs");
  writeFileSync(claude, FAILING);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => finish(`20秒待っても終わらない: ${out.slice(0, 300)}`), 20_000);
    const finish = (problem) => {
      clearTimeout(timer);
      child.stdin.end();
      child.kill();
      resolve(problem);
    };
    child.stdin.on("error", () => {});
    child.stderr.on("data", (data) => { err += data; });
    let greeted = false;
    child.stdout.on("data", (data) => {
      out += data;
      if (greeted || !out.includes("\n")) return;
      greeted = out.startsWith(ready + "\n");
      if (greeted) child.stdin.write('{"type":"user","message":{"role":"user","content":"test"}}\n');
      else finish(`最初の1行が違う: ${out.slice(0, 300)}`);
    });
    child.on("close", (code) => {
      const told = out.split("\n").filter((line) => /"is_error":true|unicrew_bridge_error/.test(line)).length;
      finish(!greeted ? `合図の前に終わった（${code}）: ${(out + err).slice(0, 600)}` : told === 1 ? "" : `失敗の知らせが ${told} 回: ${out.slice(0, 900)}`);
    });
    child.stdin.write(JSON.stringify({ type: "unicrew_start", claude, argv: ["-p", "--verbose"], apps: false }) + "\n");
  });
}

try {
  if (process.argv.includes("--selftest")) {
    for (const [name, code] of [["ended", ""], ["broken", "import 'no-such-package';"],
      ["other", "process.stdin.resume(); console.log('{\"type\":\"unicrew_bridge_error\"}');"]]) {
      const script = join(temp, `${name}.mjs`);
      writeFileSync(script, code);
      if (!await check(script)) throw new Error(`selftest: ${name} を見分けられません`);
    }
  }
  const problem = await check(bridge);
  if (problem) throw new Error(problem);
  console.log("claude-sdk: OK", ready);
} finally {
  // Windows では、止めた直後の部品がまだファイルを持っていることがある。
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
