"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Gauge, X } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import { agentTitle } from "@/lib/office/agents";
import type { Office, OfficeRun } from "@/lib/office/types";
import { targetName } from "@/lib/office/usage-panel";
import { useUsage } from "@/lib/office/usage-watch";
import { UsageLimits } from "./UsageLimits";

type Props = { office: Office; run: OfficeRun; codexInWsl?: boolean; spent?: boolean };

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

function UsageDialog({ office, run, codexInWsl, spent, dismiss }: Props & { dismiss: () => void }) {
  const { t } = useOfficeT();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [place, setPlace] = useState("");
  const [provider, setProvider] = useState("");
  const usage = useUsage(office.staff.map((s) => s.provider), !!codexInWsl, true);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const { targets } = usage;
  const providers = [...new Set(targets.map(target => target.provider))];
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
            {targets.filter(s => s.profile).map(s => <option key={s.key} value={s.key}>{targetName(s, targets)}</option>)}
          </select>
          <select aria-label={t("usagePanel.providers")} value={provider} onChange={e => setProvider(e.target.value)}>
            <option value="">{t("usagePanel.providers")}</option>
            {providers.map(id => <option key={id} value={id}>{agentTitle(id)}</option>)}
          </select>
        </div>
        <button type="button" className="rounded-md p-1" aria-label={t("goal.close")} onClick={dismiss}><X size={17} aria-hidden /></button>
      </header>
      <div className="min-h-0 overflow-y-auto px-5 text-sm">
        {!visible.length && <p className="my-6" role="status">{t("usagePanel.noMatch")}</p>}
        <UsageLimits usage={usage} targets={visible} limits={run.limits} spent={spent} />
      </div>
      <footer className="border-t border-[var(--color-border)] px-5 py-3 text-xs text-[var(--color-secondary-text)]">{t("usagePanel.note")}</footer>
    </div>
  </dialog>;
}
