"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { presetVars } from "@/lib/appearance";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import type { NamedColors, ThemeSide } from "@/lib/color-themes";
import { onOwnerChange, ownerStatus } from "@/lib/office/owner-link";
import { readTheme, searchThemes, searchWord, type Extension, type Order } from "@/lib/open-vsx";
import type { Choice } from "@/lib/open-vsx-theme";

const surface="min-h-8 min-w-0 rounded-lg bg-[var(--color-surface)] px-2 py-1";
const action=surface+" hover:bg-[var(--color-picked)] disabled:opacity-50";
const canRead=()=>ownerStatus().profile?.limits?.outside!==false;
type Pack={source:Extension;choices:Choice[]};

export function ThemeLibrary({disabled,choose}:{disabled:boolean;choose:(colors:NamedColors)=>void}){
  const { t }=useTranslation();
  const [word,setWord]=useState("");
  const [sort,setSort]=useState<Order>("downloadCount");
  const [result,setResult]=useState<Awaited<ReturnType<typeof searchThemes>>>();
  const [pack,setPack]=useState<Pack>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const current=useRef<AbortController|null>(null);
  const permitted=useSyncExternalStore(onOwnerChange,canRead,canRead);
  useEffect(()=>()=>current.current?.abort(),[]);
  useEffect(()=>{if(!permitted)current.current?.abort()},[permitted]);
  const locked=disabled||busy||!permitted;
  const job=async (source?:Extension)=>{
    if(locked||current.current||!canRead())return;
    const query=searchWord(word);
    if(!source&&!query){setError("vsx.wordError");return}
    const request=new AbortController();
    const {signal}=request;
    current.current=request;
    setBusy(true);
    setError("");
    try{
      const yes=await askUser(source?t("vsx.confirmGet",{
        name:source.publisher+"."+source.name,version:source.version,license:source.license,
        state:t(source.verified?"vsx.verified":"vsx.unverified"),
      }):t("vsx.confirmSearch",{query,sort:t("vsx."+sort)}));
      if(!yes||signal.aborted||!canRead())return;
      setPack(undefined);
      if(source){
        const choices=await readTheme(source,signal);
        if(!signal.aborted&&canRead())setPack({source,choices});
      }else{
        setResult(undefined);
        const data=await searchThemes(query,sort,signal);
        if(!signal.aborted&&canRead())setResult(data);
      }
    }catch(e){
      if(!signal.aborted)setError(!source?"vsx.failed":e instanceof Error&&e.message==="changed"?"vsx.changed":"vsx.unsafe");
    }finally{
      current.current=null;
      setBusy(false);
    }
  };
  const reset=()=>{setResult(undefined);setPack(undefined);setError("")};
  return <details data-vsx="" className="space-y-2 rounded-xl border border-[var(--color-border)] p-3 text-xs leading-relaxed [overflow-wrap:anywhere]"
    onToggle={event=>{if(!event.currentTarget.open){current.current?.abort();reset();setWord("")}}}>
    <summary className="font-medium"><SettingTile item="colorThemes" />{t("vsx.title")}</summary>
    <p>{t(permitted?"vsx.hint":"vsx.blocked")}</p>
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <input data-vsx-word="" className={surface+" flex-[1_1_10rem]"} type="search" autoComplete="off" maxLength={64}
        value={word} disabled={locked} onChange={e=>{setWord(e.target.value);reset()}} aria-label={t("vsx.word")}
        placeholder={t("vsx.word")} onKeyDown={event=>{
          if(event.key==="Enter"&&!event.nativeEvent.isComposing){event.preventDefault();event.stopPropagation();void job()}
        }}/>
      <select className={surface+" max-w-full"} aria-label={t("vsx.order")} value={sort} disabled={locked}
        onChange={event=>{setSort(event.target.value as Order);reset()}}>
        {(["downloadCount","rating","timestamp","relevance"] as const).map(key=>
          <option key={key} value={key}>{t("vsx."+key)}</option>)}
      </select>
      <button data-vsx-search="" type="button" className={action} disabled={locked||!word.trim()}
        onClick={()=>void job()}>{t("vsx.search")}</button>
      {busy&&<button type="button" className={action} onClick={()=>current.current?.abort()}>{t("common.cancel")}</button>}
    </div>
    {busy&&<p role="status">{t("vsx.wait")}</p>}
    {error&&<p role="alert">{t(error)}</p>}
    {pack&&<div className="space-y-2" data-vsx-ready="">
      <bdi className="font-semibold">{pack.source.publisher}.{pack.source.name} · {pack.source.version} · {pack.source.license}</bdi>
      <p>{t("vsx.pick")}</p>
      <ThemeSelection key={pack.source.archive} choices={pack.choices} disabled={locked} choose={choose}/>
      <button className={action} type="button" disabled={busy} onClick={()=>setPack(undefined)}>{t("vsx.back")}</button>
    </div>}
    {result&&!pack&&<>
      {!result.list.length&&<p role="status">{t("vsx.none")}</p>}
      {result.skipped>0&&<p>{t("vsx.skipped",{n:result.skipped})}</p>}
      <ul className="max-h-64 overflow-auto">
        {result.list.map(item=><li key={item.archive} className="flex min-w-0 flex-wrap items-center gap-1 border-t border-[var(--color-border)] py-2">
          <div className="min-w-0 flex-[1_1_11rem]">
            <bdi className="block font-semibold">{item.title}</bdi>
            <bdi>{item.publisher}.{item.name} · {item.version} · {item.license}</bdi>
            <div>{t(item.verified?"vsx.verified":"vsx.unverified")} · {t("vsx.count",{n:item.downloads})}</div>
          </div>
          <button data-vsx-read={item.publisher+"."+item.name} type="button" className={action} disabled={locked}
            onClick={()=>void job(item)}>{t("vsx.get")}</button>
        </li>)}
      </ul>
    </>}
  </details>;
}

function ThemeSelection({choices,disabled,choose}:{choices:Choice[];disabled:boolean;choose:(colors:NamedColors)=>void}){
  const {t}=useTranslation();
  const [selected,setSelected]=useState({light:choices.findIndex(c=>c.side==="light"),dark:choices.findIndex(c=>c.side==="dark")});
  const colors=(side:ThemeSide)=>{
    const palette=presetVars(side==="light"?"default":"dark");
    return choices[selected[side]]?.colors??{canvas:palette.bg,accent:palette.accent};
  };
  const name=choices[selected.light]?.name??choices[selected.dark]?.name;
  return <>
    {(["light","dark"] as const).map(side=>
      <label key={side} className="flex min-w-0 flex-wrap items-center gap-2">
        <span>{t("palette."+side)}</span>
        <span aria-hidden className="size-5 shrink-0 rounded-full border border-[var(--color-border)]"
          style={{background:"linear-gradient(130deg,"+colors(side).canvas+" 60%,"+colors(side).accent+" 60%)"}}/>
        <select className={surface+" flex-[1_1_10rem]"} data-vsx-side={side} value={selected[side]} disabled={disabled}
          onChange={e=>setSelected({...selected,[side]:Number(e.target.value)})}>
          <option value={-1}>{t("vsx.base")}</option>
          {choices.map((entry,i)=>entry.side===side&&<option key={i} value={i}>{entry.name}</option>)}
        </select>
      </label>)}
    <button data-vsx-choose="" type="button" className={action} disabled={disabled||!name}
      onClick={()=>choose({name,variants:{light:colors("light"),dark:colors("dark")}})}>{t("vsx.review")}</button>
  </>;
}
