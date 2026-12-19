// ビルド手順の試験。実際のプロセスや利用者のファイルを操作させずに呼出先と順序を記録する。
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("./build_tauri.js", import.meta.url), "utf8");
const root = path.resolve("build test");

function run({ guarded = "", fail = 0 } = {}) {
  const seen = [];
  const runtime = { execPath: "node", env: { TEST_ID: "1" }, exitCode: 0 };
  const modules = {
    "node:child_process": {
      spawnSync(file, args, options) {
        assert.equal(file, "node");
        assert.equal(options.shell, false);
        assert.equal(options.cwd, root);
        assert.equal(options.env.TEST_ID, "1");
        assert.equal(options.env.UNICREW_TAURI, "1");
        assert.equal(options.env.NEXT_PUBLIC_UNICREW_PACKAGED, "1");
        seen.push(path.basename(args[0]));
        return { status: seen.length === fail ? 1 : 0 };
      },
    },
    "node:fs": {
      lstatSync(file) {
        if (guarded && file === path.join(root, guarded)) {
          return { isDirectory: () => true, isSymbolicLink: () => guarded === "out" || guarded === ".next" };
        }
      },
    },
    "node:path": path,
  };
  const load = (id) => { assert.ok(Object.hasOwn(modules, id)); return modules[id]; };
  load.resolve = (name) => { assert.equal(name, "next/dist/bin/next"); return name; };
  const errors = [];
  runInNewContext(script, {
    __dirname: path.join(root, "scripts"),
    require: load, process: runtime, console: { error: (...args) => errors.push(args.join(" ")) },
  });
  assert.equal(runtime.exitCode, fail || guarded ? 1 : 0);
  assert.equal(errors.length, runtime.exitCode);
  if (guarded) assert.ok(errors[0].includes(guarded));
  return seen;
}

const steps = ["next", "build_claude_sdk.mjs", "verify_webkit_compat.mjs"];
assert.deepEqual(run(), steps);
for (const fail of [1, 2, 3]) assert.deepEqual(run({ fail }), steps.slice(0, fail));
for (const guarded of ["app/api", "app/_api_tauri_backup", ".next", "out"]) {
  assert.deepEqual(run({ guarded }), []);
}
const launcher = readFileSync(new URL("./launch_unicrew.bat", import.meta.url), "utf8");
assert.doesNotMatch(launcher, /taskkill|stop-process|killall/i);
assert.match(launcher, /if errorlevel 1 exit \/b 1\s+call npm run tauri:dev/i);
console.log("OK 配布処理の順序、中断、作業先と起動中アプリの保護");
