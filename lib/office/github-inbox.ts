import { foldSearchText } from "../fold-search";
import { projectRoot, readProjectRaw } from "../project-preferences";
import { parseRepositories, repositoryListKey } from "../project-repositories";
import type { GitHubSection } from "./github";
import { listProjects } from "./project-list";
import { closedProjects } from "./store";
import type { Office } from "./types";

// フォルダを選ばなくても出す一覧（src-tauri/src/github_activity/inbox.rs が1回で集める）。
export const inboxGroups = ["here", "review", "mine", "other"] as const;
export type InboxGroup = (typeof inboxGroups)[number];
export interface InboxRow {
  group: InboxGroup;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  author: string | null;
  updated: string;
}
export interface Inbox { viewer: string; here: string | null; rows: InboxRow[]; more: boolean; unread: string[] }

/** 受け取る側も24か所までしか見ない。新しく使った物から渡す。 */
const FOLDERS = 40;

/** 会話のフォルダのほかに見る場所。登録したプロジェクトと、その関連リポジトリ。中のフォルダは探さない。 */
export function inboxFolders(office: Office, offices: Office[]): string[] {
  const found = new Set<string>();
  for (const root of [projectRoot(office), ...listProjects(offices, closedProjects()).map((p) => p.root)]) {
    if (!root) continue;
    found.add(root);
    for (const folder of parseRepositories(readProjectRaw(repositoryListKey(root)))?.folders ?? []) found.add(folder.path);
  }
  if (office.workspace) found.delete(office.workspace);
  return [...found].slice(0, FOLDERS);
}

export function findInbox(rows: InboxRow[], query: string): InboxRow[] {
  const terms = foldSearchText(query.trim()).split(/\s+/u).filter(Boolean);
  return terms.length ? rows.filter((row) => {
    const text = foldSearchText([row.repo, row.title, "#" + row.number, row.author ? "@" + row.author : ""].join(" "));
    return terms.every((term) => /^#\d+$/.test(term) ? term === "#" + row.number : text.includes(term));
  }) : rows;
}

/** 本人に関わる物を、同じ状態のまま GitHub で全部見る。読んだ分より多いときの続き。 */
export const inboxPage = (section: GitHubSection, closed: boolean) => "https://github.com/" + section + "?q=" +
  encodeURIComponent(`is:${closed ? "closed" : "open"} is:${section === "pulls" ? "pr" : "issue"} involves:@me archived:false sort:updated-desc`);

/** 「3時間前」。1分に満たない物は「今」。 */
export function ago(at: number, now: number, locale: string) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (!Number.isFinite(minutes)) return "";
  const [unit, size] = minutes >= 1440 ? ["day", 1440] as const : minutes >= 60 ? ["hour", 60] as const : ["minute", 1] as const;
  return new Intl.RelativeTimeFormat(locale, { style: "narrow", numeric: "auto" }).format(-Math.floor(minutes / size), unit);
}
