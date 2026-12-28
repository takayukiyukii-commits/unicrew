"use client";

import { SettingGroup } from "@/components/SettingsLayout";
import { useEffect, useState } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { availableCliEntries } from "@/lib/office/cli-profile";
import { accountUsage, cliProfiles } from "@/lib/tauri";
import { quotaProgress, quotaSources, readQuota, type Reading } from "@/lib/office/account-usage";
import { useClock } from "./TimeFormat";

type Report = { at:number; rows:Reading[] };

export function AccountUsage() {
  const { t }=useOfficeT();
  const clock=useClock();
  const [choices,setChoices]=useState(()=>quotaSources([]));
  const [missing,setMissing]=useState(false);
  const [choice,setChoice]=useState("codex");
  const [spent,setSpent]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [report,setReport]=useState<Report>();
  // 開いたときに読むのはこの PC に登録した接続名のみ。問い合わせはボタンを押してから。
  useEffect(()=>{
    let active=true;
    cliProfiles({action:"list"}).then(list=>{
      if (!active) return;
      setChoices(quotaSources(availableCliEntries(list)));
    }).catch(()=>{ if (active) setMissing(true); });
    return ()=>{active=false;};
  },[]);
  const current=choices.find(c=>(c.id??c.provider)===choice) ?? choices[0];
  async function check() {
    if (busy) return;
    setBusy(true);
    setReport(undefined);
    setError(false);
    try {
      const raw=await accountUsage(current.provider,current.id);
      const at=Date.now();
      setReport({at,rows:readQuota(raw,current.provider,at)});
    } catch(e) {
      setError((e instanceof Error ? e.message : String(e))!=="QUOTA_CANCELLED");
    } finally {
      setBusy(false);
    }
  }
  return <SettingGroup item="deviceUsage" heading={<h3>{t("quota.title")}</h3>} data-usage-check="" className="space-y-2">
    <p className="text-xs text-[var(--color-secondary-text)]">{t("quota.notice")}</p>
    <div className="flex flex-wrap items-center gap-2">
      <select className="min-w-0 max-w-full rounded border bg-[var(--color-surface)] p-1" aria-label={t("quota.connection")}
        disabled={busy} value={choice} onChange={e=>{setChoice(e.target.value);setError(false);setReport(undefined);}}>
        {choices.map(c=><option key={c.id??c.provider} value={c.id??c.provider}>{c.provider==="codex"?"Codex":"Antigravity"} · {c.name??t("usage.defaultConnection")}</option>)}
      </select>
      <button type="button" className="rounded-md border px-2 py-1" disabled={busy} onClick={check}>
        {t(busy ? "quota.busy" : "quota.check")}
      </button>
    </div>
    {missing && <p role="alert">{t("quota.missing")}</p>}
    {error && <p role="alert">{t("quota.error")}</p>}
    {report && <div role="status" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {t("usage.at",{time:clock.date(report.at)})}
        <label><input type="checkbox" role="switch" checked={!spent} onChange={e=>setSpent(!e.target.checked)}/> {t("usage.left")}</label>
      </div>
      {report.rows.map((r,i)=>{
        const value=Math.round((spent ? 100-r.remaining : r.remaining)*100)/100;
        const gap=quotaProgress(r,report.at);
        const period=r.minutes===300 ? t("usage.codex.five_hour") : r.minutes===10080 ? t("usage.codex.seven_day") :
          r.minutes ? t("quota.minutes",{n:r.minutes}) : t("quota.group",{n:i+1});
        const name=period+" · "+t(spent?"usage.spent":"usage.remaining");
        return <div key={i} className="text-xs">
          <p>{name} {value}%</p>
          <progress max={100} value={value} aria-label={name} className="w-full accent-indigo-600"/>
          <p>{r.resetsAt ? t("usage.reset",{time:clock.date(r.resetsAt)}) : t("quota.unknown")}</p>
          {gap!==undefined && <p>{t(gap>0 ? "limit.fast" : gap<0 ? "limit.slow" : "limit.even",{gap:Math.abs(gap)})}</p>}
        </div>;
      })}
    </div>}
    <p className="text-xs text-[var(--color-secondary-text)]">{t("quota.claude")}</p>
  </SettingGroup>;
}
