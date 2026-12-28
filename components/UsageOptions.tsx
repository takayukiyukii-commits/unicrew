"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import { priceTargets, showUsd, usageSummary, type PriceTarget, type Prices } from "@/lib/office/pricing";
import { saveOptions, standard, updateRule, type UsageOptions, type UsageRule } from "@/lib/office/usage-options";
import { retentionDays, usageSelector, type Retention } from "@/lib/office/usage-policy";
import type { UsageRow } from "@/lib/office/usage";
import { priceLabels } from "./PriceSettings";
import { TokenAmounts } from "./office/TokenAmounts";

type T = ReturnType<typeof useOfficeT>["t"];
const field="min-h-8 min-w-0 max-w-full rounded-md border bg-[var(--color-surface)] px-2 py-1";
const button=field+" hover:bg-[var(--color-picked)] disabled:opacity-50";

function label(selector:string,t:T) {
  const [provider,model]=selector.split("|");
  return (provider?agentTitle(provider):t("usage.legacy"))+" · "+(model||t("usageView.unspecified"));
}
type Draft={previous:string|null; value:UsageOptions};
export function UsageOptionsPanel({previous,options,rows}:{previous:string|null;options:UsageOptions;rows:UsageRow[]}){
  const {t}=useOfficeT();
  const [draft,setDraft]=useState<Draft>();
  const [model,setModel]=useState("");
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState("");
  const writing=useRef(false);
  const value=draft?.value??options;
  const keys=[...new Set([...rows.map(usageSelector),...value.rules.map(rule=>rule.key)])].sort();
  const selected=keys.includes(model)?model:keys[0];
  const rule=value.rules.find(x=>x.key===selected);
  const stale=!!draft&&draft.previous!==previous;
  const change=(next:UsageOptions)=>{
    setDraft({previous,value:next});setNote("");
  };
  const edit=(entry:Partial<UsageRule>)=>change(updateRule(value,{key:selected,...rule,...entry}));
  const save=async()=>{
    if(writing.current||!draft||stale)return;
    writing.current=true;
    setBusy(true);setNote("");
    try {
      const shorter=value.days!==0&&(options.days===0||value.days<options.days);
      if(shorter&&!await askUser(t("usageView.confirm",{n:value.days})))return;
      const result=await saveOptions(previous,value);
      if(result==="saved"){setDraft(undefined);setNote(t("usageView.saved"))}
      else setNote(t(result==="changed"?"usageView.stale":result==="invalid"?"usageView.invalid":"usageView.failed"));
    } catch(error) {
      console.warn("集計の設定の確認に失敗しました",error instanceof Error?error.name:"view");
      setNote(t("usageView.failed"));
    } finally {writing.current=false;setBusy(false)}
  };
  const duration=(n:Retention)=>n===0?t("usageView.noExpiry"):t("usage.days",{n});
  return <details data-usage-options="" className="space-y-2 rounded-lg bg-[var(--color-panel)] p-2 [overflow-wrap:anywhere]">
    <summary><SettingTile item="deviceUsage" />{t("usageView.title")} · {duration(options.days)}</summary>
    <p>{t("usageView.note")}</p>
    <fieldset disabled={busy||stale} className="min-w-0 space-y-2">
      <label className="flex flex-wrap items-center gap-2">{t("usageView.days")}
        <select data-usage-keep="" className={field} value={value.days}
          onChange={event=>change({...value,days:Number(event.target.value) as Retention})}>
          {retentionDays.map(n=><option key={n} value={n}>{duration(n)}</option>)}
        </select>
      </label>
      {selected&&<>
        <p>{t("usageView.original")}</p>
        <label className="block">{t("usageView.model")}
          <select data-usage-selection="" className={field+" block w-full"} value={selected} onChange={e=>setModel(e.target.value)}>
            {keys.map(key=><option key={key} value={key}>{label(key,t)}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <label>{t("usageView.show")}
            <select data-usage-filter="" className={field+" block"} value={rule?.filter??""}
              onChange={e=>edit({filter:(e.target.value||undefined) as UsageRule["filter"]})}>
              <option value="">{t("usageView.ordinary")}</option>
              <option value="include">{t("usageView.include")}</option>
              <option value="exclude">{t("usageView.exclude")}</option>
            </select>
          </label>
          {!selected.endsWith("|")&&<label>{t("usageView.estimate")}
            <select data-usage-alias="" className={field+" block"} value={rule?.alias??""}
              onChange={e=>edit({alias:(e.target.value||undefined) as PriceTarget|undefined})}>
              <option value="">{t("usageView.originalPrice")}</option>
              {priceTargets.map(name=><option key={name} value={name}>{priceLabels[name]}</option>)}
            </select>
          </label>}
        </div>
        <p>{t("usageView.explain")}</p>
        {value.rules.length>0&&<ul className="space-y-1" data-usage-rules="">
          {value.rules.map(row=><li key={row.key}><bdi>{label(row.key,t)}</bdi>
            {row.filter&&" · "+t(row.filter==="include"?"usageView.include":"usageView.exclude")}
            {row.alias&&" · "+priceLabels[row.alias]}
          </li>)}
        </ul>}
      </>}
      <button type="button" className={button} data-usage-reset="" onClick={()=>change(standard)}>{t("usageView.reset")}</button>
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={!draft||stale||busy} data-usage-save="" onClick={()=>void save()}>{t("usageView.save")}</button>
      {draft&&<button type="button" className={button} disabled={busy} data-usage-discard="" onClick={()=>{setDraft(undefined);setNote("")}}>{t("usageView.discard")}</button>}
    </div>
    {stale?<p role="alert">{t("usageView.stale")}</p>:note&&<p role="status">{note}</p>}
  </details>;
}

// 単価を合わせた場合も、元の担当と選択は内訳で確かめられる。
export function UsageByModel({rows,prices,at,days,provider}:{rows:UsageRow[];prices:Prices;at:number;days:number;provider:string}){
  const {t}=useOfficeT();
  const [open,setOpen]=useState(false);
  const groups=new Map<string,UsageRow[]>();
  if(open)for(const row of rows){
    if((provider&&provider!==(row.provider??"unknown"))||row.at>at||row.at<=at-days*86400000)continue;
    const key=row.priceAs?"rate:"+row.priceAs:usageSelector(row);
    const list=groups.get(key)??[];
    list.push(row);groups.set(key,list);
  }
  return <details data-usage-models="" className="space-y-2 [overflow-wrap:anywhere]" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><SettingTile item="usageSpent" />{t("usageView.breakdown")}</summary>
    {open&&!groups.size&&<p>{t("usage.none")}</p>}
    {[...groups].map(([key,list])=>{
      const total=usageSummary(list,at,days,prices).total;
      if(!total)return null;
      const name=list[0].priceAs;
      return <section key={key} data-usage-row={key} className="border-t pt-1 tabular-nums">
        <h5 className="font-semibold"><bdi>{name?priceLabels[name]:label(key,t)}</bdi></h5>
        {name&&<p>{[...new Set(list.map(usageSelector))].map(s=>label(s,t)).join(" / ")}</p>}
        <TokenAmounts counts={total}/>
        {total.reported!==null&&<p>{t("usage.reported",{amount:showUsd(total.reported)})}</p>}
        {total.estimated!==null&&<p>{t("usage.estimated",{amount:showUsd(total.estimated)})}</p>}
        {!!total.unknown&&<p>{t("usage.unknown",{n:total.unknown})}</p>}
      </section>;
    })}
  </details>;
}
