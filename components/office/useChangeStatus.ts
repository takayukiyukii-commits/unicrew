import { useEffect, useMemo, useRef, useState } from "react";
import { readRelated, type RelatedRepository } from "@/lib/project-repositories";
import { isTauri, workspaceStatus } from "@/lib/tauri";
import type { OfficeKey } from "@/lib/office/i18n";
import type { ChangeStatus } from "@/lib/office/change-review";

/** 選んだ作業場所だけを読む。前の場所から遅れて返った結果や、確認中の差し替えを防ぐ。 */
export function useChangeStatus(workspace:string|null, related:RelatedRepository|undefined,
  initial:ChangeStatus|null, busy:boolean, reviewing:boolean) {
  const [result,setResult]=useState(initial);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState<OfficeKey|null>(null);
  const [revision,reload]=useState(0);
  const panel=useRef<HTMLDivElement>(null);
  const load=()=>reload(n=>n+1);
  const first=useRef(!!initial);
  const previous=useRef({revision,busy});
  const key=JSON.stringify(related??null);
  const scope=useMemo(()=>JSON.parse(key) as RelatedRepository|null,[key]);

  useEffect(()=>{
    if(!workspace||!isTauri())return;
    const starting=busy&&!previous.current.busy&&previous.current.revision===revision;
    previous.current={revision,busy};
    if(reviewing){first.current=false;return;}
    if(starting&&panel.current?.querySelector("[data-loaded-changes]")){
      setLoading(false);
      return;
    }
    // 大きな納品で自動的に開いた直後だけは、同じ場所を二度読まない。
    if(first.current&&initial&&!revision){first.current=false;return;}
    first.current=false;
    let live=true;
    let observer:MutationObserver|undefined;
    const root=panel.current;
    const afterDialog=(apply:()=>void)=>{
      if(!live)return;
      const dialog=root?.querySelector<HTMLDialogElement>("dialog[open]");
      if(dialog){
        observer?.disconnect();
        observer=new MutationObserver(()=>{if(!dialog.isConnected||!dialog.open){observer?.disconnect();resume();}});
        observer.observe(root!,{subtree:true,attributes:true,attributeFilter:["open"],childList:true});
      }else apply();
    };
    // 確認中に作業が終わったら、閉じた時点でもう一度読み直す。
    const resume=()=>{if(live)load();};
    const read=()=>{
      if(!live)return;
      setLoading(true);
      setError(null);
      void readRelated(scope??undefined,workspace,()=>workspaceStatus(workspace,true)).then(
        status=>afterDialog(()=>{setResult(status);setLoading(false);}),
        err=>afterDialog(()=>{
          setResult(null);
          setLoading(false);
          setError(String(err).includes("REPOSITORY_CHANGED")?"repos.changed":
            String(err).includes("BRANCH_CHANGED")?"changes.retry":
            String(err).includes("NOT_A_REPO")?"changes.noRepo":"changes.error");
        }));
    };
    // 表示中の結果は作業開始時に消さない。終了時に一度更新する。
    afterDialog(read);
    return ()=>{live=false;observer?.disconnect();};
  },[workspace,scope,initial,busy,reviewing,revision]);
  return {panel,result,loading,error,load};
}
