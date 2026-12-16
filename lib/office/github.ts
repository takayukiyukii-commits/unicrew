import { foldSearchText } from "../fold-search";

export type GitHubSection = "issues" | "pulls";
export type CheckState = "passed" | "failed" | "pending" | "skipped" | "cancelled" | "unknown";
export type ActionsJob = { run: string; id: string };
export type ActionsLog = { text: string; truncated: boolean; filtered: boolean };

export interface GitHubItem {
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "closed";
  labels: string[];
  assignees?: string[] | null;
  base: string | null;
  changes: { base: string; total: number; files: { path: string; additions: number; deletions: number }[] } | null;
  head: string | null;
  conflict?: boolean | null;
  review?: "changesRequested" | "required" | "approved" | null;
  checks: { name: string; state: CheckState; job?: ActionsJob | null }[];
}
type FileChange = NonNullable<GitHubItem["changes"]>["files"][number];

// ファイル名と行数だけで見る順を提案する。変更の中身を読んだり、合否を推測したりしない。
const priority = { data: 0, setup: 1, code: 2, tests: 3, docs: 4 };
function topic(path: string): keyof typeof priority {
  const name = path.toLowerCase();
  if (/(^|\/)(__tests__|tests?|spec|e2e)\/|[._-](spec|test)\.[^/]+$/.test(name)) return "tests";
  if (/(^|\/)(migrations?|schema)\/|\.(sql|prisma)$/.test(name)) return "data";
  if (/(^|\/)(\.github\/workflows\/|dockerfile(\.|$)|cargo\.(toml|lock)$|package(-lock)?\.json$|pnpm-lock\.yaml$|yarn\.lock$|requirements\.txt$|pyproject\.toml$|tauri\.conf\.json$)/.test(name)) return "setup";
  if (/(^|\/)docs?\/|\.(md|mdx|rst)$/.test(name)) return "docs";
  return "code";
}

export function reviewSteps(files: readonly FileChange[], guided: boolean) {
  const steps = files.map((file) => ({ file, topic: topic(file.path) }));
  if (guided) steps.sort((a, b) => priority[a.topic] - priority[b.topic] ||
    (b.file.additions + b.file.deletions) - (a.file.additions + a.file.deletions));
  return steps;
}

export interface GitHubActivity {
  items: GitHubItem[];
  limited: boolean;
}

export interface IssueFilter {
  query: string;
  state: "open" | "closed" | "all";
  label: string;
  /** undefined はすべて、null は割り当てなし。取得できなかったら後者に含めない。 */
  assignee?: string | null;
}
export const openIssues: IssueFilter = { query: "", state: "open", label: "" };
export type SavedView = IssueFilter & { name: string };

export function filterIssues(items: GitHubItem[], filter: IssueFilter) {
  const query = foldSearchText(filter.query.trim());
  return items.filter((issue) => (filter.state === "all" || issue.state === filter.state) &&
    (!filter.label || issue.labels.includes(filter.label)) &&
    (filter.assignee === undefined || (filter.assignee === null ? issue.assignees?.length === 0
      : issue.assignees?.some((login) => login.toLowerCase() === filter.assignee?.toLowerCase()))) &&
    (/^#\d+$/.test(query) ? "#" + issue.number === query
      : /^@[\w[\]-]+$/.test(query) ? issue.assignees?.some((login) => "@" + login.toLowerCase() === query)
      : [issue.title, String(issue.number), ...issue.labels, ...(issue.assignees ?? [])].some((text) => foldSearchText(text).includes(query))));
}

// T3 Code 64fe9a63 IssueListFilterPickers.logic.ts と同じく、一覧外の保存済み条件を選択肢に残す。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function issueChoices(items: GitHubItem[], filter: IssueFilter) {
  function options(known: string[], selected?: string | null) {
    const choices = [...new Set(known)].sort((a, b) => a.localeCompare(b));
    if (selected && !choices.includes(selected)) choices.unshift(selected);
    return choices;
  }
  return {
    labels: options(items.flatMap((item) => item.labels), filter.label),
    assignees: options(items.flatMap((item) => item.assignees ?? []), filter.assignee),
  };
}

// 保存するのは利用者が選んだ条件だけ。Issue の内容や PR の結果は保存しない。
function viewKey(repo: string) {
  return "unicrew.issueViews.v1." + repo.toLowerCase();
}

export function loadViews(repo: string): SavedView[] {
  const raw: unknown = JSON.parse(localStorage.getItem(viewKey(repo)) ?? "[]");
  if (!Array.isArray(raw) || raw.some((v) => !v || typeof v.name !== "string" || !v.name.trim() ||
      (v.assignee !== undefined && v.assignee !== null && (typeof v.assignee !== "string" || !/^[\w[\]-]{1,100}$/.test(v.assignee))) ||
      !["open", "closed", "all"].includes(v.state) || typeof v.label !== "string" || typeof v.query !== "string")) {
    throw new Error("GITHUB_STORAGE");
  }
  return raw;
}

export function changeView(repo: string, name: string, filter?: IssueFilter, previous?: SavedView): SavedView[] {
  const latest = loadViews(repo);
  const key = name.trim();
  if (!key) throw new Error("GITHUB_STORAGE");
  const next = latest.filter((v) => v.name !== key);
  if (!filter) {
    const saved = latest.find((v) => v.name === key);
    if (!saved || !previous || saved.name !== previous.name || saved.state !== previous.state ||
        saved.label !== previous.label || saved.assignee !== previous.assignee || saved.query !== previous.query) throw new Error("GITHUB_VIEW_CHANGED");
  } else {
    if (latest.length !== next.length) throw new Error("GITHUB_DUPLICATE");
    next.push({ name: key, state: filter.state, query: filter.query, label: filter.label,
      ...(filter.assignee !== undefined ? { assignee: filter.assignee } : {}) });
  }
  localStorage.setItem(viewKey(repo), JSON.stringify(next));
  return next;
}

// PR の更新と取り込み先の更新を区別する。別窓の旧版から書き込んでも新版の印には触れない。
export function reviewKey(item: GitHubItem) {
  if (!item.head || !item.changes?.base) throw new Error("GITHUB_FORMAT");
  return ["unicrew.reviewed.v1", item.url.toLowerCase(), item.head, item.changes.base].join(".");
}

// ファイル単位で書き込む。省略された行や、別窓で同時に変更した別の行の印には触れない。
export function readReviewed(item: GitHubItem): Set<string> {
  const prefix = reviewKey(item) + ":";
  const marked = new Set<string>();
  for (const { path } of item.changes!.files) {
    const saved = localStorage.getItem(prefix + path);
    if (saved === "1") marked.add(path);
    else if (saved !== null) throw new Error("GITHUB_STORAGE");
  }
  return marked;
}

export function markReviewed(item: GitHubItem, path: string, checked: boolean): Set<string> {
  if (!item.changes?.files.some((file) => file.path === path)) throw new Error("GITHUB_FORMAT");
  const latest = readReviewed(item);
  const key = reviewKey(item) + ":" + path;
  if (checked) {
    localStorage.setItem(key, "1");
    latest.add(path);
  } else {
    localStorage.removeItem(key);
    latest.delete(path);
  }
  return latest;
}
