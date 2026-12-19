import type { GitHubProject, GitHubSource } from "../tauri";
import type { Office } from "./types";
import type { GitHubItem } from "./github";

export interface PullStatus {
  number: number;
  head: string;
  state: "open" | "merged" | "closed";
  mergedAt: number | null;
}
export interface ChatPull extends PullStatus {
  context: string;
  branch: string;
  repo: string;
  searchBranch: string;
}

export function pullContext(office: Office) {
  return JSON.stringify([office.id, office.createdAt, office.workspace, office.folderVisit, office.worktree?.branch, office.localBranch?.current]);
}

export function validPull(pull: ChatPull) {
  return !!pull && Number.isSafeInteger(pull.number) && pull.number > 0 && pull.number <= 4294967295 &&
    typeof pull.head === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pull.head) &&
    typeof pull.repo === "string" && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(pull.repo) &&
    [pull.context, pull.branch, pull.searchBranch].every((s) => typeof s === "string" && !!s && !/\p{Cc}/u.test(s)) &&
    (pull.state === "merged" ? Number.isSafeInteger(pull.mergedAt) && pull.mergedAt! > 0 && pull.mergedAt! <= 8.64e15 :
      (pull.state === "open" || pull.state === "closed") && pull.mergedAt === null);
}

export function pullHere(office: Office, pull?: ChatPull): ChatPull | undefined {
  return pull && validPull(pull) && pullContext(office) === pull.context ? pull : undefined;
}

export function pullMatches(pull: ChatPull, office: Office, source: GitHubSource, project: GitHubProject) {
  return !!pullHere(office, pull) && office.workspace === source.workspace && pull.head === source.head &&
    pull.branch === source.branch && pull.searchBranch === project.searchBranch && pull.repo === project.repo;
}

export function connectPull(office: Office, source: GitHubSource, project: GitHubProject, item: GitHubItem) {
  const expected = office.worktree?.branch ?? office.localBranch?.current;
  const pull: ChatPull = { number: item.number, context: pullContext(office), branch: source.branch, repo: project.repo,
    searchBranch: project.searchBranch, head: source.head, state: "open", mergedAt: null };
  if (!office.workspace || source.workspace !== office.workspace || (expected && expected !== source.branch) ||
    (item.state !== "open" && item.state !== "draft") || item.head !== source.head ||
    item.url.toLowerCase() !== `https://github.com/${project.repo}/pull/${item.number}`.toLowerCase() || !validPull(pull)) return;
  return pull;
}

/** 同じブランチを別のPRに使い直しても、結びつけた1件の状態だけを更新する。 */
export function confirmPull(pull: ChatPull, status: PullStatus, now: number): ChatPull | undefined {
  if (!status || status.head !== pull.head || status.number !== pull.number ||
    (pull.state === "merged" && (status.state !== "merged" || status.mergedAt !== pull.mergedAt))) return;
  const next = { ...pull, state: status.state, mergedAt: status.mergedAt };
  if (!validPull(next) || (next.mergedAt !== null && next.mergedAt > now)) return;
  return next;
}
