// 画面から呼ぶ Rust の命令が、全部登録されているか。登録が抜けても型の検査では分からず、押したときに初めて失敗する。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
const called = (text: string) => [...text.matchAll(/\binvoke\s*(?:<[^;()]*?>)?\s*\(\s*["'`]([a-z0-9_]+)["'`]/g)].map((m) => m[1]);
const registered = (rust: string) => {
  const body = /generate_handler!\s*\[([\s\S]*?)\]\)/.exec(rust)?.[1] ?? "";
  return new Set(body.replace(/\/\/.*$/gm, "").split(",").map((x) => x.replace(/#\[[^\]]*\]/g, "").trim().split("::").at(-1)!).filter(Boolean));
};

it("呼ぶ名前と登録した名前を読み取れる", () => {
  expect(called(`await invoke<string | null>("one", { a }); invoke(\n "two"); say("three")`)).toEqual(["one", "two"]);
  expect(registered("generate_handler![\n  a,\n  // b,\n  #[cfg(windows)] c::d,\n  ])")).toEqual(new Set(["a", "d"]));
});

it("画面から呼ぶ命令は、全部 Rust に登録してある", () => {
  const known = registered(readFileSync("src-tauri/src/lib.rs", "utf8"));
  const used = new Map<string, string>();
  for (const dir of ["app", "components", "lib"]) for (const file of files(dir)) for (const name of called(readFileSync(file, "utf8"))) used.set(name, file);
  expect(known.size).toBeGreaterThan(100);
  expect(used.size).toBeGreaterThan(80);
  expect([...used].filter(([name]) => !known.has(name)).map(([name, file]) => `${name} (${file})`)).toEqual([]);
});
