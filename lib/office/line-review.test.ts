import { describe, expect, it } from "vitest";
import { compareLines, displayRows, lineDraft, reviewLines, reviewOptions, type ReviewRequest } from "./line-review";
import { applyResets, plannedResets } from "../settings-registry";
import { searchSettings } from "../settings-search";
import { loadSettings } from "../storage";

describe("会話の横の比較", () => {
  it("追加・削除・置き換えで、元の行番号と改行をなくさない", () => {
    const left = "A\nB\nC\nD\nE\n";
    const right = "X\nA\nB\nE\nF";
    const { rows, added, deleted } = compareLines(left, right);
    expect(rows.map((row) => [row.before?.number, row.after?.number])).toEqual([
      [undefined, 1], [1, 2], [2, 3], [3, undefined], [4, undefined], [5, 4], [undefined, 5],
    ]);
    expect([added, deleted]).toEqual([2, 2]);
    expect(compareLines("a\n", "a")).toMatchObject({ added: 1, deleted: 1 });
    expect(compareLines("a\r\n", "a\n")).toMatchObject({ added: 1, deleted: 1 });
    expect(compareLines("", "")).toMatchObject({ rows: [] });
  });
  it("Windows と Git の改行の違いだけを隠せる。最終行の改行の有無は残す", () => {
    const result = compareLines("A\nB\nC\n", "A\r\nB2\r\nC\r\n", false, true);
    expect(result).toMatchObject({ added: 1, deleted: 1 });
    expect(result.rows[0].before?.ending).toBe("\n");
    expect(result.rows[0].after?.ending).toBe("\r\n");
    expect(compareLines("A\r\n", "A", true, true)).toMatchObject({ added: 1, deleted: 1 });
  });
  it("短い列の全組合せで最小の編集数と照合する。繰り返しや空行を保持する", () => {
    const samples = ["", "A\n", "B\n", "A\nA\n", "A\nB\nA\n", "B\nA\nB\n", "B\nB\nA\nA\n", "\nA\n\n"];
    for (const left of samples) for (const right of samples) {
      const a = reviewLines(left), b = reviewLines(right);
      const distance = (i: number, j: number): number => {
        if (!i || !j) return i + j;
        return a[i - 1].text === b[j - 1].text ? distance(i - 1, j - 1) :
          1 + Math.min(distance(i - 1, j), distance(i, j - 1));
      };
      const { rows, added, deleted } = compareLines(left, right);
      expect(added + deleted).toBe(distance(a.length, b.length));
      expect(rows.flatMap((r) => r.before ?? [])).toEqual(a);
      expect(rows.flatMap((r) => r.after ?? [])).toEqual(b);
      for (const r of rows.filter((r) => r.same)) expect(r.before!.text).toBe(r.after!.text);
    }
  });
  it("空白を隠す選択は引用を変えない。長い共通部分だけをたたむ", () => {
    const text = "同じ\n".repeat(20);
    const before = text + " A B\n" + text;
    const after = text + "\tAB\n" + text;
    const changes = compareLines(before, after);
    expect(changes.added).toBe(1);
    const folded = displayRows(changes.rows, false);
    expect(folded).toHaveLength(9);
    expect(folded[0]).toEqual({ folded: 17 });
    expect(displayRows(changes.rows, true)).toHaveLength(41);
    const ignored = compareLines(before, after, true);
    expect(ignored.added).toBe(0);
    expect(ignored.rows[20].before!.text).toBe(" A B");
    expect(ignored.rows[20].after!.text).toBe("\tAB");
  });
  it("全面書き換えでも行を捨てず、詳細な比較を省いたことを区別する", () => {
    const large = compareLines("a\n".repeat(19000), "b\n".repeat(19000));
    expect(large.approximate).toBe(true);
    expect(large.rows).toHaveLength(19000);
    expect(() => reviewLines("\n".repeat(20001))).toThrow("REVIEW_LINES");
    expect(() => reviewLines("a".repeat(16385))).toThrow("REVIEW_LINES");
  });
  it("本人が選んだ行だけを引用。見えない文字と長すぎる質問は下書きに足さない", () => {
    const req: ReviewRequest = { workspace: "D:/x", file: "メモ.md", comparison: "head", label: "比較", branch: "main", head: "a" };
    const line = reviewLines("ほかの行\n答え\n")[1];
    const note = lineDraft(req, "before", line, "なぜ？", "ja");
    expect(note).toMatch(/変更前.+2行目.+\n> 答え\nなぜ？/);
    expect(note).not.toContain("ほかの行");
    expect(lineDraft({ ...req, file: "a\u202eb" }, "after", line, "", "ja")).toBeNull();
    expect(lineDraft(req, "after", line, "x".repeat(4000), "en")).toBeNull();
    expect(lineDraft(req, "after", line, "Please check", "en")).toContain("After, line 2");
  });
  it("自動表示は明示した時だけ。日英で検索でき、既定に戻すとほかの項目は残る", () => {
    const base = loadSettings();
    expect(reviewOptions(base).autoOpen).toBe(false);
    expect(reviewOptions({ ...base, reviewAuto: "yes" as unknown as true }).autoOpen).toBe(false);
    const selected = { ...base, reviewLayout: "split", reviewColors: "blueOrange", reviewExpand: true,
      reviewIgnore: true, reviewAuto: true, reviewGuide: true } as const;
    const defs = plannedResets(selected, "changes");
    expect(defs.map((s) => s.id).sort()).toEqual(["reviewAuto", "reviewColors", "reviewFold", "reviewIgnore", "reviewLayout"]);
    expect(applyResets(selected, defs)).toEqual({ ...base, reviewGuide: true });
    for (const q of ["50行", "large changes"]) {
      expect(searchSettings(q, (def) => [def.id])[0].def.id).toBe("reviewAuto");
    }
  });
});
