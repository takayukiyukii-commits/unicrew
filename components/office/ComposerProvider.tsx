"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { probeForChat } from "@/lib/provider-probe";
import { isSetUp, type ProviderState } from "@/lib/provider-registry";
import { HIDDEN_PROVIDERS, SELECTABLE_PROVIDERS, type Provider } from "@/lib/types";
import { cliProfiles, isTauri, type CliEntry } from "@/lib/tauri";
import { availableCliEntries } from "@/lib/office/cli-profile";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import { AgentIcon } from "./AgentIcon";

export type ChangeProvider = (next: Provider, quote?: string, history?: string, entry?: CliEntry,
  selection?: import("@/lib/office/provider-switch").ProviderSelection, previousName?: string) => Promise<boolean | "windows" | void>;

export function useChatProviders(value: Provider, profile: string | undefined, open: boolean) {
  const { t } = useOfficeT();
  const [entries, setEntries] = useState<CliEntry[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if ((!open && profile === undefined) || !isTauri()) return;
    let turn = 0;
    const refresh = async () => {
      const now = ++turn;
      try {
        const list = availableCliEntries(await cliProfiles({action:"list"}));
        if (turn === now) { setEntries(list.filter(p=>!HIDDEN_PROVIDERS.has(p.provider))); setFailed(false); }
      } catch {
        if (turn === now) { setEntries([]); setFailed(true); }
      }
    };
    void refresh();
    window.addEventListener("unicrew:cli-profiles-changed", refresh);
    return () => { turn++; window.removeEventListener("unicrew:cli-profiles-changed", refresh); };
  }, [open, profile]);
  const selected = entries.find(p => p.provider === value && p.id === profile);
  const suffix = profile === undefined ? "" : " · " + (selected?.name ?? t("profile.missing")) +
    (value === "antigravity" ? " · " + t("profile.billed") : "");
  const [states, setStates] = useState<Partial<Record<Provider, ProviderState>>>({});
  useEffect(() => {
    if (!open) return;
    let live = true;
    for (const id of SELECTABLE_PROVIDERS) {
      void (isTauri() ? probeForChat(id) : Promise.resolve("ready" as const))
        .catch((error) => {
          console.warn("AI の状態を確認できませんでした", id, error);
          return "unknown" as const;
        })
        .then((state) => { if (live) setStates((prev) => ({ ...prev, [id]: state })); });
    }
    return () => { live = false; };
  }, [open]);
  const options = SELECTABLE_PROVIDERS.filter((id) => isSetUp(states[id] ?? "unknown") || (profile !== undefined && id === value));
  const pending = Object.keys(states).length < SELECTABLE_PROVIDERS.length;
  return { entries, failed, states, options, pending, selected, suffix, reset: () => setStates({}) };
}

