"use client";

import { useEffect, useRef, useState } from "react";
import {
  commitFiles, commitPage, matchesCommit, savedComparison,
  type CommitFiles, type CommitPage, type CommitRow, type CommitSource,
} from "@/lib/office/commit-history";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import type { ReviewRequest } from "@/lib/office/line-review";

const action = "max-w-full py-1 text-left underline underline-offset-4 disabled:opacity-50 [overflow-wrap:anywhere]";
type Page = CommitPage & { offset: number; scope: string | null };
type Details = { commit: string; changes: CommitFiles };

export function CommitHistory({ source, recent, base, onReview }: {
  source: CommitSource;
  recent: CommitRow[];
  base?: string;
  onReview: (request: ReviewRequest, origin: HTMLButtonElement) => void;
}) {
  const { t } = useOfficeT();
  const [page, setPage] = useState<Page>();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Details>();
  const [waiting, setWaiting] = useState<string>();
  const [error, setError] = useState<OfficeKey>();
  const version = useRef(0);
  useEffect(() => () => { version.current++; }, []);
  const fail = (err: unknown) => setError(String(err).includes("REPOSITORY_CHANGED") ? "repos.changed"
    : String(err).includes("BRANCH_CHANGED") ? "changes.retry" : "commits.failed");
  const list = async (scope: string | null, offset = 0) => {
    const n = ++version.current;
    setWaiting("page");
    setSelected(undefined);
    setError(undefined);
    try {
      const records = await commitPage(source, offset, scope, page?.scope === scope ? page.base : null);
      if (version.current === n) {
        setPage({ ...records, offset, scope });
        setQuery("");
      }
    } catch (err) {
      if (version.current === n) fail(err);
    } finally {
      if (version.current === n) setWaiting(undefined);
    }
  };
  const open = async (commit: string) => {
    const n = ++version.current;
    setSelected(undefined);
    setError(undefined);
    if (selected?.commit === commit || waiting === commit) {
      setWaiting(undefined);
      return;
    }
    setWaiting(commit);
    try {
      const changes = await commitFiles(source, commit);
      if (version.current === n) setSelected({ commit, changes });
    } catch (err) {
      if (version.current === n) fail(err);
    } finally {
      if (version.current === n) setWaiting(undefined);
    }
  };
  const rows = (page?.commits ?? recent).filter((row) => matchesCommit(row, query));
  const offset = page?.offset ?? 0;
  const stale = error === "changes.retry" || error === "repos.changed";
  return <details data-commit-history="" onToggle={(e) => {
    if (!e.currentTarget.open) {
      version.current++;
      setWaiting(undefined);
    } else if (!page && !stale) void list(null);
  }}>
    <summary className="cursor-pointer py-1 font-semibold">{t("changes.history")}</summary>
    <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
      {base && <label className="flex min-w-0 items-start gap-1.5 py-1">
        <input type="checkbox" className="mt-0.5 shrink-0" checked={!!page?.scope} disabled={stale || waiting === "page"}
          onChange={(e) => void list(e.target.checked ? base : null)} />
        <span>{t("commits.since", { base })}</span>
      </label>}
      {page && page.commits.length > 0 && <>
        <input type="search" className="w-full min-w-0 rounded-lg bg-[var(--color-panel)] px-2 py-1.5 text-[var(--color-text)]"
          aria-label={t("commits.search")} placeholder={t("commits.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
        {(page.more || offset > 0) && <div className="flex flex-wrap items-center justify-between gap-1">
          <button type="button" className={action} disabled={stale || !offset || waiting === "page"}
            onClick={() => void list(page.scope, Math.max(0, offset - 100))}>{t("commits.newer")}</button>
          <span>{t("commits.page", { from: offset + 1, to: offset + page.commits.length })}</span>
          <button type="button" className={action} disabled={stale || !page.more || waiting === "page"}
            onClick={() => void list(page.scope, offset + page.commits.length)}>{t("commits.older")}</button>
        </div>}
      </>}
      {error && <p role="alert" className="font-semibold">{t(error)}</p>}
      {waiting === "page" && <p role="status">{t("commits.wait")}</p>}
      {page && !rows.length && <p role="status">{t(page.commits.length ? "commits.empty" : "commits.none")}</p>}
      <ol className="max-h-[min(27rem,52dvh)] space-y-1 overflow-y-auto overscroll-contain" key={JSON.stringify([offset, page?.scope])}>
        {rows.map(({ id, title, date }) => {
          const change = selected?.commit === id ? selected.changes : undefined;
          return <li key={id} data-commit={id}>
            <button type="button" className="block w-full min-w-0 rounded-md p-1.5 text-left hover:bg-[var(--color-panel)] aria-expanded:bg-[var(--color-panel)] focus-visible:outline-offset-[-2px]"
              aria-expanded={!!change} aria-busy={waiting === id} disabled={stale || waiting === "page"} onClick={() => void open(id)}>
              <span className="flex flex-wrap items-baseline gap-x-2">
                <code className="font-semibold" title={id}>{id.slice(0, 8)}</code>
                {date && <time className="text-[11px]" title={date} dateTime={date}>{date.slice(0, 10)}</time>}
              </span>
              <bdi>{title}</bdi>
            </button>
            {waiting === id && <p role="status">{t("commits.wait")}</p>}
            {change && <div className="space-y-1 pl-2">
              <code className="block select-text break-all">{id}</code>
              {change.merge && change.parent && <p>{t("commits.merge", { id: change.parent.slice(0, 8) })}</p>}
              {!change.files.length && !change.truncated && <p>{t("commits.noFiles")}</p>}
              {change.truncated && <p>{t("commits.truncated")}</p>}
              {change.files.map((item) => {
                const request = savedComparison(source, id, item, t(change.parent ? "commits.compare" : "commits.root", { id: id.slice(0, 12) }));
                return <button key={item.file} type="button" className={action + " block w-full px-1 disabled:no-underline"}
                  disabled={!request} onClick={(e) => { if (request) onReview(request, e.currentTarget); }}>
                  {t(`commits.${item.state}`)} · <bdi className="whitespace-pre-wrap">{item.file}</bdi>
                </button>;
              })}
            </div>}
          </li>;
        })}
      </ol>
    </div>
  </details>;
}
