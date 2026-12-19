import type { AppSettings } from "../types";
import type { AgentEvent } from "../tauri";
import { shareable } from "./shareable";
import type { Retention } from "./usage-policy";
import { appendUsage, resultTokens, usageDetail } from "./usage";
import type { BossMessage, Office, OfficeRun, Staff } from "./types";

type Offer = Extract<AgentEvent,{kind:"prompt_suggestion"}>;
export type SampleTarget = {reply:BossMessage;turn?:string;staff:Staff;request:BossMessage};
// 表示対象の発言が解放されたら破棄する。保存、転送、履歴・会話検索には含めない。
const proposals=new WeakMap<BossMessage,{value:string;staff:Staff;office:Office}>();

export function canSuggest(settings:AppSettings){
  return settings.promptSuggestions===true && settings.authMode==="subscription" && !settings.jobTokenBudget;
}

function idle(office:Office,run:OfficeRun){
  return office.id===run.officeId && !run.busy && !run.approval && !run.permissions.length &&
    !run.awaiting.length && !run.pending?.length && !run.waitingFiles && !run.limitWait &&
    !run.usage.forGoal && !run.usage.budgetStopped && !run.usage.tokenBudget && !run.interruption &&
    !run.log.some(m=>m.kind==="question"&&!m.answered);
}

export function sampleTarget(office:Office,run:OfficeRun,staff:Staff,turn?:string):SampleTarget|undefined {
  const reply=run.log.at(-1);
  if(!idle(office,run) || !staff.lead || !office.staff.includes(staff) || !reply ||
    reply.kind!=="lead" || reply.staffId!==staff.id || reply.publication || reply.workOnly || reply.stopped ||
    (staff.provider==="codex" ? !turn : staff.provider!=="claude" || !!turn))return;
  const request=run.log.findLast(m=>m.kind==="boss");
  if(!request || !request.instruction || request.manualAttachment || request.steering || request.handoffDraft ||
      request.forkHistory || request.rewindDraft)return;
  return {reply,staff,turn,request};
}

export function suggestionText(office:Office,target:SampleTarget,raw:unknown){
  if(!shareable(raw,240) || /[\r\n\t\u2028\u2029]/u.test(raw))return;
  const value=raw.trim();
  const normalized=value.normalize("NFKC");
  if(/^(?:[/@$!#<>{}\x60]|Delegated task\b|【)|\[\[|\]\]|:\/\//iu.test(normalized) ||
      /(?:[a-z]:[\\/]|\\\\|\/(?:Users|home|private|root|var)\/)/iu.test(normalized))return;
  const fold=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/gu,"");
  const key=fold(value);
  if(!key || [target.reply.text,target.request.text].some(s=>fold(s)===key) ||
     [office.workspace,...office.staff.map(s=>s.manual)].some(s=>s?.trim()&&key.includes(fold(s))))return;
  return value;
}

export function acceptSuggestion(office:Office,run:OfficeRun,target:SampleTarget,ev:Offer,enabled:boolean,at:number,keep?:Retention):OfficeRun|undefined {
  const {staff,reply,turn}=target;
  if((ev.turn??undefined)!==turn || run.log.at(-1)!==reply || !office.staff.includes(staff) ||
     !idle(office,run) || !run.staff[staff.id])return;
  const text=enabled && suggestionText(office,target,ev.text);
  if(text)proposals.set(reply,{value:text,staff,office});
  // Codex の thread/sample は通常の累積トークン数に入らない。Claude は別計上しない。
  const {input,output}=resultTokens(staff.provider==="codex"?ev.usage:null);
  if(!input && !output)return text?{...run}:undefined;
  const history=appendUsage(run.history,at,input,output,null,usageDetail(staff,ev.usage,input,output),keep);
  const update=<T extends {inputTokens:number;outputTokens:number}>(totals:T)=>({...totals,
    inputTokens:totals.inputTokens+input,outputTokens:totals.outputTokens+output});
  return {...run,history,usage:update(run.usage),staff:{...run.staff,[staff.id]:update(run.staff[staff.id])}};
}

export function offeredSuggestion(office:Office,run:OfficeRun) {
  const reply=run.log.at(-1);
  if(!reply || !idle(office,run))return;
  const item=proposals.get(reply);
  if(!item || item.office!==office || !office.staff.includes(item.staff))return;
  return {reply,value:item.value};
}
export function dismissSuggestion(reply:BossMessage) {
  proposals.delete(reply);
}
