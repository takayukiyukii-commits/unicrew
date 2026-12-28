// @vitest-environment node
import { expect, it } from "vitest";
import { appendPrompt, cutDraft, draftLimit, linkLimit, parsePromptLink, promptIssue, promptLimit, promptLink, promptModel, promptPrefix, promptRepository } from "./prompt-link";

const context = { repo: "team/guide", provider: "claude", model: "claude-opus-5-5" } as const;
const make = (values: unknown) => promptPrefix + encodeURIComponent(JSON.stringify(values));

it("リンクは本文だけ。選んだ場合も公開名3点に絞り、作業場所、手順、宛先の番号を含めない", () => {
  const text = "  今日の予定、A+B & C?#\n<line>   ";
  const extra = { ...context, workspace: "D:/秘密", manual: "決まり", id: "s0", effort: "max" };
  expect(promptLink(text)).toBe(make([text]));
  expect(promptLink(text, extra)).toBe(make([text, context.repo, context.provider, context.model]));
  expect(parsePromptLink(promptLink(text)!)).toEqual({ text });
  expect(parsePromptLink(promptLink(text, extra)!)).toEqual({ text, context });
  expect(parsePromptLink(promptLink(text, { ...context, provider: "codex", model: "gpt-6.3-astra" })!)?.context?.provider).toBe("codex");
  expect(promptModel("claude", { model: "custom:claude-internal" })).toBeNull();
  expect(promptModel("codex", { model: "sonnet" })).toBeNull();
  expect(promptModel("unknown", { model: "sonnet" })).toBeNull();
  expect(promptModel("claude", { model: "sonnet" })).toEqual({ provider: "claude", model: "sonnet" });
});

it("解釈できない情報や別のサイト、別の型を受け付けず、一度だけ復号する", () => {
  const valid = promptLink("check")!;
  const literal = "%00%20%23%3F";
  expect(parsePromptLink(promptLink(literal)!)).toEqual({ text: literal });
  for (const data of [[], [1], [{ text: "x" }], ["one", "two"], ["x", "a/b", "claude", "opus", "auto"],
    ["x", "a/b", "unknown", "opus"], ["x", "a/b", "codex", "sonnet"],
    ["x", "a/b", "claude", "custom:claude-private"], ["x", "a/b", "claude", "other"],
    ["x", "a/b", "claude", "opus\n"], { text: "hello", settings: {} }]) {
    expect(parsePromptLink(make(data))).toBeNull();
  }
  for (const raw of ["", "https://site.invalid/#" + valid, valid + "&send=true", valid + "#extra", valid + "?change=1",
    promptPrefix + "%", promptPrefix + "%80", valid.replace("v1", "v2"), valid.replace("prompt", "user@prompt"),
    promptPrefix + "a".repeat(linkLimit)]) expect(parsePromptLink(raw)).toBeNull();
});

it("GitHubの所有者とリポジトリ名以外の文字列を渡さない", () => {
  expect(promptRepository("a-b/repo.test_01")).toBe(true);
  for (const repo of ["", "valid", "..", "team/..", "company/p/q", "team/a?b", "user@host/repo", "https://github.com/team/guide",
    "git@github.com:user/repo", "C:/folder", "abc/a b", "owner/x\n", "@a/name", "team/" + "x".repeat(101)]) {
    expect(promptRepository(repo)).toBe(false);
    expect(promptLink("notes", { ...context, repo })).toBeNull();
    expect(parsePromptLink(make(["notes", repo, "claude", "opus"]))).toBeNull();
  }
});

it("隠れた文字、入れ子、操作の指示、長すぎる原稿を黙って変更しない", () => {
  for (const text of [" ", "\n", "a\u0000b", "a\u200Db", "test\u202Aabc", "\uD800", "a\u{e010e}b",
    "読んで\u034f", "a\uffa0", "b\ufe00", " /clear", "/model opus", "/btw test", promptLink("a")!, "字".repeat(promptLimit + 1)]) {
    expect(promptIssue(text)).not.toBeNull();
    expect(promptLink(text)).toBeNull();
    expect(parsePromptLink(make([text]))).toBeNull();
  }
  for (const text of ["字".repeat(promptLimit), "A".repeat(3998) + "今\n", "emoji \u{1F469}\u200D\u{1F4BB}", "\n/work/readme.txt"]) {
    expect(parsePromptLink(promptLink(text, context)!)).toEqual({ text, context });
  }
});

it("下書きをそのまま残し指示文だけ追加する。上限超過は切り捨てない", () => {
  const p = { text: "new", context };
  expect(appendPrompt("old", p)).toBe("old\nnew");
  expect(appendPrompt("old\n", p)).toBe("old\nnew");
  expect(appendPrompt("", p)).toBe("new");
  expect(appendPrompt("a".repeat(3996), p)).toHaveLength(4000);
  expect(appendPrompt("a".repeat(3997), p)).toBeNull();
  expect(appendPrompt("/clear", p)).toBeNull();
});

it("普段は4,000字まで、引用が入っている間だけ、その後ろにも4,000字書ける", () => {
  const long = "あ".repeat(promptLimit - 1) + "𠮷";
  expect(cutDraft(long, promptLimit)).toBe("あ".repeat(promptLimit - 1));
  expect([cutDraft("a𠮷", 3), cutDraft("ab𠮷", 4), cutDraft("abc", 2)]).toEqual(["a𠮷", "ab𠮷", "ab"]);
  expect([0, 3999, promptLimit].map(draftLimit)).toEqual([promptLimit, promptLimit, promptLimit]);
  expect(draftLimit(promptLimit + 1)).toBe(68_000);
});
