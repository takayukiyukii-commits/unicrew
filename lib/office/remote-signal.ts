// 外部は空の合図だけを渡せる。本人がこのPCで確認した予定を、同じ会話が開いているときだけ動かす。
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { targetOf, sameTarget } from "../routine-target";
import { withRoutineTurn, type RoutineGate } from "../routine-delivery";
import { routineSnapshot, type Routine } from "../routines";
import { reviewedTeam } from "../routine-review";
import { loadSettings } from "../storage";
import { autoLevelOf } from "./engine";
import { ownerContext, ownerStatus, signalAction } from "./owner-link";
import { ownerTarget, ownerAccess } from "./owner-view";
import { canSeparate } from "./projects";
import { sendBossInstruction } from "./boss-bus";
import { loadOffices } from "./store";
import type { Office } from "./types";

export type Signal={id:string;expires:string;bound:boolean;changed:boolean;waiting:number};
type Binding={binding:string;stamp:string;active:boolean;expires:string;result?:"sent"|"uncertain";at?:number;attempt?:string};
const key=(id:string)=>"unicrew.signal.v1."+id;
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);

export function listSignals(value:unknown,now=Date.now()):Signal[]{
  if(!Array.isArray(value)||value.length>5)return [];
  return value.filter((h):h is Signal=>h&&uuid(h.id)&&typeof h.expires==="string"&&Date.parse(h.expires)>now&&
    typeof h.bound==="boolean"&&typeof h.changed==="boolean"&&Number.isInteger(h.waiting)&&h.waiting>=0&&h.waiting<=8);
}
export function bindingOf(id:string):Binding|undefined{
  if(!uuid(id))return;
  const text=localStorage.getItem(key(id));
  if(!text)return;
  const b=JSON.parse(text) as Binding;
  if(!b||!uuid(b.binding)||typeof b.stamp!=="string"||!/^[0-9a-f]{64}$/.test(b.stamp)||
     typeof b.active!=="boolean"||typeof b.expires!=="string"||!Number.isFinite(Date.parse(b.expires)))throw new Error("SIGNAL_UNREADABLE");
  if(Date.parse(b.expires)>Date.now())return b;
}
function save(id:string,b:Binding){
  const text=JSON.stringify(b);
  localStorage.setItem(key(id),text);
  if(localStorage.getItem(key(id))!==text)throw new Error("SIGNAL_NOT_SAVED");
}

export function signalStamp(office:Office,item:Routine){
  if(!item.enabled||!item.prompt.trim()||!item.target||!sameTarget(item.target,targetOf(office))||
    autoLevelOf(office)!=="ask"||!office.staff.every(s=>s.provider==="claude"||s.provider==="codex")||
    (item.reviewedTeam!==undefined&&(!item.reviewedTeam||item.reviewedTeam!==reviewedTeam(office,loadSettings()))))return "";
  const target=ownerTarget(office),access=ownerAccess(office);
  if(!target||!access)return "";
  // 通常の予定が動いた時刻は照合に含めず、合図を受けても予定の時刻をずらさない。
  const schedule={...item.schedule,lastFiredAt:undefined,lastFiredDay:undefined};
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([target,access,office.tagline,office.name,
    item.id,item.createdAt,item.label,item.prompt,item.background??false,item.reviewedTeam??null,schedule]))));
}
export function optionsFor(office:Office){
  return (routineSnapshot()?.rows??[]).flatMap(item=>{
    const stamp=signalStamp(office,item);
    return stamp?[{stamp,item}]:[];
  });
}
export function signalEnabled(){
  const profile=ownerStatus().profile;
  return !!profile&&(profile.phase==="paired"||profile.phase==="live")&&profile.limits?.outside===true&&profile.limits.remote==="control";
}
function current(id:string,stamp:string,bound:boolean){
  const profile=ownerStatus().profile;
  const entry=listSignals(profile?.hooks).find(h=>h.id===id);
  const context=ownerContext();
  if(!signalEnabled()||!context||context.run.deviceMove||!entry||entry.bound!==bound||entry.changed)return;
  const item=optionsFor(context.office).find(row=>row.stamp===stamp)?.item;
  if(!item?.target)return;
  const saved=loadOffices().filter(o=>o.id===context.office.id);
  if(saved.length!==1||signalStamp(saved[0],item)!==stamp)return;
  return {context,item,entry};
}

