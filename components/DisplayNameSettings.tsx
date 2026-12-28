"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useId, useRef, useState } from "react";
import { Check, ChevronRight, Pencil, RotateCcw, Search, X } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { nameCatalog, nameGroups, type NameId } from "@/lib/display-names/catalog";
import { currentLabel, matchesName } from "@/lib/display-names/search";
import { NAME_LIMIT, nameError, updateNames, type NameError } from "@/lib/display-names/store";

type Draft = { id: NameId; value: string; original?: string };
const button = "rounded-md px-2 py-1.5 text-xs font-medium hover:bg-[var(--color-picked)] disabled:opacity-40";
const columns = "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2rem] items-center gap-2";

export function DisplayNameSettings({ initialQuery }: { initialQuery: string }) {
  const { t, locale, names } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const count = Object.keys(names).length;
  return <section>
    <button type="button" className="flex w-full items-center gap-3 rounded-md py-2 text-left hover:bg-[var(--color-surface)]"
      data-testid="setting-displayNames" aria-haspopup="dialog"
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}><SettingTile item="displayNames" />
      <span className="flex-1 text-[13px] font-semibold">{t("names.entry")}</span>
      {count > 0 && <span className="text-xs text-[var(--color-secondary-text)]">{t("names.active", { n: count })}</span>}
      <ChevronRight size={15} aria-hidden />
    </button>
    <dialog ref={dialog} aria-label={t("settingsItem.displayNames")}
      className="m-auto w-[min(38rem,calc(100vw-2rem))] rounded-2xl bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] shadow-xl backdrop:bg-black/25"
      onClose={() => setOpen(false)}>
      {open && <NameList key={locale} initialQuery={initialQuery} onClose={() => dialog.current?.close()} />}
    </dialog>
  </section>;
}

