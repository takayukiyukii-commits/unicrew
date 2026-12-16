import { afterEach, describe, expect, it } from "vitest";
import { commitPlan, commitSource, commitSubject, conventions, prStyleHint, sameCommitSource,
  sameWriting, writingStyle, type Changes, type GitWriting } from "./git-writing";
import { effectiveWriters, parseWriterChanges, writerKey } from "./project-writer";
import { syncLiveSettings } from "./settings-store";
import { plannedResets, applyResets } from "./settings-registry";
import type { AppSettings } from "./types";

const source: Changes = { truncated: false, paths: [
  { file: "src/unrelated.ts", working: true, staged: false }, { file: "path/file.md", working: true, staged: true },
], history: { branch: "private-branch", comparison: null, commits: [
  { id: "987", title: "fix: hidden summary" }, { id: "123", title: "docs: local project notes" },
  { id: "001", title: "Merge branch old" },
] } };
const settings: GitWriting = { gitWritingStyle: "custom", gitWritingInstructions: "Begin with the goal" };
afterEach(() => localStorage.clear());

describe("Gitの件名とPRの書き方", () => {
  it("履歴と手元の変更内容は渡さず、記録予定の名前・言語と形式だけを反映する", () => {
    expect(conventions(source.history)).toEqual({ conventional: true, language: "en" });
    expect(commitSource(source)?.staged).toEqual(["path/file.md"]);
    const plan = commitPlan({}, source, "ja")!;
    expect(plan.strict).toBe(true);
    expect(plan.local).toBe("chore: update file.md");
    expect(plan.prompt).toContain("path/file.md");
    for (const hidden of ["unrelated", "hidden summary", "local project notes", "private-branch", "987"]) {
      expect(plan.prompt).not.toContain(hidden);
    }
    const jp = { ...source.history!, commits: [{ id: "1", title: "配置を調整" }, { id: "2", title: "結果を表示" }] };
    expect(conventions(jp)).toEqual({ conventional: false, language: "ja" });
    expect(commitPlan({}, { ...source, history: jp }, "en")?.local).toBe("file.mdを更新");
    expect(conventions(null)).toEqual({ conventional: false, language: undefined });
  });
  it("限定された一覧、対象がない場合、見えない名前、途中で変わった対象は使用しない", () => {
    expect(sameCommitSource(source, { ...source, paths: [...source.paths].reverse() })).toBe(true);
    const invalid = [{ ...source, truncated: true }, { ...source, history: null }, { ...source, paths: [] },
      { ...source, paths: [{ ...source.paths[1], file: "a\u202E.md" }] }];
    for (const item of invalid) {
      expect(commitPlan(settings, item, "ja")).toBeNull();
      expect(sameCommitSource(source, item)).toBe(false);
    }
    for (const item of [{ ...source, paths: [{ ...source.paths[1], file: "changed" }] },
      { ...source, history: { ...source.history!, branch: "other" } },
      { ...source, history: { ...source.history!, commits: [] } }]) expect(sameCommitSource(source, item)).toBe(false);
  });
  it("T3の書式を使うときだけ先頭を小文字に寄せ、製品名や略語を保つ", () => {
    expect(commitSubject("fix(ui): Align directions...", true)).toBe("fix(ui): align directions");
    expect(commitSubject("fix: OpenAI CLI", true)).toBe("fix: OpenAI CLI");
    expect(commitSubject("fix: API tasks", true)).toBe("fix: API tasks");
    expect(commitSubject("docs: Write today.", false)).toBe("docs: Write today");
    expect(commitSubject("Add a file", true)).toBeNull();
    expect(commitSubject("feat!: change type", true)).toBe("feat!: change type");
    for (const bad of ["#comment", "   ", "two\nlines", "a\u200bb", "a".repeat(73), "[[action]]", "a\ud800", "a\u2029b"]) {
      expect(commitSubject(bad)).toBeNull();
    }
  });
  it("題やコミット文の指示を選択していない依頼に混ぜない", () => {
    const regular: GitWriting = { ...settings, gitWritingStyle: "repo_conventions" };
    const forced: GitWriting = { ...settings, gitWritingStyle: "conventional_commits" };
    expect(prStyleHint(regular, "ja")).toBe("");
    expect(prStyleHint(forced, "en")).toContain("Conventional Commits");
    expect(prStyleHint(settings, "ja")).toContain(settings.gitWritingInstructions);
    expect(commitPlan(settings, source, "en")?.prompt).toContain(settings.gitWritingInstructions);
    expect(commitPlan(forced, source, "en")?.prompt).not.toContain(settings.gitWritingInstructions);
    expect(sameWriting(regular, {})).toBe(true);
    expect(sameWriting(regular, forced)).toBe(false);
    expect(sameWriting(settings, { ...settings, gitWritingInstructions: "other" })).toBe(false);
    const invalid = { ...settings, gitWritingInstructions: "bad\u202d" };
    expect(commitPlan(invalid, source, "ja")?.prompt).toBe("");
    expect(prStyleHint(invalid, "en")).toBeNull();
  });
  it("対象が多い場合は絵文字を壊さず送信量を抑える", () => {
    const files = Array.from({ length: 500 }, (_, i) => ({ file: i + "𠮷".repeat(47), working: false, staged: true }));
    const value = commitPlan({}, { ...source, paths: files }, "ja")!;
    expect(value.count).toBe(500);
    expect(value.prompt).toContain("[truncated]");
    expect(value.prompt).not.toMatch(/\p{Cs}/u);
    expect(value.prompt.length).toBeLessThan(6500);
  });
  it("共通とプロジェクト別の設定、別の窓、初期化を分ける", () => {
    const global = { ...settings } as AppSettings;
    expect(syncLiveSettings({} as AppSettings, global)).toEqual(global);
    const after = applyResets(global, plannedResets(global, "changes"));
    expect(writingStyle(after)).toBe("repo_conventions");
    expect(after.gitWritingInstructions).toBeUndefined();
    expect(parseWriterChanges('{"gitWritingInstructions":null}')).toBeNull();
    expect(parseWriterChanges('{"gitWritingStyle":"fake"}')).toBeNull();
    const root = "C:/sample";
    localStorage.setItem(writerKey(root)!, '{"gitWritingStyle":"repo_conventions","gitWritingInstructions":""}');
    expect(writingStyle(effectiveWriters(global, root))).toBe("repo_conventions");
    expect(writingStyle(effectiveWriters(global, "D:/another"))).toBe("custom");
  });
});