export async function assignSignal(id:string,stamp:string){
  const ready=current(id,stamp,false);
  if(!ready)throw new Error("SIGNAL_CHANGED");
  const binding=crypto.randomUUID();
  const draft={binding,stamp,expires:ready.entry.expires,active:false};
  save(id,draft);
  if(!await signalAction("bind",id,binding))throw new Error("SIGNAL_REFUSED");
  // サーバーで有効になっても、待つ間に内容が変わった時はこのPCでは動かさない。
  const still=ownerContext();
  if(!signalEnabled()||!still||!optionsFor(still.office).some(o=>o.stamp===stamp)||bindingOf(id)?.binding!==binding)throw new Error("SIGNAL_CHANGED");
  save(id,{...draft,active:true});
}
export async function disableSignal(id:string){
  const b=bindingOf(id);
  if(!b)throw new Error("SIGNAL_MISSING");
  save(id,{...b,active:false,attempt:undefined});
  if(!await signalAction("off",id,b.binding))throw new Error("SIGNAL_REFUSED");
  if(bindingOf(id)?.binding===b.binding)localStorage.removeItem(key(id));
}

let taking=false;
export async function receiveSignal():Promise<"sent"|"paused"|undefined>{
  const status=ownerStatus();
  const connectedHost=status.profile?.host;
  if(!connectedHost||taking||status.open||status.busy||status.share||!signalEnabled())return;
  taking=true;
  try{
    for(const hook of listSignals(status.profile?.hooks)){
      if(!hook.bound||!hook.waiting||hook.changed)continue;
      const id=hook.id,b=bindingOf(id);
      if(!b?.active)continue;
      function ready(){
        const fresh=bindingOf(hook.id);
        const state=ownerStatus();
        if(!b||!fresh?.active||fresh.binding!==b.binding||fresh.stamp!==b.stamp||state.open||state.share||
            state.busy||state.profile?.host!==connectedHost)return;
        const target=current(hook.id,b.stamp,true);
        if(!target?.context.available||!canSeparate(target.context.run))return;
        return target;
      }
      const initial=ready();
      if(!initial)continue;
      const target=initial.context.office.id;
      const one=(ids?:readonly string[])=>ids?.filter(value=>value===target).length===1;
      if(!await withRoutineTurn(opened=>one(opened)))continue;
      if(!ready())continue;
      // 受け取った直後に終了しても、同じ合図を送らない。未確認のまま次を続けない。
      const attempt=crypto.randomUUID();
      save(id,{...b,attempt,active:false,result:"uncertain",at:Date.now()});
      const taken=await signalAction("take",id,b.binding);
      const local=bindingOf(id);
      if(!local||local.binding!==b.binding||local.attempt!==attempt)return "paused";
      if(!taken){save(id,b);continue}
      const ok=await withRoutineTurn(opened=>{
        if(!one(opened)||bindingOf(id)?.attempt!==attempt)return false;
        const next=current(id,b.stamp,true);
        if(!next?.context.available||!canSeparate(next.context.run)||!next.item.target)return false;
        if(ownerStatus().profile?.host!==connectedHost||ownerStatus().open||ownerStatus().busy||ownerStatus().share)return false;
        const row=next.item;
        const gate:RoutineGate=(officeId)=>officeId===target&&one(opened)?"ready":"severalWindows";
        gate.routine={id:row.id,label:row.label,manual:false};
        gate.reviewedTeam=row.reviewedTeam;
        return sendBossInstruction(row.prompt,row.target,gate)==="accepted";
      });
      if(!ok)return "paused";
      save(id,{...b,result:"sent",at:Date.now()});
      return "sent";
    }
  }finally{taking=false}
}
