// T3 Code 64fe9a63 の pullRequestEditing.ts の権限判定と pullRequestReactions.ts の並びを GitHub の応答に合わせた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { reactionKinds, type ReactionKind, type ReviewPage, type CommentThread } from "./github-review";

export type GitHubChoice =
  | { kind: "react"; content: ReactionKind; add: boolean }
  | { kind: "label"; name: string; add: boolean }
  | { kind: "assign"; login: string; add: boolean }
  | { kind: "request"; login: string; team: boolean }
  | { kind: "reply"; thread: string; body: string }
  | { kind: "resolve"; thread: string; resolve: boolean }
  | { kind: "review"; event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES"; body: string };

export type ReviewAction = "react" | "addLabel" | "removeLabel" | "assign" | "unassign" | "request" | "team"
  | "reply" | "resolve" | "reopen" | "comment" | "approve" | "changes";
export const reviewMaxLength = 1200;

/** 書きかけの本文（操作と宛先ごと）。head・action・value は、最後に書いた版と宛先。 */
export type ReviewDraft = { head: string | null; action: ReviewAction | ""; value: string; bodies: Record<string, string> };
// 読み直し・前後の指摘・画面の開け閉めでは消さず、送れた物だけ消す。端末には保存しない（アプリを終えると消える）。
const drafts = new Map<string, ReviewDraft>();
const draftKey = (repo: string, number: number) => repo.toLowerCase() + "#" + number;
export const reviewDraft = (repo: string, number: number) => drafts.get(draftKey(repo, number));
export const hasReviewDrafts = () => drafts.size > 0;
export function keepReviewDraft(repo: string, number: number, draft: ReviewDraft) {
  const key = draftKey(repo, number);
  if (Object.values(draft.bodies).some((body) => body.trim())) drafts.set(key, draft);
  else drafts.delete(key);
}

function visible(text: string, body = false, limit = 100) {
  return !!text.trim() && (body ? text.length <= reviewMaxLength : text.trim() === text && text.length <= limit)
    && !/[\p{Cc}\u00ad\u034f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/u.test(body ? text.replaceAll("\n", "") : text);
}

function threadAllowed(thread: CommentThread, op: ReviewAction) {
  if (!thread.comments.nodes.length || !visible(thread.path, false, 300)) return false;
  if (op === "reply") return thread.viewerCanReply;
  if (op === "resolve") return !thread.isResolved && thread.viewerCanResolve;
  return op === "reopen" && thread.isResolved && thread.viewerCanUnresolve;
}

export function actionThreads(page: ReviewPage, op: ReviewAction) {
  const s = page.data.subject;
  return s.closed ? [] : s.threads?.nodes.filter((v) => threadAllowed(v, op)) ?? [];
}

export function reviewActions(page: ReviewPage): ReviewAction[] {
  const { subject: s, viewer, revision, changesAvailable } = page.data;
  if (!changesAvailable || !viewer || !revision || s.number !== page.target.number || s.head !== page.target.head ||
      s.kind !== (s.head ? "PullRequest" : "Issue")) return [];
  const ops: ReviewAction[] = ["react"];
  if (s.viewerCanUpdate && s.labels.totalCount === s.labels.nodes.length) {
    ops.push("addLabel");
    if (s.labels.nodes.length) ops.push("removeLabel");
  }
  if (s.kind === "Issue") {
    if (s.viewerCanUpdate && s.assignees && s.assignees.totalCount === s.assignees.nodes.length) {
      ops.push("assign");
      if (s.assignees.nodes.length) ops.push("unassign");
    }
  } else if (!s.closed) {
    if (s.isDraft === false) {
      if (s.viewerCanUpdate && s.requests && s.requests.totalCount === s.requests.nodes.length) ops.push("request", "team");
      ops.push("comment");
      if (s.author && s.author.login.toLowerCase() !== viewer.toLowerCase()) ops.push("approve", "changes");
    }
    for (const op of ["reply", "resolve", "reopen"] as const) if (actionThreads(page, op).length) ops.push(op);
  }
  return ops;
}

// 解除や取り消しは明示的な操作に固定。再読込で追加と削除を反転させない。
export function prepareReview(page: ReviewPage, op: ReviewAction | "", value: string, body: string): GitHubChoice | null {
  if (!op || !reviewActions(page).includes(op)) return null;
  const s = page.data.subject;
  const match = (login?: string | null) => login?.toLowerCase() === value.toLowerCase();
  switch (op) {
    case "react": {
      const content = reactionKinds.find((v) => v === value);
      return content ? { kind: "react", content, add: !s.reactions.some((r) => r.content === content && r.mine) } : null;
    }
    case "addLabel": case "removeLabel": {
      const add = op === "addLabel";
      if (!visible(value) || s.labels.nodes.some((l) => l.name === value) === add) return null;
      return { kind: "label", name: value, add };
    }
    case "assign": case "unassign": case "request": case "team": {
      if (!visible(value) || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(value)) return null;
      if (op === "request" || op === "team") {
        const team = op === "team";
        if ((!team && match(s.author?.login)) || s.requests?.nodes.some(({ requestedReviewer: r }) => match(team ? r?.slug : r?.login))) return null;
        return { kind: "request", login: value, team };
      }
      const add = op === "assign";
      if (s.assignees?.nodes.some((a) => match(a.login)) === add) return null;
      return { kind: "assign", login: value, add };
    }
    case "reply": case "resolve": case "reopen":
      if (!actionThreads(page, op).some((v) => v.id === value)) return null;
      if (op === "reply") return visible(body, true) ? { kind: "reply", thread: value, body } : null;
      return { kind: "resolve", thread: value, resolve: op === "resolve" };
    case "comment": case "approve": case "changes":
      return visible(body, true) ? { kind: "review", event: op === "comment" ? "COMMENT" : op === "approve" ? "APPROVE" : "REQUEST_CHANGES", body } : null;
  }
}
