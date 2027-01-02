"use client";

import { useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { githubReviewChange, type GitHubProject, type GitHubSource } from "@/lib/tauri";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { actionThreads, keepReviewDraft, prepareReview, reviewActions, reviewDraft, reviewMaxLength, type ReviewAction } from "@/lib/office/github-actions";
import { reactionKinds, sameReview, type ReviewPage } from "@/lib/office/github-review";

const field = "w-full min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1.5 text-sm";
const errors = new Map<string, OfficeKey>([
  ["GITHUB_UNCERTAIN", "ghAct.unknown"], ["GITHUB_SUBJECT_CHANGED", "ghAct.changed"], ["BRANCH_CHANGED", "ghAct.changed"],
  ["GITHUB_BUSY", "ghAct.busy"], ["GITHUB_NAME", "ghAct.name"], ["GITHUB_OPERATION", "ghAct.invalid"],
  ["GITHUB_LOCAL_ONLY", "ghAct.off"], ["GITHUB_TIMEOUT", "github.timeout"],
]);

export type GitHubChangeState = { sending: boolean; onSending: (sending: boolean, sent?: boolean) => void };

export function GitHubActions({ page, source, project, busy, sending, onSending }: GitHubChangeState & {
  page: ReviewPage; source: GitHubSource; project: GitHubProject; busy: boolean;
}) {
  const { t, locale } = useOfficeT();
  const { number, head } = page.target;
  const ops = reviewActions(page);
  const [kept] = useState(() => reviewDraft(project.repo, number));
  // 版が変わっていたら、本文だけ残して宛先は選び直してもらう。古い版を読んで書いた承認を、そのまま送らせない。
  const [action, setAction] = useState<ReviewAction | "">(() => kept?.head === head ? ops.find((op) => op === kept.action) ?? "" : "");
  const [value, setValue] = useState(() => action && actionThreads(page, action).some((v) => v.id === kept?.value) ? kept!.value : "");
  const [messages, setMessages] = useState(kept?.bodies ?? {});
  const [status, setStatus] = useState<OfficeKey | null>(null);
  const [stale, setStale] = useState(false);
  const pending = useRef(false);
  if (!ops.length || !sameReview(page.data, project, page.target)) return null;
  const subject = page.data.subject;
  const threadOp = action === "reply" || action === "resolve" || action === "reopen";
  const threads = threadOp ? actionThreads(page, action) : [];
  const selected = threads.find((v) => v.id === value);
  const hasBody = action === "comment" || action === "approve" || action === "changes" || (action === "reply" && !!selected);
  // 返信先や承認の種類を変えても、別の宛先に入力途中の本文を渡さない。
  const key = action + "/" + value;
  const body = messages[key] ?? "";
  const choice = prepareReview(page, action, value, body);
  const write = (text: string, sent = false) => {
    const bodies = { ...messages, [key]: text };
    setMessages(bodies);
    keepReviewDraft(project.repo, number, { head, action: sent ? "" : action, value, bodies });
  };
  const check = async () => {
    if (!choice || busy || sending || pending.current || stale) return;
    pending.current = true;
    setStatus(null);
    onSending(true);
    let sent = false;
    try {
      sent = await githubReviewChange(source, project, page, choice, locale === "en");
      if (!sent) setStatus("ghAct.cancel");
      else if (hasBody) write("", true);
    } catch (e) {
      const code = e instanceof Error ? e.message : String(e);
      const next = errors.get(code) ?? "ghAct.unknown";
      if (next === "ghAct.unknown" || next === "ghAct.changed" || next === "ghAct.off") setStale(true);
      setStatus(next);
    } finally {
      pending.current = false;
      onSending(false, sent);
    }
  };
  const waiting = hasBody ? [] : Object.entries(messages).filter(([, text]) => text.trim());
  // いま送れない分（閉じた PR・下書きの PR・返信できない指摘）に「続きから書けます」と言わない。ほかの枚にある指摘は、まだ送れるものとして扱う。
  const canSend = ([name]: [string, string]) => {
    const at = name.indexOf("/"), op = name.slice(0, at), id = name.slice(at + 1);
    if (op !== "reply") return ops.some((v) => v === op);
    if (subject.threads?.nodes.some((v) => v.id === id)) return actionThreads(page, op).some((v) => v.id === id);
    return !subject.closed && (page.history.length > 0 || !!subject.threads?.pageInfo.hasNextPage);
  };
  // 閉じた PR には送れないので、要らなくなった書きかけはここで消せるようにする。
  const discard = async (name: string) => {
    if (!await askUser(t("ghAct.discardAsk"), { ok: t("ghAct.discard"), cancel: t("ghAct.keep") })) return;
    const bodies = { ...messages };
    delete bodies[name];
    setMessages(bodies);
    keepReviewDraft(project.repo, number, { head, action, value, bodies });
  };
  const select = action === "react" || action === "removeLabel" || action === "unassign" || threadOp;
  const target = action === "react" ? "ghAct.reaction" : threadOp ? "ghAct.thread" : action === "team" ? "ghAct.teamName"
    : action === "addLabel" || action === "removeLabel" ? "github.label" : "ghAct.login";
  const bad = !choice && ((hasBody && body.length > 0) || (!hasBody && value.length > 0));
  return <details data-gh-actions="" open={!!kept} className="min-w-0">
    <summary className="cursor-pointer py-1 font-medium">{t("ghAct.open")}</summary>
    <p className="my-1" dir="ltr"><bdi>@{page.data.viewer}</bdi> · <bdi>{project.repo} #{subject.number}</bdi>
      {subject.head && <> · <code>{subject.head.slice(0, 10)}</code></>}</p>
    <p>{t("ghAct.warning")}</p>
    <fieldset disabled={busy || sending} className="mt-2 grid min-w-0 gap-2">
      <label>{t("ghAct.action")}
        <select data-gh-action="" disabled={stale} value={action} className={field} onChange={(e) => {
          setAction(ops.find((op) => op === e.target.value) ?? ""); setValue(""); setStatus(null);
        }}>
          <option value="">{t("ghAct.pick")}</option>
          {ops.map((op) => <option key={op} value={op}>{t(`ghAct.${op}`)}</option>)}
        </select>
      </label>
      {action && (select ? <label>{t(target)}
        <select data-gh-target="" disabled={stale} value={value} className={field} onChange={(e) => { setValue(e.target.value); setStatus(null); }}>
          <option value="">{t("ghAct.pick")}</option>
          {action === "react" && reactionKinds.map((kind) => <option key={kind} value={kind}>
            {t(subject.reactions.some((r) => r.content === kind && r.mine) ? "ghAct.remove" : "ghAct.add")} · {t(`ghReview.${kind}`)}
          </option>)}
          {action === "removeLabel" && subject.labels.nodes.map((v) => <option key={v.id} value={v.name}>{v.name}</option>)}
          {action === "unassign" && subject.assignees?.nodes.map((v) => <option key={v.id} value={v.login}>{v.login}</option>)}
          {threads.map((thread) => <option key={thread.id} value={thread.id}>
            {(subject.threads?.nodes.indexOf(thread) ?? 0) + 1} · {thread.path}{thread.line || thread.originalLine ? ":" + (thread.line ?? thread.originalLine) : ""}
          </option>)}
        </select>
      </label> : !hasBody && <label>{t(target)}
        <input data-gh-target="" readOnly={stale} autoComplete="off" className={field} value={value} maxLength={100}
          onChange={(e) => { setValue(e.target.value); setStatus(null); }} />
      </label>)}
      {selected && <div className="max-h-28 overflow-auto [overflow-wrap:anywhere]" tabIndex={0}>
        <bdi>{selected.path}</bdi> · <bdi>{selected.id}</bdi> · {t(selected.isResolved ? "ghReview.resolved" : "ghReview.unresolved")}
        {selected.isOutdated && <> · {t("ghReview.outdated")}</>}
        <p className="whitespace-pre-wrap" dir="auto">{selected.comments.nodes[0]?.body}</p>
      </div>}
      {hasBody && <label>{t("ghAct.body")} · {body.length}/{reviewMaxLength}
        <textarea data-gh-body="" className={field} rows={3} value={body} readOnly={stale}
          onChange={(e) => { write(e.target.value); setStatus(null); }} />
      </label>}
      {[true, false].map((ready) => [ready, waiting.filter((v) => canSend(v) === ready)] as const).map(([ready, list]) => list.length > 0 &&
        <div key={String(ready)} data-gh-kept="" role="status">
          <p>{t(ready ? "ghAct.kept" : subject.closed ? "ghAct.keptClosed" : "ghAct.keptOff")}</p>
          {list.map(([name, text]) => <div key={name}>
            <p className="max-h-28 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">{text}</p>
            <button type="button" className="py-1 underline" onClick={() => void discard(name)}>{t("ghAct.discard")}</button>
          </div>)}
        </div>)}
      {bad && <p role="alert">{t("ghAct.badInput")}</p>}
      {action && <button type="button" data-gh-send="" className="justify-self-start py-1 font-semibold underline disabled:opacity-50"
        onClick={() => void check()} disabled={!choice || stale}>{t("ghAct.check")}</button>}
    </fieldset>
    {sending && pending.current && <p role="status">{t("ghAct.checking")}</p>}
    {status && <p role={status === "ghAct.cancel" ? "status" : "alert"}>{t(status)}</p>}
  </details>;
}
