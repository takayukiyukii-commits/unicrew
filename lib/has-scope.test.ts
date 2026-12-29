import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/** 括弧の外にある印で区切る。combinator は残し、選択子の部品と交互に並べる */
function parts(selector: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of selector.trim().replace(/\s*([>+~])\s*/g, "$1")) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (!depth && /[\s>+~]/.test(c)) out.push(c, "");
    else out[out.length - 1] += c;
  }
  return out;
}
function commas(list: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of list) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (!depth && c === ",") out.push("");
    else out[out.length - 1] += c;
  }
  return out;
}
/** :not(…) と :has(…) の中身を除く（「何々でない」は、当たる相手を絞る手がかりにならない） */
function without(compound: string, name: ":not(" | ":has("): string {
  for (let at; (at = compound.indexOf(name)) >= 0;) {
    let depth = 1, end = at + name.length;
    while (depth) { const c = compound[end++]; if (c === "(") depth++; if (c === ")") depth--; }
    compound = compound.slice(0, at) + compound.slice(end);
  }
  return compound;
}
/** 「親:has(…) > 何でも」の形か。1本でもあると、Chromium は小さな変化のたびに画面全体の様式を計算し直す */
function wide(selector: string): boolean {
  const row = parts(selector);
  const target = without(without(row[row.length - 1], ":not("), ":has(");
  if (/[.#[]|^[a-z]/i.test(target.replace(/::?[\w-]+/g, ""))) return false;
  return row.some((x, i) => x.includes(":has(") && /[\s>]/.test(row[i + 1] ?? ""));
}

it("形の見分けが効く", () => {
  expect(wide(".a:has(.b) > :not(.c)")).toBe(true);
  expect(wide(".a:not(:has(> .b, > .c)) > :has(+ p:last-child)")).toBe(true);
  expect(wide(".a :is(section,.b):has(>.c) > :first-child:not(.d,:has(>.e))")).toBe(true);
  expect(wide(".a:has(.b) *")).toBe(true);
  expect(wide(".a:has(.b) > .c")).toBe(false);
  expect(wide(".a:has(.b) ~ :not(.a)")).toBe(false);
  expect(wide(".a > :first-child:has(~ .b)")).toBe(false);
});

it("「親:has(…) > 何でも」の規則を置かない（1文字ごとに画面全体の様式が計算し直される）", () => {
  const folder = join(__dirname, "../app");
  const found: string[] = [];
  let checked = 0;
  for (const file of readdirSync(folder).filter((x) => x.endsWith(".css"))) {
    const css = readFileSync(join(folder, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, list] of css.matchAll(/(?:^|[{};])\s*([^{};@]*:has\([^{};]*)\{/g))
      for (const selector of commas(list)) {
        checked++;
        if (wide(selector)) found.push(file + ": " + selector.trim());
      }
  }
  expect(checked).toBeGreaterThan(80);
  expect(found).toEqual([]);
});
