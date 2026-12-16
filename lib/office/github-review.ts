import type { GitHubProject, GitHubSource } from "../tauri";
import { canCopyInstruction } from "./conversation-fork";

export type ReviewTarget = { number: number; head: string | null; after: string | null };
export type ReviewPage = { target: ReviewTarget; history: (string | null)[]; data: ReviewResult };
export const reactionKinds = ["THUMBS_UP", "THUMBS_DOWN", "LAUGH", "HOORAY", "CONFUSED", "HEART", "ROCKET", "EYES"] as const;
export type ReactionKind = typeof reactionKinds[number];
type Items<T> = { totalCount: number; nodes: T[] };
type Login = { login: string };
export type CommentThread = {
  id: string;
  path: string;
  line: number | null;
  originalLine: number | null;
  diffSide: "LEFT" | "RIGHT";
  isResolved: boolean;
  isOutdated: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  viewerCanReply: boolean;
  comments: Items<{ id: string; author: Login | null; body: string; updatedAt: string }>;
};
export type ReviewResult = {
  revision: string;
  viewer: string;
  changesAvailable: boolean;
  subject: {
    id: string; kind: "Issue" | "PullRequest"; title: string; number: number; updatedAt: string; url: string;
    head: string | null; branch: string | null; fork: boolean | null; isDraft: boolean | null;
    viewerCanUpdate: boolean; closed: boolean; author: Login | null;
    labels: Items<{ id: string; name: string }>;
    requests: Items<{ requestedReviewer: { kind: string; login: string | null; slug: string | null; id: string | null } | null }> | null;
    assignees: Items<Login & { id: string }> | null;
    reactions: { content: string; mine: boolean; reactors: { totalCount: number } }[];
    threads: Items<CommentThread> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } } | null;
  };
};

export function threadPage(target: Omit<ReviewTarget, "after">, page: ReviewPage | null, direction: "next" | "back" | "read") {
  if (direction === "read") return { target: { ...target, after: null }, history: [] };
  if (!page || page.target.number !== target.number || page.target.head !== target.head) return null;
  if (direction === "back") return page.history.length
    ? { target: { ...target, after: page.history[page.history.length - 1] }, history: page.history.slice(0, -1) } : null;
  const info = page.data.subject.threads?.pageInfo;
  if (!info?.hasNextPage || !info.endCursor || info.endCursor === page.target.after || page.history.includes(info.endCursor)) return null;
  return { target: { ...target, after: info.endCursor }, history: [...page.history, page.target.after] };
}

export function sameReview(data: ReviewResult, project: GitHubProject, target: ReviewTarget, previous?: ReviewResult) {
  const item = data.subject;
  return (!previous || (previous.viewer === data.viewer && previous.subject.id === item.id))
    && item.number === target.number && item.head === target.head && item.kind === (target.head ? "PullRequest" : "Issue")
    && item.url.toLowerCase() === `https://github.com/${project.repo}/${target.head ? "pull" : "issues"}/${target.number}`.toLowerCase();
}

// 読むだけなら他のブランチも対象。AI への依頼には手元と同じブランチ、同じ版の未解決の指摘だけを使う。
export function quotedThread(page: ReviewPage, thread: CommentThread, project: GitHubProject, source: GitHubSource) {
  const item = page.data.subject;
  if (!sameReview(page.data, project, page.target) || item.closed || item.fork !== false || item.head !== source.head ||
      item.branch !== project.searchBranch || !item.threads?.nodes.includes(thread) || thread.isResolved || thread.isOutdated) return null;
  const body = thread.comments.nodes[0]?.body;
  if (!body?.trim()) return null;
  // コメントを命令文に展開せず、どこまでが原文か分かるように行ごとに引用する。
  const quote = [thread.path, body].join("\n").split(/\r\n?|\n/u).map((line) => "> " + line).join("\n");
  return canCopyInstruction(quote) ? quote : null;
}
