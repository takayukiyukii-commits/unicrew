"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { FileText, Search, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { openFileInEditorWindow } from "@/lib/editor-window";
import { groupMatches, matchParts, projectMatchPath, selectionAfterKey, splitPath,
  type ProjectMatches, type ProjectQuery } from "@/lib/project-search";
import { cancelProjectSearch, projectSearch } from "@/lib/tauri";

const options = [
  ["caseSensitive", "find.case", "Aa"],
  ["wholeWord", "find.word", "ab"],
  ["useRegex", "find.regex", ".*"],
] as const;

type Outcome = { query: ProjectQuery; result?: ProjectMatches; error?: string };
const windowSize = 100;

export function ProjectSearch({ folder, dismiss }: { folder: string; dismiss: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const label = useId();
  const list = useId();
  const [query, setQuery] = useState<ProjectQuery>({ query: "", wholeWord: false, caseSensitive: false, useRegex: false });
  const [outcome, setOutcome] = useState<Outcome>();
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(windowSize);
  const [editing, setEditing] = useState<"opening" | "failed" | null>(null);
  const [composing, setComposing] = useState(false);
  const selected = useRef<HTMLButtonElement>(null);
  const opening = useRef(false);
  const visible = outcome?.query === query && !composing ? outcome : undefined;
  const data = visible?.result;
  const results = data?.matches ?? [];
  const pending = !composing && !!query.query && !visible;
  const change = (patch: Partial<ProjectQuery>) => {
    setActive(0);
    setLimit(windowSize);
    setEditing(null);
    setQuery((old) => ({ ...old, ...patch }));
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    box.current?.focus();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (!query.query || composing) return;
    let current = true;
    let started = false;
    const id = crypto.randomUUID();
    // 変換途中は検索せず、次の入力と同時に古い一覧を選べなくする。
    const timer = window.setTimeout(() => {
      started = true;
      void projectSearch(folder, query, id).then((result) => {
        if (current) setOutcome({ query, result });
      }, (e) => {
        if (current) setOutcome({ query, error: e instanceof Error ? e.message : String(e) });
      }).finally(() => { started = false; });
    }, 220);
    return () => {
      current = false;
      window.clearTimeout(timer);
      if (started) void cancelProjectSearch(id).catch((err) => console.warn("検索の中止を確認できませんでした", err));
    };
  }, [query, folder, composing]);

  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active, data]);

  async function open(index: number) {
    const match = results[index];
    if (!match || !dialog.current?.open || opening.current) return;
    const path = projectMatchPath(folder, match.path);
    if (!path) { setEditing("failed"); return; }
    opening.current = true;
    setEditing("opening");
    try {
      await openFileInEditorWindow(path, { lineNumber: match.lineNumber, column: match.column });
      if (dialog.current?.open) dismiss();
    } catch (e) {
      console.warn("検索結果をエディタで開けませんでした", e);
      if (dialog.current?.open) setEditing("failed");
    } finally {
      opening.current = false;
    }
  }

  const error = visible?.error;
  const message = error === "SEARCH_GIT" ? "find.git" : error === "SEARCH_SIZE" ? "find.tooLarge" : "find.failed";
  const busy = editing === "opening";
  return <dialog ref={dialog} aria-labelledby={label} data-project-search=""
    className="fixed inset-0 m-auto max-h-[min(42rem,calc(100dvh-18px))] w-[min(42rem,calc(100vw-18px))] max-w-none overflow-hidden rounded-2xl bg-[var(--color-surface)] p-3 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-black/20 open:flex open:flex-col"
    onCancel={(e) => { e.preventDefault(); if (!composing) dismiss(); }}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229 || composing) return;
      if (event.key === "Escape") { event.preventDefault(); dismiss(); }
    }}>
    <div className="mb-2 flex shrink-0 items-center gap-2 px-1">
      <h2 className="min-w-0 truncate font-semibold" id={label} title={t("find.project")}>{t("find.project")}</h2>
      <bdi className="min-w-0 flex-1 truncate text-xs text-[var(--color-secondary-text)]" title={folder}>{folder}</bdi>
      <button type="button" aria-label={t("find.close")} onClick={dismiss} className="rounded-lg p-1.5 hover:bg-black/5"><X size={16} /></button>
    </div>
    <div className="project-search-fields">
      <Search className="shrink-0" size={15} aria-hidden />
      <input ref={box} type="text" autoComplete="off" spellCheck={false} maxLength={256}
        aria-label={t("find.text")} placeholder={t("find.text")} disabled={busy}
        role="combobox" aria-autocomplete="list" aria-expanded={!!results.length} aria-controls={list}
        aria-activedescendant={results.length ? list + "-" + active : undefined}
        value={query.query} onChange={(e) => change({ query: e.target.value })}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
        onKeyDown={(e) => {
          if (composing || e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.metaKey || e.ctrlKey) return;
          if (e.key === "Enter") { e.preventDefault(); void open(active); }
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          const index = selectionAfterKey(active, results.length, e.key === "ArrowDown" ? 1 : -1);
          setLimit((now) => Math.max(now, index + 1));
          setActive(index);
        }} />
      {options.map(([key, name, symbol]) => <button key={key} type="button" className="project-search-option"
        disabled={busy} aria-label={t(name)} aria-pressed={query[key]} onMouseDown={(e) => e.preventDefault()}
        onClick={() => { change({ [key]: !query[key] }); box.current?.focus(); }}>
        <span aria-hidden className={key === "wholeWord" ? "underline underline-offset-2" : ""}>{symbol}</span>
        <span role="tooltip">{t(name)}</span>
      </button>)}
    </div>
    <div className="max-h-[30dvh] shrink-0 overflow-y-auto px-1 py-2 text-xs text-[var(--color-secondary-text)]" role="status" aria-live="polite">
      {!query.query ? t("find.hint") : pending ? t("find.wait") : error ? t(message) :
        data && t("find.counts", { n: results.length, files: data.searched })}
      {!!error && <button type="button" className="ml-2 font-medium underline" onClick={() => change({})}>{t("find.retry")}</button>}
      {data?.truncated && <p>{t("find.partial")}</p>}
      {!!data?.skipped && <p>{t("find.skipped", { n: data.skipped })}</p>}
      {data?.regexFallback && <p>{t("find.literal")}</p>}
      {editing === "failed" && <p>{t("find.openFailed")}</p>}
    </div>
    <div className="unipilot-scroll min-h-0 overflow-auto overscroll-contain" id={list} role="listbox" aria-label={t("find.results")}>
      {groupMatches(results.slice(0, limit)).map(({ path, matches }) => {
        const { name, directory } = splitPath(path);
        return <div key={path} role="group" aria-label={path}>
          <div className="flex items-center gap-1.5 px-2 py-1.5" title={path}>
            <FileText aria-hidden size={14} className="shrink-0" />
            <bdi className="min-w-0 truncate font-medium">{name}</bdi>
            {directory && <bdi className="min-w-0 truncate text-xs text-[var(--color-secondary-text)]">{directory}</bdi>}
          </div>
          {matches.map((item) => {
            const current = active === item.resultIndex;
            return <button key={item.resultIndex} type="button" role="option" aria-selected={current} tabIndex={-1}
              aria-posinset={item.resultIndex + 1} aria-setsize={results.length} ref={current ? selected : undefined} disabled={busy}
              id={list + "-" + item.resultIndex} onClick={() => void open(item.resultIndex)}
              className="project-search-line" title={path + " · " + item.lineNumber}>
              <span className="shrink-0 tabular-nums">{item.lineNumber}</span>
              <bdi className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{matchParts(item).map(({ value, found }, i) =>
                found ? <mark key={i}>{value}</mark> : value)}</bdi>
            </button>;
          })}
        </div>;
      })}
    </div>
    {results.length > limit && <button type="button" className="shrink-0 px-2 pt-2 text-xs underline"
      onClick={() => setLimit(limit + windowSize)}>{t("find.more")}</button>}
  </dialog>;
}
