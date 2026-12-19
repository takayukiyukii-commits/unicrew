#!/usr/bin/env node
// 起動済みの製品・開発サーバー・他のプロセスには触れない。
// 画面の書き出し先は Next.js が管理する。競合時はビルドだけを止める。
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
function build() {
  for (const file of ["app/api", "app/_api_tauri_backup", ".next", "out"]) {
    const entry = fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
    if (entry && (file.startsWith("app/") || !entry.isDirectory() || entry.isSymbolicLink())) {
      throw new Error(`${file} を保護するため中断しました。配布用の空の作業先でやり直してください。`);
    }
  }
  const env = { ...process.env, UNICREW_TAURI: "1", NEXT_PUBLIC_UNICREW_PACKAGED: "1" };
  // 画面・同梱するつなぎ役・古い macOS の構文検査はすべて必須。
  for (const args of [
    [require.resolve("next/dist/bin/next"), "build"],
    [path.join(__dirname, "build_claude_sdk.mjs")],
    [path.join(__dirname, "verify_webkit_compat.mjs"), path.join(root, "out")],
  ]) {
    const result = spawnSync(process.execPath, args, { stdio: "inherit", shell: false, cwd: root, env });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`${path.basename(args[0])} が完了しなかったため配布を中断しました。`);
    }
  }
}

try {
  build();
} catch (error) {
  console.error("[build_tauri]", error);
  process.exitCode = 1;
}
