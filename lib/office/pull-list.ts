// T3 Code 64fe9a63 apps/web/src/components/pullRequest/pullRequestList.logic.ts の
// 複数語検索、ラベル・作成者の選択と本人に関わるPRの分類を、1リポジトリの表示向けに変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { foldSearchText } from "../fold-search";

// 同じコミットを指す別ブランチやフォークも含む。作業中のブランチの検査結果とは区別する。
export interface PullRow {
  number: number;
  url: string;
  title: string;
  state: "open" | "draft" | "closed" | "merged";
  author: string | null;
  head: string;
  branch: string;
  base: string;
  origin: string | null;
  fork: boolean;
  labels: string[];
  reviewers: string[];
  teams: string[];
  partial: boolean;
  review: "approved" | "changesRequested" | "required" | null;
}
export interface PullPage { viewer: string; rows: PullRow[]; nextCursor: string | null }
export interface PullList extends PullPage { seen: string[] }
export interface PullFilter {
  query: string;
  state: PullRow["state"] | "all";
  review: NonNullable<PullRow["review"]> | "all";
  author: string;
  label: string;
}
export const allPulls: PullFilter = { query: "", state: "all", review: "all", author: "", label: "" };

export function addPullPage(before: PullList | null, page: PullPage): PullList {
  if (!page.viewer.trim() || before && (before.viewer.toLowerCase() !== page.viewer.toLowerCase() || !before.nextCursor)) {
    throw new Error("GITHUB_VIEWER_CHANGED");
  }
  const seen = before?.seen ?? [];
  if (page.nextCursor && seen.includes(page.nextCursor)) throw new Error("GITHUB_FORMAT");
  // 取得中にPRが更新された場合も、同じ番号を二重に表示しない。過去のページは保存しない。
  const rows = new Map<number, PullRow>();
  for (const item of before?.rows ?? []) rows.set(item.number, item);
  for (const item of page.rows) rows.set(item.number, item);
  return { viewer: page.viewer, rows: Array.from(rows.values()), nextCursor: page.nextCursor,
    seen: page.nextCursor ? [...seen, page.nextCursor] : seen };
}

function matchesPullRequestQuery(row: PullRow, repo: string, query: string) {
  const terms = foldSearchText(query.trim()).split(/\s+/u);
  const haystack = foldSearchText([repo, row.title, row.branch, row.base, row.origin ?? "",
    row.author ?? "", "#" + row.number, ...row.labels, ...row.reviewers, ...row.teams].join(" "));
  return terms.every((term) => /^#\d+$/.test(term) ? term === "#" + row.number :
    term.startsWith("@") ? [row.author, ...row.reviewers].some((user) => user && "@" + user.toLowerCase() === term)
      : haystack.includes(term));
}

type Group = "authored" | "reviewRequested" | "others";
export function groupPulls(page: PullPage, repo: string, filters: PullFilter) {
  const buckets: Record<Group, PullRow[]> = { reviewRequested: [], authored: [], others: [] };
  const viewer = page.viewer.toLowerCase();
  for (const row of page.rows) {
    if ((filters.state !== "all" && filters.state !== row.state) ||
        (filters.review !== "all" && filters.review !== row.review) ||
        (filters.author && row.author?.toLowerCase() !== filters.author.toLowerCase()) ||
        (filters.label && !row.labels.some((name) => name.toLowerCase() === filters.label.toLowerCase())) ||
        !matchesPullRequestQuery(row, repo, filters.query)) continue;
    const key = row.author?.toLowerCase() === viewer ? "authored" :
      row.reviewers.some((name) => name.toLowerCase() === viewer) ? "reviewRequested" : "others";
    buckets[key].push(row);
  }
  return (["authored", "reviewRequested", "others"] as const)
    .filter((key) => buckets[key].length > 0).map((key) => ({ key, entries: buckets[key] }));
}

export function pullChoices(rows: readonly PullRow[], filters: PullFilter) {
  // 追加ページで表示中のラベル等が変わっても、選んだ条件を黙って外さない。
  const unique = (values: string[]) => {
    const found = new Map<string, string>();
    for (const value of values) {
      if (value && !found.has(value.toLowerCase())) found.set(value.toLowerCase(), value);
    }
    return Array.from(found.values()).sort((a, b) => a.localeCompare(b));
  };
  return { authors: unique([filters.author, ...rows.map((row) => row.author ?? "")]),
    labels: unique([filters.label, ...rows.flatMap((row) => row.labels)]) };
}
