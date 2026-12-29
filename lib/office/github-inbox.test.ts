import { beforeEach, describe, expect, it } from "vitest";
import { catalogKey } from "../project-catalog";
import { repositoryListKey } from "../project-repositories";
import { ago, findInbox, inboxFolders, inboxGroups, inboxPage, type InboxRow } from "./github-inbox";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

const office = (id: string, workspace: string | null, now: number) =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: id, workspace, now }), id });
const row = (change: Partial<InboxRow>): InboxRow => ({ group: "mine", repo: "demo/trip", number: 7, title: "旅の予定", state: "open",
  url: "https://github.com/demo/trip/pull/7", author: "sample-user", updated: "2026-01-01T00:00:00Z", ...change });

beforeEach(() => localStorage.clear());

describe("押したときに見に行くフォルダ", () => {
  it("登録したプロジェクトを新しい順に渡す。会話のフォルダは別に渡すので重ねない", () => {
    const here = office("a", "D:/work", 1);
    const all = [here, office("b", "D:/older", 2), office("c", "D:/newer", 9), office("d", null, 5), office("e", "D:/newer", 3)];
    expect(inboxFolders(here, all)).toEqual(["D:/newer", "D:/older"]);
    expect(inboxFolders({ ...here, workspace: null }, all)).toEqual(["D:/newer", "D:/older", "D:/work"]);
  });

  it("会話のフォルダがリポジトリでなくても、そのプロジェクトに登録した関連リポジトリと、名前を付けたプロジェクトを含める", () => {
    const here = office("a", "D:/work", 1);
    localStorage.setItem(repositoryListKey("D:/work")!, JSON.stringify({ folders: [
      { path: "D:/work/site", identity: "a".repeat(64), shared: "b".repeat(64) },
      { path: "E:/app", identity: "c".repeat(64), shared: "d".repeat(64) }] }));
    localStorage.setItem(catalogKey, JSON.stringify([{ id: "x", root: "D:/named", name: "名前つき", createdAt: 4 }]));
    const folders = inboxFolders(here, [here]);
    expect(folders).toEqual(expect.arrayContaining(["D:/work/site", "E:/app"]));
    expect(folders).not.toContain("D:/work");
  });

  it("数に上限を置く。壊れた登録があっても止まらない", () => {
    const here = office("a", "D:/work", 1);
    localStorage.setItem(repositoryListKey("D:/work")!, "{broken");
    const many = Array.from({ length: 80 }, (_, i) => office("p" + i, "D:/p" + i, i + 2));
    const folders = inboxFolders(here, [here, ...many]);
    expect(folders).toHaveLength(40);
    expect(folders[0]).toBe("D:/p79");
  });
});

describe("一覧の絞り込みと日付", () => {
  const rows = [row({}), row({ number: 70, title: "Window layout", repo: "demo/desk", author: "helper" }), row({ number: 8, title: "通知", author: null })];
  it("題名・リポジトリ名・番号・人の名前で探せる。番号は一致した物だけにする", () => {
    expect(findInbox(rows, "  ")).toBe(rows);
    expect(findInbox(rows, "WINDOW").map((r) => r.number)).toEqual([70]);
    expect(findInbox(rows, "demo/desk layout").map((r) => r.number)).toEqual([70]);
    expect(findInbox(rows, "#7").map((r) => r.number)).toEqual([7]);
    expect(findInbox(rows, "@helper").map((r) => r.number)).toEqual([70]);
    expect(findInbox(rows, "無い物")).toEqual([]);
  });
  it("何分前・何時間前・何日前で出す。時計がずれていても先の時刻にしない", () => {
    const now = Date.parse("2026-01-03T00:00:00Z");
    const at = (minutes: number) => ago(now - minutes * 60000, now, "ja");
    expect(at(5)).toBe("5分前");
    expect(at(60 * 3)).toBe("3時間前");
    expect(at(60 * 24 * 2)).toMatch(/一昨日|2日前/);
    expect(at(-30)).toBe(at(0));
    expect(ago(Number.NaN, now, "ja")).toBe("");
  });
  it("並びの名前と続きの行き先が決まっている", () => {
    expect(inboxGroups).toEqual(["here", "review", "mine", "other"]);
    const page = (...args: Parameters<typeof inboxPage>) => { const url = new URL(inboxPage(...args)); return [url.origin + url.pathname, url.searchParams.get("q")]; };
    expect(page("pulls", false)).toEqual(["https://github.com/pulls", "is:open is:pr involves:@me archived:false sort:updated-desc"]);
    expect(page("issues", true)).toEqual(["https://github.com/issues", "is:closed is:issue involves:@me archived:false sort:updated-desc"]);
  });
});
