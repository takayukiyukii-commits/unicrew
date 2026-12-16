#!/usr/bin/env node
// Claude をつなぐ SDK のつなぎ役を1ファイルにまとめ、Tauri の同梱物に置く。
// 出力は Anthropic の条件の部品を含むので、公開リポジトリには入れない（.gitignore）。
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "src-tauri", "resources", "claude-sdk");
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [join(root, "sidecar", "claude-sdk", "bridge.ts")],
  outfile: join(out, "bridge.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  // 実行時に本人の claude を指定するので、OS ごとの本体（optional の別パッケージ）は入れない。
  external: ["@anthropic-ai/claude-agent-sdk-*"],
  banner: { js: "import { createRequire as __unicrewRequire } from 'node:module'; const require = __unicrewRequire(import.meta.url);" },
  legalComments: "eof",
  logLevel: "warning",
});
const sdk = join(root, "node_modules", "@anthropic-ai", "claude-agent-sdk");
copyFileSync(join(sdk, "LICENSE.md"), join(out, "LICENSE-claude-agent-sdk.md"));
// この SDK が前提にする claude の版。これより古い claude は Rust 側が CLI で動かす。
const { version, claudeCodeVersion } = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(claudeCodeVersion ?? "")) throw new Error("claudeCodeVersion を読めません");
writeFileSync(join(out, "bridge.json"), JSON.stringify({ sdk: version, claude_min: claudeCodeVersion }) + "\n");
console.log("claude-sdk:", join(out, "bridge.mjs"));
