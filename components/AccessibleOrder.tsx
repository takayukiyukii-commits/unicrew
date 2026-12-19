"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { orderPreview } from "@/lib/keyboard-order";
import { GripVertical } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

type Held = { index:number; to:number; stamp:string; name:string };
// 空白キーで選んだ間は画面の順番だけを替える。設定の変更を受けたら、前の順を保存しない。
export function useKeyboardOrder<T>(rows:readonly T[],source:unknown,commit:(items:T[])=>boolean|void){
  const {t}=useTranslation();
  const help=useId();
  const [held,setHeld]=useState<Held|null>(null);
  const [message,say]=useState("");
  const target=useRef<HTMLButtonElement|null>(null);
  const stamp=JSON.stringify([source,rows]);
  const moving=held?.stamp===stamp?held:null;
  const preview=moving?orderPreview(rows,moving.index,moving.to):rows;
  const moved=useRef(false);
  useLayoutEffect(()=>{
    if(held&&!moving){
      setHeld(null);say(t("order.changed"));return;
    }
    if(moved.current){
      moved.current=false;
      if(target.current?.isConnected){
        target.current.focus({preventScroll:true});
        target.current.scrollIntoView({block:"nearest"});
      }
    }
  },[held,moving,stamp,t]);
  const end=(cancel:boolean)=>{
    if(!moving)return;
    moved.current=true;
    setHeld(null);
    if(cancel||moving.index===moving.to){say(t("order.cancelled"));return}
    const success=commit([...preview])!==false;
    say(success?t("order.done",{name:moving.name,n:moving.to+1}):t("settings.saveFailed"));
  };
  const handle=(i:number,name:string)=>{
    const picked=!!moving&&moving.to===i;
    function toggle(el:HTMLButtonElement){
      if(moving){if(picked)end(false);return}
      target.current=el;
      setHeld({index:i,to:i,stamp,name});
      say(t("order.move",{name,n:i+1,total:rows.length}));
    }
    return <button type="button" data-order-handle="" aria-describedby={help} aria-pressed={picked}
      aria-label={t("order.choose",{name})} disabled={rows.length<2||!!moving&&!picked}
      className="shrink-0 rounded-lg p-1.5 hover:bg-[var(--color-picked)] focus-visible:outline-2 aria-pressed:bg-[var(--color-accent-soft)] disabled:opacity-40"
      onClick={event=>toggle(event.currentTarget)}
      onBlur={event=>{
        const el=event.currentTarget;
        if(picked)queueMicrotask(()=>{
          if(el!==document.activeElement&&!moved.current)setHeld(value=>value===moving?null:value);
        });
      }}
      onKeyDown={event=>{
        if(event.nativeEvent.isComposing||event.altKey||event.ctrlKey||event.metaKey)return;
        const key=event.key;
        if(key==="Tab"){if(picked)end(true);moved.current=false;return}
        const toggleKey=key===" "||key==="Enter";
        if(!toggleKey&&(!picked||!["ArrowUp","ArrowDown","Home","End","Escape"].includes(key)))return;
        event.preventDefault();
        event.stopPropagation();
        if(toggleKey){if(!event.repeat)toggle(event.currentTarget);return}
        if(!moving)return;
        if(key==="Escape"){end(true);return}
        const to=key==="Home"?0:key==="End"?rows.length-1:Math.min(rows.length-1,Math.max(0,i+(key==="ArrowUp"?-1:1)));
        moved.current=true;
        setHeld({...moving,to});
        say(t("order.move",{name,n:to+1,total:rows.length}));
      }}><GripVertical size={15} aria-hidden /></button>;
  };
  const hint=<div className="text-xs leading-relaxed text-[var(--color-secondary-text)]">
    <p id={help}>{t("order.keys")}</p>
    <p role="status" aria-live="polite" aria-atomic="true" className={moving?"font-medium":"sr-only"}>{message}</p>
  </div>;
  return {preview,handle,hint,active:!!moving};
}
