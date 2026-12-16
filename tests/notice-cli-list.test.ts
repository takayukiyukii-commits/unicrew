import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TERMINAL_CLIS } from "@/lib/terminal-clis";
import { PROVIDER_LABELS } from "@/lib/types";

// 起動する他社の CLI を足したら、NOTICE・TERMS・README にも載せる。手で書く一覧は古くなるので機械で比べる。
const read = (file: string) => readFileSync(join(process.cwd(), file), "utf-8").toLowerCase();

// 「Gemini CLI」「Cursor Agent」の後ろの語は文書ごとに書き方が違うので、製品名だけで比べる
const product = (label: string) => label.toLowerCase().replace(/ (cli|code|agent)$/, "");

const names = [...new Set([
  ...Object.values(PROVIDER_LABELS),
  ...TERMINAL_CLIS.map((cli) => cli.label),
].map(product))];

const missing = (text: string, list: string[]) => list.filter((name) => !text.includes(name));

describe("他社の CLI の一覧", () => {
  it("一覧が空でない（比べる相手が無いまま合格にしない）", () => {
    expect(names).toContain("claude");
    expect(names).toContain("muse");
    expect(names.length).toBeGreaterThanOrEqual(12);
  });

  it.each(["NOTICE", "TERMS.md", "README.md"])("%s に全部載っている", (file) => {
    expect(missing(read(file), names)).toEqual([]);
  });

  it("載っていない名前は見つかる", () => {
    expect(missing(read("NOTICE"), ["no-such-cli"])).toEqual(["no-such-cli"]);
  });
});
