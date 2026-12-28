// @vitest-environment node
import { expect, it } from "vitest";
import { KEPT_ASK_MAX, askQuotes, keptAsk } from "./attach-hold";

const head = "次の記事の公開について確認させてください。".repeat(5);

it("先頭が違う質問は、それぞれの頭から引用する", () => {
  expect(askQuotes("見出しの色は？", "公開日はいつにしますか？")).toEqual(["見出しの色は？", "公開日はいつにしますか？"]);
});

it("先頭80文字が同じ質問は、違いが始まる所の少し前から引用し、同じ文に見せない", () => {
  const [before, now] = askQuotes(head + "公開日はいつですか？", head + "公開先はどこですか？");
  expect(before).not.toBe(now);
  expect(before.startsWith("…")).toBe(true);
  expect(before).toContain("公開日はいつですか？");
  expect(now).toContain("公開先はどこですか？");
});

it("長い質問は80文字で切って省略の印を付ける。同じ質問はそのまま同じ引用にする", () => {
  const [a, b] = askQuotes("あ".repeat(100), "あ".repeat(100));
  expect(a).toBe("あ".repeat(80) + "…");
  expect(b).toBe(a);
});

it("上限で切った質問は印を付けて残し、ちょうど上限の長さの別の質問と同じ引用にしない", () => {
  const common = "い".repeat(KEPT_ASK_MAX);
  const stored = keptAsk(common + "補足があります");
  expect(Array.from(stored).length).toBe(KEPT_ASK_MAX);
  expect(stored.endsWith("…")).toBe(true);
  expect(keptAsk(common)).toBe(common);
  expect(keptAsk(undefined)).toBe("");
  const [before, now] = askQuotes(stored, common);
  expect(before).not.toBe(now);
});
