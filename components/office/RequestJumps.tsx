"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { requestNeighbors } from "@/lib/office/request-jumps";
import { FIND_MOVE } from "@/lib/office/thread-find";
import { useOfficeT } from "@/lib/office/i18n";

export function RequestJumps({log}:{log:RefObject<HTMLDivElement|null>}) {
  const { t }=useOfficeT();
  const bar=useRef<HTMLElement>(null);
  const jump=useRef<(direction:"prev"|"next")=>void>(()=>{});
  const [state,setState]=useState({total:0,active:-1,prev:false,next:false,part:false});
  useEffect(()=>{
    const node=log.current;
    const body=node?.querySelector<HTMLElement>("[data-timeline-content]");
    const view=node?.ownerDocument.defaultView;
    if(!node||!body||!view)return;
    let row:HTMLElement|undefined;
    let position=0;
    let frame=0;
    const clear=()=>{
      row?.removeAttribute("data-current-request");
      row=undefined;
    };
    const measure=()=>{
      const space=node.clientHeight;
      const rows=Array.from(body.querySelectorAll<HTMLElement>("[data-timeline-row] [data-user-card]"));
      const total=space && rows.length>1 && node.scrollHeight>space+(bar.current?.offsetHeight??0)+3 ? rows.length : 0;
      if(!total||Math.abs(position-node.scrollTop)>2||row&&!body.contains(row))clear();
      const active=row?rows.indexOf(row):-1;
      const start=node.getBoundingClientRect().top;
      const tops=total?rows.map(el=>el.getBoundingClientRect().top-start):[];
      // 古い行をまだ読んでいない間は、数を「全部」と言わない。
      const part=!!body.querySelector("[data-older-rows] button");
      const {prev,next}=requestNeighbors(tops,space,node.scrollHeight-node.scrollTop-space<=2,active);
      setState(old=>old.total===total && old.active===active && old.prev===(prev>=0) && old.next===(next>=0) && old.part===part
        ? old : {total,active,prev:prev>=0,next:next>=0,part});
      return {rows,tops,prev,next};
    };
    const schedule=()=>{
      if(!frame)frame=view.requestAnimationFrame(()=>{frame=0;measure();});
    };
    jump.current=(direction)=>{
      const current=measure();
      const index=current[direction];
      const target=current.rows[index];
      if(!target)return;
      clear();
      node.dispatchEvent(new Event(FIND_MOVE));
      node.scrollTop+=current.tops[index]-Math.min(80,node.clientHeight/4);
      row=target;
      position=node.scrollTop;
      row.setAttribute("data-current-request","");
      measure();
    };
    const resize=typeof ResizeObserver==="function"?new ResizeObserver(schedule):null;
    resize?.observe(body);
    resize?.observe(node);
    // 行の出入りだけを見る。回答の生成中に1文字ずつ文面を探し直さない。
    const changes=new MutationObserver(schedule);
    changes.observe(body,{childList:true});
    node.addEventListener("scroll",schedule,{passive:true});
    const reset=()=>{clear();schedule();};
    node.addEventListener("unicrew:follow-latest",reset);
    node.addEventListener(FIND_MOVE,reset);
    schedule();
    return ()=>{
      clear();
      resize?.disconnect();
      changes.disconnect();
      view.cancelAnimationFrame(frame);
      node.removeEventListener("scroll",schedule);
      node.removeEventListener("unicrew:follow-latest",reset);
      node.removeEventListener(FIND_MOVE,reset);
    };
  },[log]);

  if(!state.total)return null;
  return <nav ref={bar} data-request-jumps="" aria-label={t("timeline.requests")}
    className="flex shrink-0 items-center justify-center gap-2 text-xs">
    <button type="button" className="inline-flex items-center gap-1 px-1 py-1 disabled:opacity-40"
      data-request-prev="" disabled={!state.prev} onClick={()=>jump.current("prev")}><ArrowUp size={14} aria-hidden/>{t("timeline.prev")}</button>
    <span aria-live="polite" className="tabular-nums">{state.active<0?t(state.part?"timeline.recent":"timeline.total",{n:state.total}):(state.active+1)+" / "+state.total}</span>
    <button type="button" className="inline-flex items-center gap-1 px-1 py-1 disabled:opacity-40"
      data-request-next="" disabled={!state.next} onClick={()=>jump.current("next")}>{t("timeline.next")}<ArrowDown size={14} aria-hidden/></button>
  </nav>;
}
