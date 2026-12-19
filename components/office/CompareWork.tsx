"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { askUser } from "@/lib/ask-user";
import type { AppSettings } from "@/lib/types";
import { cliProfiles } from "@/lib/tauri";
import { availableCliEntries } from "@/lib/office/cli-profile";
import { useOfficeT } from "@/lib/office/i18n";
import { canCompare, compareBase, compareInput, compareLabel, comparisonFor, originalComparison, planComparison, type ComparisonPlan, type Progress } from "@/lib/office/launch-compare";
import { canSeparate } from "@/lib/office/projects";
import { canQuote } from "@/lib/office/shareable";
import { quoteIntoDraft } from "@/lib/office/side-history";
import { loadOffices, repairRun, RUN_SAVED, savedConversation } from "@/lib/office/store";
import { transferReplies } from "@/lib/office/thread-merge";
import type { Office, OfficeRun } from "@/lib/office/types";
import { sameConversations } from "@/lib/worktree-cleanup";

const control="min-h-8 rounded-lg border border-[var(--color-border)] px-2 py-1 hover:bg-[var(--color-picked)] disabled:opacity-50";
type Props={
  source:Office;members:Office[];settings:AppSettings;blocked:boolean;room:number;
  start:(plan:ComparisonPlan)=>Promise<Progress|undefined>;
  open:(id:string)=>boolean;append:(text:string)=>boolean;
};

function observe(update:()=>void){
  window.addEventListener(RUN_SAVED,update);
  window.addEventListener("storage",update);
  return ()=>{window.removeEventListener(RUN_SAVED,update);window.removeEventListener("storage",update)};
}
function decoded(member:Office,raw:string|null|undefined):OfficeRun|null{
  if(!raw)return null;
  try{return repairRun(JSON.parse(raw),member)}
  catch{return null}
}
function ChoiceCard({source,member,open,append}:{member:Office}&Pick<Props,"source"|"open"|"append">){
  const {t}=useOfficeT();
  const raw=useSyncExternalStore(observe,()=>savedConversation(member),()=>undefined);
  const [note,setNote]=useState<{reply:string;ok:boolean}>();
  const run=decoded(member,raw);
  const ready=!!run&&canSeparate(run)&&!run.interruption;
  const waiting=run&&!!(run.permissions.length||run.approval||run.log.some(row=>row.kind==="question"&&!row.answered));
  const initial=ready&&!waiting&&originalComparison(member,run);
  const result=initial?transferReplies(member,run).at(-1):undefined;
  const usage=initial?run.usage:null;
  const total=usage?usage.inputTokens+usage.outputTokens+(usage.unsplitTokens??0):0;
  const elapsed=usage?.activeMs??0;
  const reply=result&&canQuote(source,result.text)?result:undefined;
  const quote=reply&&quoteIntoDraft("",reply.text);
  const status=raw===null?"compare.idle":!run||run.interruption?"compare.failed":
    waiting?"compare.waiting":!ready?"compare.working":reply?"compare.done":"compare.inspect";
  const stillHere=()=>{
    const saved=loadOffices().filter(item=>item.id===member.id||item.id===source.id);
    return sameConversations(saved,[member,source])&&raw===savedConversation(member);
  };
  return <article data-compare-card={member.id} className="min-w-0 space-y-1 rounded-xl bg-[var(--color-surface)] p-2">
    <h5 className="font-semibold"><bdi>{member.name}</bdi> · {t(status)}</h5>
    {member.staff[0]&&<p><bdi>{compareLabel(member,member.staff[0])}</bdi></p>}
    {initial&&<p data-compare-stats="">{t("compare.stats",{
      tokens:Number.isSafeInteger(total)&&total>0?total:t("compare.unknown"),
      time:Number.isSafeInteger(elapsed)&&elapsed>0?(elapsed/1000).toFixed(1):t("compare.unknown"),
    })}</p>}
    {reply&&<p data-compare-reply="" className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--color-panel)] p-2" dir="auto">{reply.text}</p>}
    <div className="flex flex-wrap gap-1">
      <button type="button" className={control} data-compare-open="" onClick={()=>{
        if(!stillHere()||!open(member.id))setNote({reply:reply?.id??"",ok:false});
      }}>{t("compare.open")}</button>
      {quote&&<button type="button" className={control} data-compare-keep=""
        disabled={note?.ok&&note.reply===reply?.id} onClick={()=>{
          const ok=stillHere()&&append(quote);
          setNote({reply:reply?.id??"",ok});
        }}>{t("compare.keep")}</button>}
    </div>
    {note&&note.reply===(reply?.id??"")&&<p role="status">{t(note.ok?"compare.kept":"compare.changed")}</p>}
  </article>;
}

