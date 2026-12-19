"use client";

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FileText, Search, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { openListedFile } from "@/lib/document-open";
import { projectMatchPath, selectionAfterKey, splitPath } from "@/lib/project-search";
import { useProjectNames } from "./useProjectNames";

export function FileNameSearch({ folder, children, refresh, onOpen }: {
  folder: string;
  children?: ReactNode;
  refresh?: number;
  onOpen: (file: string) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const inline = children !== undefined;
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [index, setIndex] = useState(0);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const uid = useId();
  const visible = !inline || !!query.trim();
  const result = useProjectNames(inline ? "explorer" : "picker", folder,
    composing || !visible ? undefined : query, JSON.stringify([refresh, attempt]));
  const files = result.data?.paths ?? [];
  const selected = Math.min(index, Math.max(0, files.length-1));
  useLayoutEffect(() => {
    active.current?.scrollIntoView?.({block:"nearest"});
  }, [selected, result.data]);
  const change = (value: string) => {
    setQuery(value);
    setIndex(0);
    setProblem(false);
  };
  const open = async (path: string) => {
    if (opening || composing || !files.includes(path)) return;
    const file = projectMatchPath(folder, path);
    if (!file) return setProblem(true);
    setOpening(true);
    setProblem(false);
    try { await onOpen(file); }
    catch (error) {
      console.warn("選んだファイルを開けませんでした", error instanceof Error ? error.name : "open");
      setProblem(true);
    } finally { setOpening(false); }
  };
  return <div data-name-search={inline ? "explorer" : "picker"} className="flex min-h-0 flex-1 flex-col">
    <div className="mx-3 my-1 flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5">
      <Search size={14} aria-hidden className="shrink-0 text-[var(--color-muted)]" />
      <input role="combobox" aria-controls={visible ? uid : undefined} aria-expanded={visible} aria-autocomplete="list"
        aria-activedescendant={files.length ? uid+"-"+selected : undefined} value={query} maxLength={256}
        aria-label={t("find.name")} placeholder={t("find.name")} ref={input} autoComplete="off" spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" readOnly={opening}
        onChange={e => change(e.currentTarget.value)} onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onKeyDown={event => {
          if (composing || event.nativeEvent.isComposing || event.keyCode === 229 || !visible) return;
          if (event.key === "Escape" && inline) {
            event.preventDefault();
            event.stopPropagation();
            change("");
            return;
          }
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Enter") {
            if (!event.repeat && files[selected]) void open(files[selected]);
          } else setIndex(selectionAfterKey(selected,files.length,event.key === "ArrowUp" ? -1 : 1));
        }} />
      {query && <button type="button" aria-label={t("find.clearName")} disabled={opening}
        onClick={() => { change(""); input.current?.focus(); }}><X size={14} aria-hidden /></button>}
    </div>
    {visible && <>
      <div role="status" className="px-3 py-1 text-[11px] text-[var(--color-muted)]">
        {result.pending && t("find.wait")}
        {result.failed && <>{t("find.failed")} <button type="button" className="underline" onClick={() => setAttempt(v=>v+1)}>{t("find.retry")}</button></>}
        {result.data && !files.length && t("find.noneByName")}
        {result.data?.truncated && <p>{t("find.partial")}</p>}
        {!!result.data?.skipped && <p>{t("find.skippedNames", {n:result.data.skipped})}</p>}
        {problem && <p role="alert">{t("find.openFailed")}</p>}
      </div>
      <div role="listbox" aria-label={t("find.results")} id={uid}
        className="unicrew-scroll min-h-0 flex-1 overflow-auto overscroll-contain px-1.5 pb-1">
        {files.map((path,i) => {
          const {name, directory} = splitPath(path);
          return <button key={path} id={uid+"-"+i} ref={i === selected ? active : null}
            type="button" role="option" aria-selected={i === selected} title={path} disabled={opening}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start hover:underline aria-selected:bg-[var(--color-panel,var(--color-bg))]"
            onClick={() => void open(path)} onMouseDown={event => event.preventDefault()} tabIndex={-1}>
            <FileText size={15} aria-hidden className="shrink-0 text-[var(--color-muted)]" />
            <span className="min-w-0">
              <bdi className="block truncate text-[13px]">{name}</bdi>
              {directory && <bdi className="block truncate text-[11px] text-[var(--color-muted)]">{directory}/</bdi>}
            </span>
          </button>;
        })}
      </div>
    </>}
    {inline && <div hidden={visible} className="unicrew-scroll min-h-0 flex-1 overflow-y-auto">{children}</div>}
  </div>;
}

export function FileNamePicker({folder,dismiss,browse}: {folder:string; dismiss:()=>void; browse:()=>void}) {
  const {t} = useTranslation();
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog=ref.current!;
    dialog.showModal();
    dialog.querySelector("input")?.focus();
    return () => dialog.close();
  }, []);
  return <dialog data-file-picker="" ref={ref} onCancel={dismiss} aria-label={t("find.name")}
    className="fixed inset-0 m-auto h-[min(72dvh,32rem)] w-[min(92vw,36rem)] overflow-hidden rounded-xl bg-[var(--color-surface)] text-[var(--color-text)] shadow-xl backdrop:bg-black/30">
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 p-3">
        <strong className="shrink-0 text-sm">{t("find.name")}</strong>
        <bdi className="min-w-0 flex-1 truncate text-xs opacity-75" title={folder}>{folder}</bdi>
        <button type="button" aria-label={t("common.close")} onClick={dismiss}><X size={16} aria-hidden /></button>
      </header>
      <FileNameSearch folder={folder} onOpen={async path => { await openListedFile(path); dismiss(); }} />
      <footer className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--color-border)] px-3 py-2 text-xs">
        <span className="text-[var(--color-muted)]">{t("find.nameKeys")}</span>
        <button type="button" onClick={() => { dismiss(); browse(); }} className="rounded-md border border-[var(--color-border)] px-2 py-1.5">{t("find.browse")}</button>
      </footer>
    </div>
  </dialog>;
}
