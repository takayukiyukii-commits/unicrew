// 外に置かず、起動役を合成した子プロセスで終了コードと出力の範囲を確認する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const script = readFileSync(new URL("./relay-server.mjs", import.meta.url), "utf8");
for (const input of ["", '{"id":0,"op":"quit"}\n']) {
  test(`中継の片付けが失敗したら詳細を出さずに異常終了する（${input ? "quit" : "入力終了"}）`, () => {
    const source = script.replace('import { startBackend } from "./backend.mjs";',
      'const startBackend = async () => ({close() {throw new Error("private-test-detail")}});');
    assert.notEqual(source, script);
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", source], { input, encoding: "utf8", timeout: 15_000 });
    assert.equal(child.status, 1);
    assert.equal(child.stderr.trim(), "中継の片付けに失敗した。配置が残っていないか確認してください");
    if (input) assert.equal(JSON.parse(child.stdout.trim().split("\n").at(-1)).ok, false);
  });
}