/** 選択画面を開いたときだけ接続を確認する。CLI 側でログインする AI は導入済みと表示する。 */
export function ComposerProvider({ value, profile, change, quote, history }: { value: Provider; profile?:string; change?: ChangeProvider;
  quote?: string; history?: (next:Provider, locale:import("@/lib/i18n").Locale) => string | undefined }) {
  const { t, locale } = useOfficeT();
  const [include, setInclude] = useState(false);
  const [review, setReview] = useState<{ next:Provider; text?:string }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [selectedQuote, selectQuote] = useState<string>();
  const [open, setOpen] = useState(false);
  const { entries, failed, states, options, pending, selected, suffix, reset } = useChatProviders(value, profile, open);
  useEffect(() => {
    if (!change && dialog.current?.open) dialog.current.close();
  }, [change]);
  const title = t("model.provider");
  return <>
    <button type="button" data-provider-trigger="" aria-expanded={open} aria-haspopup="dialog"
      className="flex min-w-0 items-center gap-1 rounded-lg px-1.5 py-1.5 text-[13px] font-medium hover:bg-black/5 disabled:opacity-65"
      aria-label={title + " · " + agentTitle(value) + suffix} title={change ? title + suffix : t("model.wait")} disabled={!change}
      onClick={(e) => {
        const el = dialog.current;
        if (!el) return;
        const rect = e.currentTarget.getBoundingClientRect();
        el.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 288)) + "px";
        el.style.bottom = Math.max(8, window.innerHeight - rect.top + 6) + "px";
        el.style.maxHeight = Math.max(96, rect.top - 16) + "px";
        selectQuote(undefined);
        setInclude(false);
        setReview(undefined);
        reset();
        setOpen(true);
        el.showModal();
      }}>
      <AgentIcon provider={value} size={16} /><span className="truncate">{agentTitle(value, t("staff.unset"))}{suffix}</span>
      <ChevronDown size={13} className="shrink-0" aria-hidden />
    </button>
    <dialog ref={dialog} data-provider-list="" aria-label={title} onClose={() => setOpen(false)}
      onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close(); }}
      className="fixed inset-auto m-0 w-[17.5rem] max-w-[95vw] overflow-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-0 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-transparent">
      {open && <div className="p-1.5">
        <div className="px-2 py-1 text-xs font-semibold">{title}</div>
        {review ? <div className="space-y-2 px-2 py-1 text-xs" data-history-review="">
          <p>{t("model.historyInfo",{name:agentTitle(review.next)})}</p>
          <p>{t("model.historyHelp")}</p>
          {review.text ? <>
            <blockquote tabIndex={0} className="max-h-48 overflow-auto whitespace-pre-wrap border-l-2 pl-2 [overflow-wrap:anywhere]">{review.text}</blockquote>
            <button type="button" data-history-add="" disabled={!change || !options.includes(review.next) ||
              review.text !== history?.(review.next,locale)} className="w-full rounded-lg bg-[var(--color-picked)] p-2 font-semibold"
              onClick={() => { dialog.current?.close(); void change?.(review.next,undefined,review.text); }}>
              {t("model.historyAdd")}
            </button>
          </> : <p>{t("model.historyNone")}</p>}
          <button type="button" disabled={!change || !options.includes(review.next)} className="w-full p-1.5 underline"
            onClick={() => { dialog.current?.close(); void change?.(review.next); }}>{t("model.historySkip")}</button>
          <button type="button" className="w-full p-1.5 underline" onClick={() => setReview(undefined)}>{t("model.historyBack")}</button>
        </div> : <>
        {history && profile === undefined && <label className="flex items-start gap-2 px-2 py-1 text-xs">
          <input type="checkbox" data-history-select="" checked={include} onChange={e => {
            setInclude(e.target.checked); selectQuote(undefined);
          }} />
          {t("model.historyOption")}
        </label>}
        {quote && profile === undefined && <details className="px-2 py-1 text-xs">
          <summary className="cursor-pointer">{t("model.reviewQuote")}</summary>
          <blockquote className="my-1 max-h-36 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]" tabIndex={0}>{quote}</blockquote>
          <label className="flex items-start gap-2 py-1">
            <input type="checkbox" data-provider-quote="" checked={selectedQuote === quote}
              onChange={e => { selectQuote(e.target.checked ? quote : undefined); setInclude(false); }} />
            {t("model.includeQuote")}
          </label>
        </details>}
        {failed && <p role="alert" className="px-2 py-1 text-xs">{t("profile.unavailable")}</p>}
        {entries.map(p => <button type="button" key={p.id} data-cli-entry={p.provider} aria-pressed={p.id === selected?.id}
          className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-black/5 aria-pressed:bg-[var(--color-picked)]"
          disabled={!change || include || !!selectedQuote} onClick={() => {
            dialog.current?.close();
            if (p.id !== selected?.id) void change?.(p.provider, undefined, undefined, p);
          }}>
          <AgentIcon provider={p.provider} size={16} />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{agentTitle(p.provider)} · {p.name}
            {p.billing && <small className="block font-medium">{p.billing==="gemini" ? "Gemini API" : "Google Cloud"} · {t("profile.billed")}</small>}
          </span>
          {p.id === selected?.id && <Check size={14} aria-hidden />}
        </button>)}
        {(entries.length > 0 || profile !== undefined) &&
          <div className="mt-1 border-t border-[var(--color-border)] px-2 pt-2 pb-1 text-xs font-semibold">{t("profile.default")}</div>}
        {options.map((id) => <button type="button" key={id} data-provider-id={id} aria-pressed={id === value && profile === undefined}
          className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-black/5 aria-pressed:bg-[var(--color-picked)]"
          disabled={!change} onClick={() => {
            if (id !== value && include && history) {
              setReview({ next:id, text:history(id,locale) });
              dialog.current?.scrollTo(0,0);
              return;
            }
            dialog.current?.close();
            if (id !== value || profile !== undefined) {
              if (quote && selectedQuote === quote) void change?.(id, quote);
              else void change?.(id);
            }
          }}>
          <AgentIcon provider={id} size={16} /><span className="min-w-0 flex-1 truncate">{agentTitle(id)}</span>
          {states[id] === "installed" && <small>{t("model.installed")}</small>}
          {id === value && profile === undefined && <Check size={14} aria-hidden />}
        </button>)}
        <p role="status" className="px-2 py-1 text-xs">{pending ? t("model.probing") : !options.length ? t("model.none") : t("model.more")}</p>
        </>}
      </div>}
    </dialog>
  </>;
}
