import { beforeEach, expect, it } from "vitest";
import { reviewSteps, changeView, filterIssues, issueChoices, loadViews, openIssues, readReviewed, markReviewed, reviewKey, type GitHubItem } from "./github";

const open: GitHubItem = { number: 12, title: "UI の確認", url: "", state: "open", labels: ["help"], base: null, head: null, checks: [], changes: null };
const items = [open, { ...open, number: 123, state: "closed" as const, labels: ["bug"] }];
beforeEach(() => localStorage.clear());

it("Issue の番号、状態、題名、ラベルを組み合わせ、番号は完全一致させる", () => {
  expect(filterIssues(items, openIssues)).toEqual([open]);
  expect(filterIssues(items, { ...openIssues, state: "all", query: " #12 " })).toEqual([open]);
  expect(filterIssues(items, { state: "closed", label: "bug", query: "ui" })).toEqual([items[1]]);
  expect(filterIssues(items, { state: "open", label: "bug", query: "" })).toEqual([]);
});

it("一覧を保存せず、同じリポジトリの条件だけを読み、重複で書き換えない", () => {
  const one = changeView("TEAM/Project", "手伝い", { ...openIssues, label: "help" });
  expect(loadViews("team/project")).toEqual(one);
  expect(loadViews("team/second")).toEqual([]);
  expect(() => changeView("team/project", " 手伝い ", openIssues)).toThrow("GITHUB_DUPLICATE");
  const updated = changeView("team/project", "全件", { ...openIssues, state: "all" });
  expect(() => changeView("team/project", "全件", undefined, { ...updated[1], label: "旧条件" })).toThrow("GITHUB_VIEW_CHANGED");
  expect(loadViews("team/project")).toEqual(updated);
  expect(changeView("team/project", "全件", undefined, updated[1])).toEqual(one);
  expect(JSON.stringify(one)).not.toContain(open.title);
});

it("保存済みの条件を読めなければ元の記録を上書きしない", () => {
  const key = "unicrew.issueViews.v1.team/project";
  localStorage.setItem(key, "[{}]");
  expect(() => changeView("team/project", "名前", openIssues)).toThrow("GITHUB_STORAGE");
  expect(localStorage.getItem(key)).toBe("[{}]");
});

const changes = { base: "a".repeat(40), total: 2,
  files: ["docs/readme.md", "note.ts"].map((path) => ({ path, additions: 3, deletions: 1 })) };
const pr = { ...open, head: "b".repeat(40), url: "https://github.com/team/app/pull/12", changes };

it("ファイルの確認は端末に保存し、PR、先頭、取り込み先が変われば引き継がない", () => {
  const file = "docs/readme.md";
  markReviewed(pr, file, true);
  expect(readReviewed(pr).has(file)).toBe(true);
  for (const other of [{ ...pr, url: pr.url + "3" }, { ...pr, head: "c".repeat(40) },
    { ...pr, changes: { ...changes, base: "f".repeat(40) } }]) {
    expect(readReviewed(other).size).toBe(0);
    markReviewed(other, "note.ts", true);
    expect([...readReviewed(pr)]).toEqual([file]);
  }
  markReviewed(pr, "note.ts", true);
  const partial = { ...pr, changes: { ...changes, files: [changes.files[0]] } };
  expect([...markReviewed(partial, file, false)]).toEqual([]);
  expect([...readReviewed(pr)]).toEqual(["note.ts"]);
  markReviewed(pr, "note.ts", false);
  expect(localStorage.getItem(reviewKey(pr) + ":note.ts")).toBeNull();
});

it("一覧にないパスや壊れた保存記録を確認済みにしない", () => {
  expect(() => markReviewed(pr, "missing", true)).toThrow("GITHUB_FORMAT");
  localStorage.setItem(reviewKey(pr) + ":note.ts", "{}");
  expect(() => markReviewed(pr, "note.ts", true)).toThrow("GITHUB_STORAGE");
  expect(localStorage.getItem(reviewKey(pr) + ":note.ts")).toBe("{}");
});

it("見る順の案内は移行や設定を先にして、同じ分類なら変更の多い順にする。元の一覧を変えない", () => {
  const paths = ["docs/a.md", "src/a.ts", "src/a.test.ts", "a/Cargo.toml", "migrations/1.sql", "src/b.ts", "tests/schema/data.sql"];
  const files = paths.map((path, i) => ({ path, deletions: i, additions: 0 }));
  const guided = reviewSteps(files, true);
  expect(guided.map((s) => s.topic)).toEqual(["data", "setup", "code", "code", "tests", "tests", "docs"]);
  expect(guided.map((s) => s.file.path)).toEqual([4, 3, 5, 1, 6, 2, 0].map((i) => paths[i]));
  expect(reviewSteps(files, false).map((s) => s.file.path)).toEqual(paths);
  expect(reviewSteps([], true)).toEqual([]);
});

it("GitHub の担当はアカウントで完全一致し、未取得を未割当として扱わない", () => {
  const named = { ...open, title: "Crème を直す", assignees: ["Dev", "bot[bot]"] };
  const other = { ...open, title: "設定が変わる", assignees: ["Dev10"] };
  const absent = { ...open, assignees: [] };
  const rows = [named, other, absent, open, { ...open, assignees: null }];
  const search = (query: string, assignee?: string | null) => filterIssues(rows, { ...openIssues, query, assignee });
  expect(search("dev")).toEqual([named, other]);
  expect(search("@dev")).toEqual([named]);
  expect(search("@BOT[bot]")).toEqual([named]);
  expect(search("", "dev")).toEqual([named]);
  expect(search("", null)).toEqual([absent]);
  expect(search("creme", "dev")).toEqual([named]);
  expect(search("Cre\u0300me")).toEqual([named]);
  expect(search("か変")).toEqual([]);
  expect(search("か\u3099変")).toEqual([other]);
  expect(search("@Dev", "Dev10")).toEqual([]);
  expect(issueChoices(rows, { ...openIssues, label: "none", assignee: "dev2" })).toEqual({
    labels: ["none", "help"], assignees: ["dev2", "bot[bot]", "Dev", "Dev10"],
  });
});

it("旧形式の表示を保ち、保存後に別の窓で割当条件が変わったら削除しない", () => {
  const repo = "sample/issue";
  const old = changeView(repo, "previous", openIssues)[0];
  const none = changeView(repo, "unassigned", { ...openIssues, assignee: null })[1];
  const named = changeView(repo, "dev", { ...openIssues, assignee: "test-login" })[2];
  expect(loadViews(repo)).toEqual([old, none, named]);
  expect(old).not.toHaveProperty("assignee");
  expect(none.assignee).toBeNull();
  expect(named.assignee).toBe("test-login");
  expect(() => changeView(repo, "dev", undefined, { ...named, assignee: "other" })).toThrow("GITHUB_VIEW_CHANGED");
  const key = "unicrew.issueViews.v1." + repo;
  for (const assignee of ["", "@none", "hello world", 2, "login\u0000"]) {
    const invalid = JSON.stringify([{ ...old, assignee }]);
    localStorage.setItem(key, invalid);
    expect(() => loadViews(repo)).toThrow("GITHUB_STORAGE");
    expect(localStorage.getItem(key)).toBe(invalid);
  }
});
