"use client";

/**
 * 見つかった AI のまとめ（2026-12-13 段1・はじめの準備と設定の 05 に出す）。
 * - 件数の要約と、前に出す AI（直すもの → 使えるもの → Claude）だけを並べる。全部の一覧は出さない
 * - 機能の下限に届いていない AI は、同じ行に次にやることを書く（R5：「ターミナルでは使えます」）
 * - 「使える」の数は確かめられたものだけ（R6）
 */

import { SettingTile } from "./SettingsLayout";
import { useClock } from "@/components/TimeFormat";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle, CircleDashed, RefreshCw } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { AgentIcon, AgentMark, OfficialMark } from "./office/AgentIcon";
import { agentTitle } from "@/lib/office/agents";
import type { statusReader } from "@/lib/provider-refresh";
import { assessProvider, frontProviders, needsAttention, providerInfo, usableCount, type ProviderAssessment } from "@/lib/provider-registry";
import { probeAllProviders } from "@/lib/provider-probe";

export type SetupStatus = { installed: boolean; logged_in: boolean; version?: string | null; loading: boolean; checked?: number; unavailable?: boolean };

export function ProviderOverview({ read, claude, codex, start }: {
  start?: (list: ProviderAssessment[] | null) => React.ReactNode;
  read: ReturnType<typeof statusReader>;
  claude: SetupStatus;
  codex: SetupStatus;
}) {
  const [list, setList] = useState<ProviderAssessment[] | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const started = new Date();
      setList(await probeAllProviders(read));
      setCheckedAt(started);
    } finally {
      setBusy(false);
    }
  }, [read]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const current = list?.map((item) => {
    const live = item.id === "claude" ? claude : item.id === "codex" ? codex : undefined;
    if (!live || live.loading || (live.checked ?? 0) < (checkedAt?.getTime() ?? 0)) return item;
    return assessProvider(item.id, live.unavailable ? null : {
      installed: live.installed, loggedIn: live.logged_in, version: live.version ?? null,
    });
  }) ?? null;
  return <>
    {start?.(current)}
    <ProviderSummary compact={!!start} list={current} checkedAt={checkedAt} busy={busy} refresh={refresh} />
  </>;
}

export function ProviderSummary({ list, checkedAt, busy, refresh, compact = false, onChoose }: {
  list: ProviderAssessment[] | null;
  checkedAt: Date | null;
  busy: boolean;
  refresh: () => Promise<void>;
  compact?: boolean;
  onChoose?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const clock = useClock();
  if (!list) {
    return <div className="text-[12px] text-[var(--color-muted)]">{t("providerOverview.checking")}</div>;
  }
  const n = usableCount(list);
  const front = frontProviders(list);
  const incomplete = list.some((item) => item.state === "unknown");

  return (
    <div className={onChoose ? "set-agents" : "rounded-xl border border-[var(--color-border)] p-3 space-y-2"}>
      <div className="flex items-center gap-2">
        {onChoose && <SettingTile item="providers"/>}
        <div className="text-[13px] font-semibold">
          {n > 0 ? t("providerOverview.usable", { n }) : t(incomplete ? "providerOverview.unavailable" : "providerOverview.none")}
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={busy}
          className="ml-auto inline-flex items-center gap-1 text-[11.5px] text-[var(--color-muted)] hover:text-[var(--color-text)] disabled:opacity-50"
        >
          <RefreshCw size={12} className={busy ? "animate-spin" : ""} aria-hidden />
          {checkedAt ? t("providerOverview.checkedAt", { time: clock.time(checkedAt) }) : t("providerOverview.recheck")}
        </button>
      </div>
      {!compact && (
        <ul className="space-y-1">
          {front.map((a) => {
            const info = providerInfo(a.id);
            const label = agentTitle(a.id, info.name);
            const attention = needsAttention(a);
            const Icon = a.state === "ready" && !attention ? CheckCircle2 : attention ? AlertTriangle : CircleDashed;
            return (
              <li key={a.id} data-state={attention?"attention":a.state} className="text-[12.5px]">
                <div className="flex items-center gap-2">
                  {!onChoose && <Icon size={14} className={a.state === "ready" && !attention ? "text-green-600" : attention ? "text-amber-600" : "text-[var(--color-muted)]"} aria-hidden />}
                  {onChoose ? (
                    <button type="button" className="font-medium underline underline-offset-2"
                      aria-label={t("providerOverview.openSettings", { name: label })}
                      onClick={() => onChoose(info.name)}><OfficialMark provider={a.id} size={22} slot={34} fallback={<AgentMark provider={a.id} />} /> {label}</button>
                  ) : <span className="font-medium"><AgentIcon provider={a.id} />{label}</span>}
                  {a.version && <span className="text-[11px] font-mono text-[var(--color-muted)]">{a.version}</span>}
                  <span className="text-[11.5px] text-[var(--color-muted)]">{onChoose && <Icon size={14} aria-hidden/>}{t(`providerOverview.state.${a.state}`)}</span>
                </div>
                {a.outdatedFeatures?.map((f) => (
                  <div key={f.reasonKey} className="ml-6 mt-0.5 text-[11.5px] text-amber-800 leading-relaxed">
                    {t(f.reasonKey, { version: a.version ?? "?", min: f.minVersion })}
                  </div>
                ))}
                {a.state === "too_old" && a.minVersion && a.reasonKey && (
                  <div className="ml-6 mt-0.5 text-[11.5px] text-amber-800">{t(a.reasonKey, { version: a.version ?? "?", min: a.minVersion })}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
