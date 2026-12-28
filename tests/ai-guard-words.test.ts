// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
const words = (lang: "ja" | "en") => JSON.parse(read(`lib/messages/${lang}/common.json`)) as Record<string, string>;

describe("AI の守りの画面の言葉", () => {
  it("Rust が案内するスイッチの名前は、画面の名前と同じ", () => {
    const rust = read("src-tauri/src/vm.rs");
    expect(rust.split(`「${words("ja")["aiGuard.useRoom"]}」`)).toHaveLength(3);
    expect(rust.split(`\\"${words("en")["aiGuard.useRoom"]}\\"`)).toHaveLength(3);
  });

  it("画面が使う言葉は、日本語と英語の両方にある", () => {
    const source = read("components/AiGuardModal.tsx");
    const used = [...source.matchAll(/t\("(aiGuard\.\w+)"/g)].map((m) => m[1]);
    const keys = [...used, ...[1, 2, 3, 4].map((n) => `aiGuard.room.bullet${n}`), "aiGuard.noFolder"];
    expect(used.length).toBeGreaterThan(50);
    for (const lang of ["ja", "en"] as const) {
      const all = words(lang);
      expect(keys.filter((key) => !all[key]), lang).toEqual([]);
    }
  });
});
