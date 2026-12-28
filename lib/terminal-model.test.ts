// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  appendTail,
  isAwaitingChoice,
  isClaudePane,
  sequenceFor,
  splitModelTargets,
} from "./terminal-model";

describe("ターミナルのモデル一括切替", () => {
  it("Claude Code のペインだけが対象（シェル・他社AIには流さない）", () => {
    const panes = [
      { key: "a", kind: "claude" as const },
      { key: "b", kind: "claude" as const, cliId: "claude" },
      { key: "c", kind: "shell" as const, cliId: "codex" },
      { key: "d", kind: "shell" as const },
      { key: "e", kind: "shell" as const, cliId: "gemini" },
      { key: "f", kind: "claude" as const },
    ];
    const { targets, skipped } = splitModelTargets(panes);
    expect(targets.map((p) => p.key)).toEqual(["a", "b", "f"]);
    expect(skipped).toBe(3);
    expect(isClaudePane({ kind: "shell" })).toBe(false);
  });

  it("文字と Enter を分けて送る（1回で流すと貼り付け扱いで送信されないことがある）", () => {
    expect(sequenceFor("haiku")).toEqual(["/model haiku", "\r"]);
    for (const part of sequenceFor("opus")[0]) expect(part).not.toBe("\r");
  });

  it("許可の確認画面が出ているペインは見分ける（Enter が「はい」を押してしまうため送らない）", () => {
    const prompt =
      "\x1b[1mBash command\x1b[0m\r\n  rm -rf build\r\n Do you want to proceed?\r\n\x1b[36m❯ 1. Yes\x1b[0m\r\n  2. Yes, and don't ask again\r\n  3. No";
    expect(isAwaitingChoice(prompt)).toBe(true);
    expect(isAwaitingChoice("Do you want to make this edit to page.tsx?")).toBe(true);
    // ふつうの入力待ち・作業中の表示は確認画面ではない
    expect(isAwaitingChoice("> \r\n  ? for shortcuts")).toBe(false);
    expect(isAwaitingChoice("✻ Thinking… (12s · esc to interrupt)")).toBe(false);
  });

  it("出力の末尾は決まった長さだけ保つ", () => {
    const t = appendTail("a".repeat(3990), "b".repeat(20), 4000);
    expect(t.length).toBe(4000);
    expect(t.endsWith("b".repeat(20))).toBe(true);
  });

  it("知らない値は送らない（シェルなら任意コマンドになりうる）", () => {
    // @ts-expect-error わざと不正な値
    expect(() => sequenceFor("opus; rm -rf ~")).toThrow();
  });
});

describe("showsNumberedAsk（話した文字を入れてよいかの判断）", () => {
  it("CLI ごとに違う選択中の印でも、番号で答える確認が出ていれば止める", async () => {
    const { showsNumberedAsk } = await import("./terminal-model");
    for (const screen of [
      "Do you want to proceed?\n❯ 1. Yes\n  2. No",
      "Would you like to run the following command?\n› 1. Yes, proceed (y)\n  2. No (esc)",
      "│ ● 1. Allow once │\n│   2. Allow always │",
      "Pick\n  1. Yes\n› 2. No",
    ]) expect(showsNumberedAsk(screen), screen).toBe(true);
  });
  it("返事の本文の言い回しや、自分で書いた番号だけでは止めない", async () => {
    const { showsNumberedAsk, isAwaitingChoice } = await import("./terminal-model");
    for (const screen of ["Do you want to use A or B?\n\n> ", "Approve で進めます。\n\n> "]) {
      expect(isAwaitingChoice(screen)).toBe(true);
      expect(showsNumberedAsk(screen), screen).toBe(false);
    }
    expect(showsNumberedAsk("直した所\n1. 見出し\n2. 本文\n\n› ")).toBe(false);
    expect(showsNumberedAsk("› 1. 見出しを直して")).toBe(false);
  });
});

describe("showsChoiceMenu（作業中のまま残すかの判断・2026-12-13 監査）", () => {
  it("番号つきの選択肢が出ていれば true", async () => {
    const { showsChoiceMenu } = await import("./terminal-model");
    expect(showsChoiceMenu("Do you want to proceed?\n❯ 1. Yes\n  2. No, and tell Claude what to do differently")).toBe(true);
    expect(showsChoiceMenu("Allow?\n  1. Yes\n❯ 2. Yes, and don't ask again\n  3. No")).toBe(true);
  });
  it("返事の本文に Approved や Yes があるだけなら false（毒味：広い判定では true になる）", async () => {
    const { showsChoiceMenu, isAwaitingChoice } = await import("./terminal-model");
    const text = "Approved the changes.\nYes, all tests pass.\n> ";
    expect(showsChoiceMenu(text)).toBe(false);
    expect(isAwaitingChoice(text)).toBe(true);
    expect(showsChoiceMenu("Done.\n1. Yes\n2. Tests passed\n> ")).toBe(false);
    expect(showsChoiceMenu("Do you want to make this edit to a.ts?\n  1. Yes\n  2. No\n")).toBe(true);
  });
});
