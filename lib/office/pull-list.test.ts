// @vitest-environment node
import { describe, it, expect } from "vitest";
import { addPullPage, allPulls, groupPulls, pullChoices, type PullFilter, type PullRow } from "./pull-list";

const repo = "test/project";
function row(number: number, fields: Partial<PullRow> = {}): PullRow {
  return { number, url: "https://github.com/test/project/pull/" + number, title: "Café · 資料",
    author: "Sam", head: "a".repeat(40), branch: "notes", base: "main", origin: repo,
    state: "open", review: null, fork: false, labels: [], teams: [], reviewers: [], partial: false, ...fields };
}
const page = { viewer: "SAm", nextCursor: "a", rows: [
  row(12, { author: "Alex", reviewers: ["sam"], labels: ["βeta"], review: "required", fork: true, origin: "Alex/project" }),
  row(123, { state: "closed", author: null, branch: "feature/abc", labels: ["a"] }),
  row(3, { state: "merged", reviewers: ["Sam"], review: "approved" }),
  row(4, { state: "draft", teams: ["Sam"], author: "sammy", labels: ["B"], partial: true }),
] };
const find = (f: Partial<PullFilter>) => groupPulls(page, repo, { ...allPulls, ...f }).flatMap((g) => g.entries.map((r) => r.number));

describe("リポジトリ全体の PR 一覧", () => {
  it("自分が作成、個人に届いたレビュー依頼、その他を重複なく分ける", () => {
    expect(groupPulls(page, repo, allPulls).map((g) => g.key)).toEqual(["authored", "reviewRequested", "others"]);
    expect(find({})).toEqual([3, 12, 123, 4]);
    expect(find({ state: "draft" })).toEqual([4]);
    expect(find({ state: "closed" })).toEqual([123]);
    expect(find({ state: "merged" })).toEqual([3]);
    expect(find({ review: "required" })).toEqual([12]);
    expect(find({ review: "changesRequested" })).toEqual([]);
  });
  it("検索語はすべて一致させ、番号と @名の取り違えを防ぐ。ラベルと作成者も組み合わせる", () => {
    expect(find({ query: "#12" })).toEqual([12]);
    expect(find({ query: "cafe　資料 @SAM" })).toEqual([3, 12]);
    expect(find({ query: "abc   cafe", state: "open" })).toEqual([]);
    expect(find({ query: "abc cafe" })).toEqual([123]);
    expect(find({ query: "Alex/project", label: "βETA", author: "alex" })).toEqual([12]);
    expect(find({ label: "βETA", author: "sam" })).toEqual([]);
    expect(find({ query: "a missing word" })).toEqual([]);
    expect(pullChoices(page.rows, { ...allPulls, author: "alex", label: "old" }).labels).toContain("old");
    expect(pullChoices(page.rows, { ...allPulls, author: "alex" }).authors.filter((name) => name.toLowerCase() === "alex")).toEqual(["alex"]);
  });
  it("続きを読むときに番号が重なれば更新し、利用者の変更、読み込み済みの位置、末尾からの取得を拒む", () => {
    const a = addPullPage(null, page);
    const b = addPullPage(a, { viewer: "sam", rows: [row(12, { title: "updated" }), row(26)], nextCursor: "b" });
    expect(b.rows.map((r) => r.number)).toEqual([12, 123, 3, 4, 26]);
    expect(b.rows[0].title).toBe("updated");
    expect(a.rows[0].title).toBe("Café · 資料");
    expect(() => addPullPage(b, { ...page, nextCursor: "a" })).toThrow("GITHUB_FORMAT");
    expect(() => addPullPage(b, { ...page, viewer: "alex" })).toThrow("GITHUB_VIEWER_CHANGED");
    const end = addPullPage(b, { ...page, nextCursor: null });
    expect(() => addPullPage(end, page)).toThrow();
  });
});