function NameList({ initialQuery, onClose }: { initialQuery: string; onClose: () => void }) {
  const { t, locale, names, nameSets } = useTranslation();
  const [query, setQuery] = useState(() => initialQuery && [...nameCatalog.keys()].some((id) =>
    matchesName(id, locale, names, initialQuery)) ? initialQuery : "");
  const [group, setGroup] = useState("all");
  const [edit, setEdit] = useState<Draft>();
  const [error, setError] = useState<NameError>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const hint = useId();
  const count = Object.keys(names).length;
  const stale = edit && edit.original !== names[edit.id];
  const issue = nameSets.issue ?? (stale ? "changed" : error);
  const problem = (code: NameError) => t("names.problem." + code, { n: NAME_LIMIT });

  function finish(id?: NameId) {
    setError(undefined);
    setEdit(undefined);
    requestAnimationFrame(() => {
      const row = id ? list.current?.querySelector<HTMLButtonElement>('button[data-edit-name="' + id + '"]') : null;
      (row ?? search.current)?.focus({ preventScroll: true });
    });
  }
  async function save(change: Parameters<typeof updateNames>[1]) {
    if (busy) return;
    setNotice("");
    setBusy(true);
    const failure = await updateNames(locale, change);
    setBusy(false);
    if (failure) { setError(failure); return; }
    finish("id" in change ? change.id : undefined);
    if ("repair" in change) setNotice(t("names.repaired"));
    else if ("reset" in change || change.value.trim() === nameCatalog.get(change.id)![locale]) {
      if (group === "changed" && ("reset" in change || count === 1)) setGroup("all");
      setNotice(t("names.restored"));
    } else setNotice(t("names.saved", { name: change.value.trim() }));
  }
  async function reset() {
    if (await askUser(t("names.confirm", { n: count }))) void save({ reset: true, original: names });
  }
  function filter() {
    if (list.current) list.current.scrollTop = 0;
    setError(undefined);
    setNotice("");
  }

  const rows = [...nameCatalog].filter(([id, term]) =>
    edit?.id === id || ((group === "all" || (group === "changed" ? names[id] !== undefined : term.group === group)) &&
      matchesName(id, locale, names, query)));
  return <div className="flex h-[min(40rem,83vh)] flex-col gap-3 p-4 text-[13px] [overflow-wrap:anywhere] sm:p-5"
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
        if (event.key === "Escape") event.preventDefault();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (busy) return;
        if (edit) finish(edit.id);
        else if (query) { setQuery(""); filter(); search.current?.focus(); }
        else onClose();
      }
    }}>
    <header className="flex items-center gap-2">
      <h3 className="flex-1 text-base font-semibold">{t("settingsItem.displayNames")}</h3>
      <button type="button" className={button} disabled={!!edit || busy || !count || !!nameSets.issue}
        onClick={reset}>{t("names.reset")}</button>
      <button type="button" className={button} aria-label={t("common.close")} disabled={busy}
        onClick={onClose}><X size={18} aria-hidden /></button>
    </header>
    <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{t("names.scope")}</p>
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex min-w-0 flex-[2_1_12rem] items-center gap-2 rounded-lg bg-[var(--color-surface)] px-3 py-2 focus-within:ring-2 focus-within:ring-current">
        <Search size={15} aria-hidden />
        <input autoFocus ref={search} type="search" value={query} placeholder={t("names.search")} aria-label={t("names.search")}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-[var(--color-secondary-text)]" disabled={!!edit || busy}
          onChange={(event) => { setQuery(event.target.value); filter(); }} />
      </label>
      <select className="max-w-full rounded-lg bg-[var(--color-surface)] py-2 pl-2 pr-1" aria-label={t("names.filter")}
        disabled={!!edit || busy} value={group} onChange={(event) => { setGroup(event.target.value); filter(); }}>
        <option value="all">{t("names.all")}</option>
        <option value="changed">{t("names.changed")} ({count})</option>
        {nameGroups.map((g) => <option key={g} value={g}>{t("names.group." + g)}</option>)}
      </select>
    </div>
    {issue && (!edit || nameSets.issue) && <div role="alert" className="text-xs border-l-2 border-red-500 pl-2 font-medium text-[var(--color-text)]">
      {problem(issue)} {nameSets.issue === "corrupt" &&
        <button className="underline" type="button" disabled={busy}
          onClick={async () => { if (await askUser(t("names.confirmRepair"))) void save({ repair: true }); }}>{t("names.repair")}</button>}
    </div>}
    <div className={columns + " px-2 text-xs text-[var(--color-secondary-text)] [scrollbar-gutter:stable] overflow-y-auto"}>
      <span>{t("names.original")}</span><span>{t("names.current")}</span>
    </div>
    <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
      {!rows.length && <p className="py-6 text-center text-[var(--color-secondary-text)]">{t("names.none")}</p>}
      {rows.map(([id, term]) => {
        const name = term[locale];
        const current = currentLabel(id, locale, names);
        const title = t("names.edit", { name });
        const restore = t("names.restore", { name });
        const active = edit?.id === id;
        return <div key={id} data-name-id={id} className={columns + " min-h-11 rounded-lg px-2 py-1 hover:bg-[var(--color-surface)] focus-within:bg-[var(--color-surface)]"}>
          <span>{name}</span>
          {active ? <form className="col-span-2 min-w-0 py-1" onSubmit={(event) => {
            event.preventDefault();
            const invalid = nameError(id, edit.value, locale, names);
            if (invalid) { setError(invalid); return; }
            if (!stale) void save(edit);
          }}>
            <input autoFocus className="w-full min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-2 py-1.5"
              aria-label={t("names.input", { name })} aria-invalid={!!issue} aria-describedby={hint}
              autoComplete="off" spellCheck={false} readOnly={busy} value={edit.value}
              onChange={(event) => { setError(undefined); setEdit({ ...edit, value: event.target.value }); }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
              }} />
            <div id={hint} className="mt-1 text-xs text-[var(--color-secondary-text)]">
              {issue ? <span role="alert" className="border-l-2 border-red-500 pl-2 font-medium text-[var(--color-text)]">{problem(issue)}</span> :
                <>{t("names.limit", { n: NAME_LIMIT })} {(id === "lead" || id === "member") && t("names.role")}</>}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              <button type="submit" className="flex items-center gap-1 rounded-md bg-[var(--color-text)] px-2 py-1.5 text-xs text-[var(--color-surface)] disabled:opacity-50"
                disabled={busy || stale || !!nameSets.issue}><Check size={13} aria-hidden />{t("names.save")}</button>
              <button type="button" className={button} disabled={busy} onClick={() => finish(id)}>{t("names.cancel")}</button>
            </div>
          </form> : <>
            <button type="button" data-edit-name={id} title={title} aria-label={title + " · " + current}
              disabled={busy || !!edit || !!nameSets.issue} className="flex min-w-0 items-center justify-between gap-2 rounded-md py-2 pr-2 text-left hover:bg-[var(--color-picked)]"
              onClick={() => { setNotice(""); setError(undefined); setEdit({ id, value: names[id] ?? name, original: names[id] }); }}>
              <bdi className={names[id] ? "font-semibold text-[var(--color-text)]" : "text-[var(--color-secondary-text)]"}>{current}</bdi>
              <Pencil size={13} className="shrink-0 text-[var(--color-secondary-text)]" aria-hidden />
            </button>
            {names[id] && <button type="button" className={button} title={restore} aria-label={restore} disabled={busy || !!edit || !!nameSets.issue}
              onClick={() => void save({ id, value: name, original: names[id] })}>
              <RotateCcw size={15} aria-hidden />
            </button>}
          </>}
        </div>;
      })}
    </div>
    <div role="status" className="min-h-4 text-xs text-[var(--color-secondary-text)]">{notice || t("names.active", { n: count })}</div>
  </div>;
}
