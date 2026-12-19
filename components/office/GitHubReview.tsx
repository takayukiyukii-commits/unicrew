"use client";

import { GitHubMerge } from "./GitHubMerge";
import { GitHubActions, type GitHubChangeState } from "./GitHubActions";
import { useEffect, useRef, useState } from "react";
import { githubProject, githubReview, type GitHubProject, type GitHubSource } from "@/lib/tauri";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { quotedThread, reactionKinds, sameReview, threadPage, type ReviewPage } from "@/lib/office/github-review";
import { canCopyInstruction } from "@/lib/office/conversation-fork";

const button = "rounded py-1 font-medium underline underline-offset-2 disabled:opacity-50";
export type SubjectRef = { number: number; head: string | null };

export function GitHubReview({ item, project, source, onDraft, sending = false, onSending }: Partial<GitHubChangeState> & {
  item: SubjectRef; project: GitHubProject; source: GitHubSource; onDraft: (text: string) => boolean;
}) {
  const { t } = useOfficeT();
  const pull = !!item.head;
  const [page, setPage] = useState<ReviewPage | null>(null);
  const [reading, setBusy] = useState(false);
  const busy = reading || sending;
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<OfficeKey | null>(null);
  const seq = useRef(0);
  const anchor = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  useEffect(() => () => { ++seq.current; }, []);
  const accept = (n: number) => n === seq.current && !!anchor.current?.closest("dialog[open]");
  const close = () => {
    ++seq.current;
    pending.current = false;
    setPage(null);
    setError(null);
    setBusy(false);
    anchor.current?.focus({ preventScroll: true });
  };
  const read = async (direction: "read" | "next" | "back") => {
    if (pending.current) return;
    const next = threadPage({ number: item.number, head: item.head }, page, direction);
    if (!next) { setError("ghReview.changed"); return; }
    const n = ++seq.current;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const data = await githubReview(source, project, next.target);
      if (!accept(n)) return;
      if (!sameReview(data, project, next.target, page?.data)) throw new Error("GITHUB_SUBJECT_CHANGED");
      setVersion((n) => n + 1);
      setPage({ ...next, data });
      if (direction !== "read") {
        anchor.current?.focus({ preventScroll: true });
        anchor.current?.scrollIntoView({ block: "nearest" });
      }
    } catch (e) {
      if (!accept(n)) return;
      const code = e instanceof Error ? e.message : String(e);
      if (code === "GITHUB_SUBJECT_CHANGED" || code === "BRANCH_CHANGED") {
        setPage(null);
        setError("ghReview.changed");
      } else setError(code === "GITHUB_LARGE" ? "github.large" : code === "GITHUB_TIMEOUT" ? "github.timeout" : "github.query");
    } finally {
      if (n === seq.current) { pending.current = false; setBusy(false); }
    }
  };

  const copyDraft = async (quote: string) => {
    if (pending.current || !page || !item.head) return;
    const n = ++seq.current;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const latest = await githubProject(source);
      if (!accept(n)) return;
      if (latest.repo !== project.repo || latest.searchBranch !== project.searchBranch) throw new Error("BRANCH_CHANGED");
      const text = t("ghReview.draftText", { url: page.data.subject.url, head: item.head }) + "\n\n" + quote;
      if (!canCopyInstruction(text) || !onDraft(text)) { setError("review.lost"); return; }
      anchor.current?.closest("dialog")?.close();
    } catch {
      if (accept(n)) setError("github.tryAgain");
    } finally {
      if (n === seq.current) { pending.current = false; setBusy(false); }
    }
  };

  const subject = page?.data.subject;
  const threads = subject?.threads;
  const reactions = subject?.reactions.filter((r) => r.reactors.totalCount > 0) ?? [];
  const hint = t(pull ? "ghReview.notice" : "ghReview.noticeIssue");
  return <div data-gh-detail={item.number} className="min-w-0 space-y-1 text-xs [overflow-wrap:anywhere]">
    <button ref={anchor} disabled={sending} type="button" aria-expanded={!!page} className={button}
      title={page || busy ? undefined : hint} aria-description={page || busy ? undefined : hint}
      onClick={page || reading ? close : () => void read("read")}>
      {t(page || reading ? "ghReview.hide" : pull ? "ghReview.read" : "ghReview.issue")}
    </button>
    {reading && <p role="status">{t("github.connection")}</p>}
    {error && <p role="alert">{t(error)}</p>}
    {page && subject && <div className="grid min-w-0 gap-2 rounded-lg bg-[var(--color-bg)] p-2" data-gh-result="">
      <p className="min-w-0"><bdi>@{page.data.viewer}</bdi> · {t("ghReview.reactions")} · {!reactions.length && t("ghReview.none")}
        {reactions.map((reaction) => {
          const kind = reactionKinds.find((v) => v === reaction.content);
          return <span className="me-2 inline-block" key={reaction.content}>
            {kind ? t(`ghReview.${kind}`) : <bdi>{reaction.content}</bdi>} {reaction.reactors.totalCount}
            {reaction.mine && <> ({t("ghReview.me")})</>}
          </span>;
        })}
      </p>
      {subject.labels.nodes.length > 0 && <p>{t("github.label")} · {subject.labels.nodes.map((l) =>
        <bdi className="me-2" key={l.id}>{l.name}</bdi>)}
        {subject.labels.totalCount > subject.labels.nodes.length && t("ghReview.more")}
      </p>}
      {!!subject.assignees?.nodes.length && <p>{t("github.assignee")} · {subject.assignees.nodes.map((who) =>
        <bdi className="me-2" key={who.id}>@{who.login}</bdi>)}
        {subject.assignees.totalCount > subject.assignees.nodes.length && t("ghReview.more")}
      </p>}
      {!!subject.requests?.nodes.length && <p>{t("ghAct.requested")} · {subject.requests.nodes.map(({ requestedReviewer: r }, i) =>
        <bdi className="me-2" key={r?.id ?? i}>{r?.login || r?.slug ? "@" + (r.login || r.slug) : t("ghReview.commentAuthor")}</bdi>)}
        {subject.requests.totalCount > subject.requests.nodes.length && t("ghReview.more")}
      </p>}
      {threads && <>
        <p className="font-semibold">{t("ghReview.threads", { count: threads.totalCount })}</p>
        {threads.nodes.map((thread) => {
          const quote = quotedThread(page, thread, project, source);
          return <section className="grid min-w-0 gap-1" key={thread.id} data-gh-thread="">
            <p><bdi dir="ltr">{thread.path}{thread.line !== null ? ":" + thread.line : ""}</bdi> · {t(thread.diffSide === "LEFT" ? "ghReview.before" : "ghReview.after")}
              {thread.line === null && thread.originalLine !== null && <> · {t("ghReview.original", { line: thread.originalLine })}</>}</p>
            <p className="font-semibold">{t(thread.isResolved ? "ghReview.resolved" : "ghReview.unresolved")}
              {thread.isOutdated && <> · {t("ghReview.outdated")}</>}</p>
            {thread.comments.nodes.map((comment) => <div key={comment.id} className="min-w-0">
              <bdi>{comment.author ? "@" + comment.author.login : t("ghReview.commentAuthor")}</bdi>
              {/* 外部本文の画像・リンクやHTMLを自動で開かない。 */}
              <p className="max-h-48 overflow-auto whitespace-pre-wrap text-sm" dir="auto" tabIndex={0}>{comment.body}</p>
            </div>)}
            {thread.comments.totalCount > thread.comments.nodes.length && <p>{t("ghReview.more")}</p>}
            {quote && <button type="button" disabled={busy} className={button + " justify-self-start"}
              onClick={() => void copyDraft(quote)}>{t("ghReview.draft")}</button>}
          </section>;
        })}
        <div className="flex flex-wrap gap-3">
          {page.history.length > 0 && <button type="button" className={button} disabled={busy}
            onClick={() => void read("back")}>{t("ghReview.back")}</button>}
          {threads.pageInfo.hasNextPage && <button type="button" className={button} disabled={busy}
            onClick={() => void read("next")}>{t("ghReview.next")}</button>}
        </div>
      </>}
      {pull && onSending && <GitHubMerge key={"merge."+version} page={page} source={{...source,project}} busy={busy} onSending={onSending}/>}
      {page.data.changesAvailable && onSending && <GitHubActions key={version} page={page} source={source} project={project}
        busy={busy} sending={sending} onSending={onSending} />}
      <button type="button" className={button + " justify-self-start"} disabled={busy} onClick={() => void read("read")}>{t("pulls.refresh")}</button>
    </div>}
  </div>;
}
