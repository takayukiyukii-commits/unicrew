"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Gauge, RefreshCw, RotateCw, X } from "lucide-react";
import { accountUsage, cliProfiles, isTauri, type CliEntry } from "@/lib/tauri";
import { useClock } from "../TimeFormat";
import { useOfficeT } from "@/lib/office/i18n";
import { availableCliEntries } from "@/lib/office/cli-profile";
import { readQuota } from "@/lib/office/account-usage";
import { agentTitle } from "@/lib/office/agents";
import type { Office, OfficeRun } from "@/lib/office/types";
import { panelRows, resetIn, usageTargets, type Snapshot, type UsageTarget } from "@/lib/office/usage-panel";
import { AgentIcon } from "./AgentIcon";

type Props = { office: Office; run: OfficeRun; codexInWsl?: boolean };
type Display = { report?: Snapshot; error?: "failed" | "cancelled" };

export function UsagePopup({children,...props}: Props & {children?: React.ReactNode}) {
  const { t } = useOfficeT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={button} type="button" data-usage-open="" aria-haspopup="dialog" aria-expanded={open}
      className={children ? "details-row" : "flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-picked)]"}
      onClick={() => setOpen(true)}>
      {children ?? <><Gauge size={15} aria-hidden />{t("usagePanel.title")}</>}
    </button>
    {open && createPortal(<UsageDialog key={props.office.id} {...props} dismiss={() => {
      setOpen(false);
      // ネイティブのモーダルが閉じ、背面のボタンへフォーカスできる時点で戻す。
      requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
    }} />, document.body)}
  </>;
}

