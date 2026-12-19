"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Minus, PanelRightOpen, Square, X } from "lucide-react";
import { normalizeTextScale } from "@/lib/appearance";
import { useTranslation } from "@/lib/i18n";
import { PreviewDesk } from "@/lib/office/preview-desk";
import { usePageRecording } from "@/lib/page-recording";
import { useBrowserSupport } from "@/lib/web-view";
import type { AppSettings } from "@/lib/types";
import { BrowserSurface } from "../BrowserSurface";

export function usePreviewTabs(office:string|undefined,active:boolean,settings:AppSettings) {
  const available=useBrowserSupport();
  const enabled=!!office && active && available===true && settings.conversationTools===true &&
    settings.workspaceTools===true && settings.browserTools===true;
  const [desk]=useState(()=>new PreviewDesk());
  const ref=useRef<PreviewDesk|undefined>(undefined);
  useLayoutEffect(()=>{
    ref.current=enabled?desk:undefined;
    return ()=>{ref.current=undefined;desk.clear();};
  },[office,enabled,desk]);
  return { get:()=>ref.current,view:enabled?<PreviewTabs desk={desk} hostScale={normalizeTextScale(settings.appearance?.textScale)} />:null };
}

const noShortcut=()=>{};
const noKeys:never[]=[];
const choice="rounded px-2 py-1 hover:bg-black/10 focus-visible:outline disabled:opacity-40";
function PreviewTabs({desk,hostScale}:{desk:PreviewDesk;hostScale:number}) {
  useSyncExternalStore(desk.subscribe,desk.getSnapshot,desk.getSnapshot);
  const state=usePageRecording();
  const { t }=useTranslation();
  const active=desk.selected;
  if (!active) return null;
  const recording=active.activeRecording;
  return <section aria-label={t("previewTabs.label")} data-testid="preview-tabs"
    style={{top:desk.minimized?undefined:64,bottom:20,right:12,zIndex:30,
      width:desk.minimized?"auto":"min(740px, max(52vw, 400px), 100vw - 24px)"}}
    // 下の角はページの表示域と接する。拡大表示でも四隅の重なり判定を妨げない大きさにする。
    className="fixed flex flex-col overflow-hidden rounded-t-xl rounded-b-[4px] border border-[var(--color-border)] bg-[var(--color-surface)] text-sm text-[var(--color-text)] shadow-xl">
    {desk.minimized?<button type="button" className={choice+" flex items-center gap-2"} onClick={()=>desk.focus(active)}>
      <PanelRightOpen size={16} aria-hidden/>{t("previewTabs.label")}</button>:
    <div className="shrink-0 px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <b className="mr-auto text-xs">{t("previewTabs.label")}</b>
        {recording && <button type="button" className={choice+" flex items-center gap-1 text-red-600"} onClick={()=>active.stop()}>
          <Square size={13} aria-hidden/>{t("record.stop")} {"seconds" in state?state.seconds+"s":""}</button>}
        <button type="button" className={choice} aria-label={t("previewTabs.hide")} disabled={recording}
          onClick={()=>{desk.minimized=true;desk.publish();}}><Minus size={16} aria-hidden/></button>
        <button type="button" className={choice} aria-label={t("previewTabs.close")} onClick={()=>desk.close(active)}><X size={16} aria-hidden/></button>
      </div>
      <div className="flex items-center gap-1 overflow-x-auto">
        {desk.tabs.map((tab,i)=><button key={tab.key} type="button" aria-pressed={active===tab}
          disabled={recording && active!==tab} onClick={()=>desk.focus(tab)}
          className={choice+" min-w-14 max-w-60 truncate text-xs aria-pressed:bg-blue-500/15"}>
          {i+1}. {new URL(tab.origin).host}
        </button>)}
      </div>
      <p title={active.state.url??active.origin} className="my-1 truncate text-xs" dir="ltr">{active.state.url??active.origin}</p>
      {active.phase!=="ready" && <p role="status" className="text-xs">{t("web."+active.phase)}</p>}
    </div>}
    {desk.tabs.map((tab)=><div ref={tab.element} key={tab.key} hidden={tab!==active || desk.minimized}
      className={tab===active && !desk.minimized?"flex min-h-0 flex-1 flex-col":"hidden"}>
      <BrowserSurface page={tab.page} active={tab===active && !desk.minimized} display={tab.display} hostScale={hostScale}
        controls={tab.controls} update={tab.update} status={tab.status} visible={tab.visible} keys={noKeys} onShortcut={noShortcut}/>
    </div>)}
  </section>;
}
