"use client";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { allPulls, groupPulls, pullChoices, type PullFilter, type PullList, type PullRow } from "@/lib/office/pull-list";

const input = "min-w-0 max-w-full rounded-md border border-[var(--color-border)] bg-transparent px-2 py-1.5 text-sm text-[var(--color-text)]";
const action = "rounded-md px-2 py-1.5 text-xs font-medium underline underline-offset-2 disabled:opacity-50";

export function RepositoryPulls({ repo, list, busy, detail, onPage, onAct }: {
  repo: string;
  list: PullList;
  busy: boolean;
  detail: (item: PullRow) => ReactNode;
  onPage: (more: boolean) => void;
  onAct: (action: "open" | "number" | "link", item: PullRow, event?: MouseEvent) => void;
}) {
  const { t } = useOfficeT();
  const [filters, setFilters] = useState(allPulls);
  const [limit, setLimit] = useState(100);
  const update = (v: Partial<PullFilter>) => { setFilters((prev) => ({ ...prev, ...v })); setLimit(100); };
  const groups = useMemo(() => groupPulls(list, repo, filters), [filters, list, repo]);
  const { authors, labels } = useMemo(() => pullChoices(list.rows, filters), [list.rows, filters]);
  const found = groups.reduce((sum, group) => sum + group.entries.length, 0);
  const shown = groups.map((group, i) => ({ ...group, entries: group.entries.slice(0,
    Math.max(0, limit - groups.slice(0, i).reduce((sum, item) => sum + item.entries.length, 0))) }));
  return <div data-pull-directory="" className="min-h-0 space-y-3 overflow-y-auto p-4 [overflow-wrap:anywhere]">
    <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
      <input aria-label={t("pulls.search")} placeholder={t("pulls.search")} type="search" maxLength={160}
        className={input + " col-span-full"} value={filters.query} onChange={(e) => update({ query: e.target.value })} />
      <label className="grid min-w-0 gap-1 text-xs">{t("github.state")}
        <select className={input} data-pull-state="" value={filters.state}
          onChange={(e) => update({ state: e.target.value as PullFilter["state"] })}>
          {(["all", "open", "draft", "merged", "closed"] as const).map((v) =>
            <option key={v} value={v}>{t(v === "closed" ? "pulls.closed" : `github.${v}`)}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs">{t("pulls.author")}
        <select className={input} data-pull-author="" title={filters.author || undefined} value={filters.author} onChange={(e) => update({ author: e.target.value })}>
          <option value="">{t("github.all")}</option>
          {authors.map((v) => <option key={v} value={v}>@{v}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs">{t("github.label")}
        <select className={input} data-pull-label="" title={filters.label || undefined} value={filters.label} onChange={(e) => update({ label: e.target.value })}>
          <option value="">{t("github.all")}</option>
          {labels.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs">{t("pulls.decision")}
        <select className={input} data-pull-review="" value={filters.review}
          onChange={(e) => update({ review: e.target.value as PullFilter["review"] })}>
          {(["all", "required", "changesRequested", "approved"] as const).map((v) =>
            <option key={v} value={v}>{t(v === "all" ? "github.all" : `pulls.${v}`)}</option>)}
        </select>
      </label>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
      <span role="status"><bdi>@{list.viewer}</bdi> · {t("pulls.count", { count: list.rows.length, found })}</span>
      <button className={action} type="button" onClick={() => update(allPulls)}>{t("pulls.clear")}</button>
    </div>
    {(filters.label.length > 10 || filters.author.length > 12) && <p className="text-xs">
      {filters.author && <bdi>@{filters.author} </bdi>}{filters.label && <bdi>{filters.label}</bdi>}
    </p>}
    {list.rows.some((row) => row.partial) && <p className="text-xs">{t("pulls.partial")}</p>}
    {!found && <p>{t("pulls.none")}</p>}
    {shown.map(({ key, entries }) => !entries.length ? null : <section data-pull-group={key} key={key}>
      <h3 className="font-semibold">{t(`pulls.${key}`)}</h3>
      {entries.map((row) => <article key={row.number} className="grid min-w-0 gap-1 py-2" data-pull-row={row.number}>
        <h4 className="font-medium"><bdi>#{row.number}</bdi> <bdi>{row.title}</bdi></h4>
        <p className="text-xs">{row.author ? <bdi>@{row.author}</bdi> : t("pulls.incomplete")}
          {" · "}{t(row.state === "closed" ? "github.prClosed" : `github.${row.state}`)}
          {row.review && <> · {t(`github.${row.review}`)}</>}
          {row.fork && <> · {t("pulls.fork")}</>}
        </p>
        <p className="text-xs"><bdi dir="ltr">{row.origin && row.origin + " · "}{row.branch}</bdi> → <bdi>{row.base}</bdi>
          {" · "}<bdi>{row.head.slice(0, 10)}</bdi></p>
        {row.labels.length > 0 && <p className="flex flex-wrap gap-1 text-xs">
          {row.labels.map((v) => <bdi key={v} className="rounded bg-[var(--color-border)] px-1.5 py-0.5">{v}</bdi>)}
        </p>}
        {(row.reviewers.length > 0 || row.teams.length > 0) && <p className="text-xs">{t("pulls.reviewers")}
          {row.reviewers.map((v) => <bdi className="ms-2" key={v}>@{v}</bdi>)}
          {row.teams.map((v) => <bdi className="ms-2" key={"team/" + v}>@{repo.split("/")[0]}/{v}</bdi>)}
        </p>}
        {detail(row)}
        <div className="-ms-2 flex flex-wrap items-center gap-1">
          <button type="button" className={action} onClick={(e) => onAct("open", row, e)}
            onAuxClick={(e) => { if (e.button === 1) onAct("open", row, e); }}>{t("github.visit")}</button>
          <button type="button" className={action} onClick={() => onAct("number", row)}>{t("github.copyNumber")}</button>
          <button type="button" className={action} onClick={() => onAct("link", row)}>{t("github.copyLink")}</button>
        </div>
      </article>)}
    </section>)}
    <div className="flex flex-wrap items-center gap-2">
      {found > limit && <button type="button" className={action} onClick={() => setLimit((count) => count + 100)}>{t("pulls.showMore")}</button>}
      {list.nextCursor && <button type="button" className={action} onClick={() => onPage(true)} disabled={busy}>{t("pulls.next")}</button>}
      <button type="button" className={action} onClick={() => onPage(false)} disabled={busy}>{t("pulls.refresh")}</button>
    </div>
  </div>;
}
