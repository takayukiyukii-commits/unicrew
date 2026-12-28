// @vitest-environment node
import { describe, it, expect } from "vitest";
import { matchesCommit, savedComparison } from "./commit-history";
import { lineDraft } from "./line-review";

const source = { workspace: "D:/sample", branch: "task", head: "a".repeat(40) };
const commit = "b".repeat(40);
const row = { id: commit, date: "2026-12-13T23:59:00-04:00", title: "変更 Café note" };
const item = { file: "notes/旅 1.md", state: "M", readable: true } as const;

describe("保存済みのコミット", () => {
  it("件名と日付と番号で検索し、記録の内容を変えない", () => {
    expect(matchesCommit(row, "  CAFE 変更 BB 2026-12-13 ")).toBe(true);
    expect(matchesCommit(row, "note 2026-12-14")).toBe(false);
    expect(matchesCommit(row, "aa")).toBe(false);
    expect(matchesCommit({ id: row.id, title: row.title }, "")).toBe(true);
    expect(row.title).toBe("変更 Café note");
  });
  it("今の先頭とは別に選択した記録を渡し、その行だけを引用する", () => {
    const req = savedComparison(source, commit, item, "コミット bbbbbbbbbbbb");
    expect(req).toEqual({ ...source, file: item.file, comparison: "commit", commit, label: "コミット bbbbbbbbbbbb" });
    for (const locale of ["ja", "en"] as const) {
      const text = lineDraft(req!, "before", { number: 42, text: "saved", ending: "\n" }, "?", locale);
      expect(text).toContain("bbbbbbbbbbbb");
      expect(text).toContain("> saved");
      expect(text).not.toContain(source.head);
    }
  });
  it("途中の番号、式、内容を開かない種類は比較しない", () => {
    for (const id of ["", "HEAD", source.head + "^", commit.slice(0, 8), "x".repeat(40)]) {
      expect(savedComparison(source, id, item, "x")).toBeNull();
    }
    expect(savedComparison(source, commit, { ...item, readable: false }, "x")).toBeNull();
    expect(savedComparison(source, "c".repeat(64), item, "x")).toBeTruthy();
  });
});