function UsageDialog({ office, run, codexInWsl, dismiss }: Props & { dismiss: () => void }) {
  const { t, locale } = useOfficeT();
  const clock = useClock();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [profiles, setProfiles] = useState<CliEntry[]>([]);
  const [missing, setMissing] = useState(false);
  const [place, setPlace] = useState("");
  const [provider, setProvider] = useState("");
  const [busy, setBusy] = useState("");
  const [data, setData] = useState<Record<string, Display>>({});
  const inFlight = useRef<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const desktop = isTauri();
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let active = true;
    let timer: number | undefined;
    function tick() {
      window.clearTimeout(timer);
      if (!document.hidden) {
        setNow(Date.now());
        timer = window.setTimeout(tick, 15000);
      }
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    // 開いただけでプロバイダーには問い合わせない。
    if (desktop) cliProfiles({ action: "list" }).then(result => {
      if (active) setProfiles(availableCliEntries(result));
    }).catch(() => { if (active) setMissing(true); });
    return () => {
      active = false;
      inFlight.current = null;
      document.removeEventListener("visibilitychange", tick);
      window.clearTimeout(timer);
      node.close();
    };
  }, [desktop]);
  const targets = usageTargets(profiles, office.staff.map(s => s.provider), !!codexInWsl);
  const providers = [...new Set(targets.map(target => target.provider))];
  function envName(target: UsageTarget) {
    if (!target.profile) return t("usagePanel.local");
    const twins = targets.filter(s => s.name === target.name && s.provider === target.provider);
    return target.name + (twins.length > 1 ? " (" + (twins.indexOf(target) + 1) + ")" : "");
  }
  async function refresh(target: UsageTarget) {
    if (!desktop || document.hidden || inFlight.current || target.method !== "direct" ||
        !(target.provider === "codex" || target.provider === "antigravity")) return;
    const key = target.key;
    inFlight.current = key;
    setBusy(key);
    try {
      const raw = await accountUsage(target.provider, target.profile);
      if (inFlight.current !== key) return;
      const at = Date.now();
      const rows = readQuota(raw, target.provider, at);
      setData(previous => ({ ...previous, [key]: { report: { at, rows } } }));
      setNow(at);
    } catch (error) {
      if (inFlight.current !== key) return;
      const cancelled = (error instanceof Error ? error.message : error) === "QUOTA_CANCELLED";
      setData(previous => ({ ...previous, [key]: { ...previous[key], error: cancelled ? "cancelled" : "failed" } }));
    } finally {
      if (inFlight.current === key) {
        inFlight.current = null;
        setBusy("");
      }
    }
  }
  const visible = targets.filter(target => (!place || (target.profile ? target.key : "local") === place) &&
    (!provider || target.provider === provider));
  return <dialog ref={dialog} data-usage-panel="" aria-labelledby={title} onCancel={e => { e.preventDefault(); dismiss(); }}
    onKeyDown={e => e.stopPropagation()} onClick={e => {
      e.stopPropagation();
      if (e.target === dialog.current) dismiss();
    }}>
    <div className="flex max-h-[85dvh] min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] px-5 py-4">
        <h2 id={title} className="mr-auto text-lg font-semibold">{t("usagePanel.title")}</h2>
        <div className="usage-filters flex min-w-0 flex-wrap gap-2">
          <select aria-label={t("usagePanel.env")} value={place} onChange={e => setPlace(e.target.value)}>
            <option value="">{t("usagePanel.env")}</option>
            <option value="local">{t("usagePanel.local")}</option>
            {targets.filter(s => s.profile).map(s =>
              <option key={s.key} value={s.key}>{agentTitle(s.provider)} · {envName(s)}</option>)}
          </select>
          <select aria-label={t("usagePanel.providers")} value={provider} onChange={e => setProvider(e.target.value)}>
            <option value="">{t("usagePanel.providers")}</option>
            {providers.map(id => <option key={id} value={id}>{agentTitle(id)}</option>)}
          </select>
        </div>
        <button type="button" className="rounded-md p-1" aria-label={t("goal.close")} onClick={dismiss}><X size={17} aria-hidden /></button>
      </header>
      <div className="min-h-0 overflow-y-auto px-5 text-sm [overflow-wrap:anywhere]">
        {missing && <p className="my-3" role="alert">{t("quota.missing")}</p>}
        {!visible.length && <p className="my-6" role="status">{t("usagePanel.noMatch")}</p>}
        {visible.map(target => {
          const name = agentTitle(target.provider);
          const state = data[target.key];
          const { rows, at, expired, direct } = panelRows(target, run.limits, state?.report, now);
          return <section key={target.key} data-quota-provider={target.provider} className="space-y-2 border-b border-[var(--color-border)] py-4 last:border-0">
            <div className="flex flex-wrap items-center gap-2">
              <AgentIcon provider={target.provider} /><h3 className="font-semibold">{name}</h3>
              {target.profile && <bdi className="text-xs text-[var(--color-secondary-text)]">{envName(target)}</bdi>}
              {target.method === "direct" && desktop && <button type="button" disabled={!!busy}
                aria-label={t("usagePanel.refresh", { name: name + " · " + envName(target) })}
                onClick={() => void refresh(target)} className="ml-auto flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 text-xs disabled:opacity-60">
                <RefreshCw size={12} aria-hidden />{t(busy === target.key ? "quota.busy" : "usagePanel.update")}
              </button>}
            </div>
            {state?.error && <p role="alert" className="text-xs">{t(state.error === "cancelled" ? "usagePanel.cancelled" : "quota.error")}</p>}
            {!rows.length && <p className="text-xs text-[var(--color-secondary-text)]">{t(
              target.method === "wsl" ? "codexPlace.limits" : target.method === "unsupported" ? "usagePanel.unsupported" :
              !desktop && target.method === "direct" ? "usagePanel.desktop" : "usagePanel.empty"
            )}{target.method === "reply" && <> · {t("usagePanel.fromReply")}</>}</p>}
            <div role="status" className="space-y-2">
              {rows.map((row, index) => {
                const label = row.minutes === 300 ? t("usagePanel.session") : row.minutes === 10080 ? t("usagePanel.weekly") :
                  row.minutes ? t("quota.minutes", { n: row.minutes }) : t("quota.group", { n: index + 1 });
                const left = t("usagePanel.left", { n: Math.round(row.remaining * 10) / 10 });
                const reset = row.resetsAt ? t("usage.reset", { time: clock.date(row.resetsAt) }) : t("quota.unknown");
                const tick = row.minutes && row.resetsAt ? Math.min(100, (row.resetsAt - now) / (600 * row.minutes)) : undefined;
                return <div className="usage-window" key={index}>
                  <span className="flex flex-wrap items-center justify-between gap-1"><span>{label}</span><strong>{left}</strong></span>
                  <span role="meter" aria-label={name + " " + label} aria-valuenow={row.remaining} aria-valuetext={left}
                    aria-valuemin={0} aria-valuemax={100} data-low={row.remaining <= 10}>
                    <span style={{ width: row.remaining + "%" }} />
                    {tick !== undefined && <i aria-hidden style={{ left: tick + "%" }} />}
                  </span>
                  <span className="flex items-center justify-end gap-1" title={reset} aria-label={reset}>
                    {row.resetsAt ? <><RotateCw size={12} aria-hidden />{resetIn(row.resetsAt - now, locale === "ja")}</> : reset}
                  </span>
                  {(at !== row.at || now-row.at > 15 * 60000) &&
                    <small>{t("usagePanel.snapshot")} · {t("usage.at", { time: clock.date(row.at) })}</small>}
                </div>;
              })}
              {expired && <p className="text-xs">{t("usagePanel.expired")}</p>}
              {at > 0 && <p className="text-xs text-[var(--color-secondary-text)]">
                {state?.error && <>{t("usagePanel.snapshot")} · </>}{!direct && <>{t("usagePanel.thisReply")} · </>}{t("usage.at", { time: clock.date(at) })}
              </p>}
            </div>
          </section>;
        })}
      </div>
      <footer className="border-t border-[var(--color-border)] px-5 py-3 text-xs text-[var(--color-secondary-text)]">{t("usagePanel.note")}</footer>
    </div>
  </dialog>;
}
