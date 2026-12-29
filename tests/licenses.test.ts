// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { fill, format, licenseTexts, npmParts, pack } from "../scripts/build_licenses.mjs";
import saved from "../THIRD_PARTY_LICENSES/document-viewers/licenses.json";

const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8").replaceAll("\r\n", "\n");
const label = (part: { name: string; version: string }) => `${part.name} ${part.version}`;
const crates = [...read("src-tauri/Cargo.lock").matchAll(/^name = "(.+)"\nversion = "(.+)"$/gm)].map(([, name, version]) => ({ name, version }));

it("いまの画面とつなぎ役に入る npm の部品が、版と許諾文ごと一覧にある", async () => {
  const parts = await npmParts();
  const made = pack(fill(parts, JSON.parse(read("THIRD_PARTY_LICENSES/document-viewers/originals.json"))));
  const listed = new Map(saved.items.map((item) => [label(item), item]));
  for (const name of ["react", "i18next", "react-i18next", "@xterm/xterm", "lucide-react", "react-markdown", "next", "zod", "ajv",
    "@modelcontextprotocol/sdk", "@anthropic-ai/sdk", "@anthropic-ai/claude-agent-sdk", "pdfjs-dist", "sql.js"]) {
    expect(made.items.map((item) => item.name)).toContain(name);
  }
  for (const item of made.items) {
    const kept = listed.get(label(item));
    expect(kept, `${label(item)} が無い。node scripts/build_licenses.mjs で作り直す`).toBeDefined();
    const texts = kept!.texts.map((n) => saved.texts[n].replace(/\s+/g, " "));
    for (const n of item.texts) {
      // 補った全文は、Rust の部品も含めて選ぶので、ここでは部品に付いていた許諾文だけを比べる
      if (parts.some((p) => label(p) === label(item) && p.texts.includes(made.texts[n]))) expect(texts).toContain(made.texts[n].replace(/\s+/g, " "));
    }
  }
  const known = new Set([...made.items, ...crates].map(label));
  expect(saved.items.map(label).filter((one) => !known.has(one) && !one.startsWith("Rust standard library"))).toEqual([]);
}, 240_000);

it("Cargo.toml で使う Rust の部品が、いまの版で一覧にある", () => {
  const used = read("src-tauri/Cargo.toml").split(/^\[/m).filter((part) => /^(?:target\..+\.)?dependencies\]/.test(part))
    .flatMap((part) => [...part.matchAll(/^([\w-]+) = /gm)].map((m) => m[1]));
  expect(used.length).toBeGreaterThan(30);
  const listed = new Set(saved.items.map(label));
  // async-trait は組み立てのときだけ使う（配布物には入らない）
  for (const name of used.filter((one) => one !== "async-trait")) {
    expect(crates.filter((c) => c.name === name).some((c) => listed.has(label(c))), name).toBe(true);
  }
});

it("部品の奥にある別の権利者の許諾文も拾い、配布しない物の分は外す", () => {
  const dir = mkdtempSync(join(tmpdir(), "unicrew-licenses-"));
  try {
    for (const file of ["LICENSE", "src/tables/LICENSE-UNICODE", "vendor/COPYING", "THIRD_PARTY", "tests/LICENSE", "src/license.rs"]) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), `the text of ${file}`);
    }
    const found = (name: string) => licenseTexts(dir, name).map((text: string) => text.replace("the text of ", "")).sort();
    expect(found("@scope/docs")).toEqual(["LICENSE", "THIRD_PARTY", "src/tables/LICENSE-UNICODE", "vendor/COPYING"]);
    expect(found("libdbus-sys")).toEqual(["LICENSE", "THIRD_PARTY", "src/tables/LICENSE-UNICODE"]);
    expect(found("security-framework")).toEqual(["LICENSE", "src/tables/LICENSE-UNICODE", "vendor/COPYING"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const textsOf = (name: string) => saved.items.find((item) => item.name === name)!.texts.map((n) => saved.texts[n]).join("\n");
  expect(textsOf("regex-syntax")).toContain("UNICODE, INC. LICENSE AGREEMENT");
  expect(textsOf("ring")).toContain("the fiat-crypto authors");
  expect(textsOf("wayland-protocols")).toContain("Kristian Høgsberg");
});

it("リリース元から写した原本が、控えた SHA-256 と、いま使っている版に合う", () => {
  const originals: { names: string[]; version: string; source: string; sha256: string; text: string }[] =
    JSON.parse(read("THIRD_PARTY_LICENSES/document-viewers/originals.json"));
  for (const { names, version, source, sha256, text } of originals) {
    expect(createHash("sha256").update(text).digest("hex"), source).toBe(sha256);
    for (const name of names) {
      const item = saved.items.find((one) => one.name === name)!;
      // Next.js に同梱された部品は、一覧では Next.js の版で出る
      const used = item.version.startsWith("next ") ? JSON.parse(read(`node_modules/next/dist/compiled/${name}/package.json`)).version : item.version;
      expect(used, name).toBe(version);
      expect(item.texts.map((n) => saved.texts[n]), name).toContain(text.trim());
    }
  }
});

it("許諾文が無い部品は飛ばさず空で残し、同じ許諾文は1回だけ持つ", () => {
  const apache = "Apache License\nVersion 2.0, January 2004";
  const parts = [
    { name: "b", version: "1", license: "MIT", texts: [] },
    { name: "a", version: "1", license: "MIT OR Apache-2.0", texts: [] },
    { name: "c", version: "1", license: "Apache-2.0", texts: [apache] },
    { name: "c", version: "1", license: "Apache-2.0", texts: [apache.replace("\n", "   ")] },
    { name: "d", version: "1", license: "ISC", texts: [] },
  ];
  const made = pack(fill(parts, [{ names: ["d"], text: "原本" }]));
  expect(made.items.map(({ name, texts }) => [name, texts.map((n: number) => made.texts[n])])).toEqual([["a", [apache]], ["b", []], ["c", [apache]], ["d", ["原本"]]]);
  // 集めた順が変わっても、同じファイルになる
  const single = parts.filter((_, i) => i !== 3);
  expect(format(pack(fill([...single].reverse(), [])))).toBe(format(pack(fill(single, []))));
  expect(JSON.parse(format(made))).toEqual(made);
});
