import type { ToolReview } from "./tool-review";

// 本人が選んだ同一の表示だけ。接続・会話を移ったときや30分を過ぎたときは捨てる。
export type ReviewScope = { connection: symbol; officeId: string; args: string; live: () => boolean };
export type SameReview = ReviewScope & {
  until: number; action: string; provider: string; title: string; detail: string;
};

export function repeatable(request: ToolReview): request is ToolReview & { scope: ReviewScope } {
  return !!request.scope && request.purpose === "share" && !request.entry && !request.files &&
    !request.choose && !request.rate && !!request.detail &&
    (request.action === "worktree_status" || request.action === "worktree_list");
}
export function grantReview(request: ToolReview, now = Date.now()): SameReview | null {
  if (!repeatable(request) || !request.scope.live() || !request.current() || now >= request.expires) return null;
  const { action,provider,title,detail }=request;
  return { ...request.scope, action,provider,title,detail,until:now+30*60_000 };
}
export function sameReview(grant: SameReview | null, request: ToolReview, now = Date.now()) {
  return !!grant && repeatable(request) && now < grant.until && now < request.expires &&
    grant.connection === request.scope.connection && grant.officeId === request.scope.officeId &&
    grant.args === request.scope.args && grant.provider === request.provider && grant.action === request.action &&
    grant.title === request.title && grant.detail === request.detail && grant.live() && request.scope.live() && request.current();
}