export function CompareWork({source,members,settings,blocked,room,start,open,append}:Props){
  const {t}=useOfficeT();
  const [visible,setVisible]=useState(false);
  const [active,setActive]=useState(false);
  const [ids,setIds]=useState<string[]>([]);
  const [body,setBody]=useState("");
  const [hint,setHint]=useState("");
  const [limit,setLimit]=useState(6);
  const live=useRef(false);
  const doing=useRef(false);
  useLayoutEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
  const people=source.staff.filter(canCompare);
  const valid=ids.length>=2&&ids.length<=room&&ids.every(id=>people.some(member=>member.id===id))&&compareInput(source,body);
  const batches=new Map<string,Office[]>();
  if(visible)for(const entry of members){
    if(!comparisonFor(source,entry))continue;
    const key=entry.comparison!.id;
    const group=batches.get(key)??[];
    if(!group.some(x=>x.comparison!.index===entry.comparison!.index))group.push(entry);
    batches.set(key,group);
  }

  const prepare=async()=>{
    if(blocked||!valid||doing.current||!source.workspace||!live.current)return;
    doing.current=true;
    setActive(true);setHint("");
    try{
      const base=await compareBase(source.workspace);
      if(!base){setHint(t("compare.baseError"));return}
      const accounts=people.some(p=>ids.includes(p.id)&&p.cliProfile)?availableCliEntries(await cliProfiles({action:"list"})):[];
      const plan=planComparison(source,settings,base,ids,body,accounts);
      if(!plan){setHint(t("compare.restricted"));return}
      const detail=[t("compare.confirm",{n:ids.length}),source.workspace,base.reference+" · "+base.commit,
        plan.options.directory||t("split.default"),...plan.choices.map(c=>c.label+"\n"+c.branch),t("compare.review"),plan.text];
      if(!live.current||!await askUser(detail.join("\n\n"))||!live.current)return;
      const outcome=await start(plan);
      if(!outcome){setHint(t("compare.changed"));return}
      const {created,started}=outcome;
      if(started)setBody("");
      setHint(t(started===ids.length?"compare.launched":"compare.partial",{created,started,n:ids.length}));
    }catch(error){
      console.warn("案を比べる準備ができませんでした",error instanceof Error?error.name:"comparison");
      setHint(t("compare.problem"));
    }finally{doing.current=false;setActive(false)}
  };
  return <details data-compare-work="" className="mb-3 min-w-0 space-y-2 rounded-xl border border-[var(--color-border)] p-3 text-xs leading-relaxed [overflow-wrap:anywhere]"
    onToggle={event=>setVisible(event.currentTarget.open)}>
    <summary className="font-semibold">{t("compare.title")}</summary>
    {visible&&<>
      <p>{t("compare.hint")}</p>
      {settings.authMode!=="subscription"||people.length<2?<p>{t("compare.members")}</p>:<>
        <fieldset className="space-y-1" disabled={active}>
          <legend className="font-semibold">{t("compare.pick")}</legend>
          {people.map(member=><label key={member.id} className="flex min-w-0 items-start gap-1.5 py-1">
            <input type="checkbox" className="mt-0.5 shrink-0" data-comparison-staff={member.id}
              checked={ids.includes(member.id)} disabled={ids.length>=3&&!ids.includes(member.id)}
              onChange={e=>setIds(e.target.checked?[...ids,member.id]:ids.filter(id=>id!==member.id))}/>
            <bdi>{compareLabel(source,member)}{member.cliProfile?" · "+t("compare.profile"):""}</bdi>
          </label>)}
          <label>{t("compare.input")}
            <textarea className="mt-1 block w-full min-w-0 rounded-lg bg-[var(--color-surface)] p-2" rows={4}
              data-compare-input="" value={body} maxLength={4000} onChange={e=>setBody(e.target.value)}/>
          </label>
          {body&&!compareInput(source,body)&&<p role="alert">{t("compare.invalid")}</p>}
        </fieldset>
        {(blocked||ids.length>room)&&!active&&<p>{t("compare.busy")}</p>}
        <button type="button" className={control} data-compare-submit="" disabled={active||blocked||!valid}
          onClick={()=>void prepare()}>{t(active?"compare.creating":"compare.submit")}</button>
      </>}
      {hint&&<p role="status" data-compare-status="">{hint}</p>}
      {batches.size>0&&<p>{t("compare.return")}</p>}
      {[...batches].reverse().slice(0,limit).map(([id,group])=><section key={id} data-comparison-id={id} className="space-y-2">
        <h4 className="font-medium">{id.slice(0,5)} · {group[0].comparison!.base.slice(0,12)}</h4>
        {group.sort((a,b)=>a.comparison!.index-b.comparison!.index).map(member=>
          <ChoiceCard source={source} key={member.id} member={member} open={open} append={append}/>)}
      </section>)}
      {batches.size>limit&&<button type="button" className={control} onClick={()=>setLimit(limit+6)}>{t("compare.more")}</button>}
    </>}
  </details>;
}
