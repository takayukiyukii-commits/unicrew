// 同じ作業場所・AI・権限のPCだけを候補にする。比較に履歴や個別指示は使わない。
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Resources } from "../diagnostics";
import { loadSettings } from "../storage";
import { commandInput } from "./composer-command";
import { activePeer, mayTransfer } from "./device-move";
import { isTicket } from "./device-receipt";
import { autoLevelOf, leadOf } from "./engine";
import { modelLabel, staffChoice } from "./model-options";
import { ownerContext, ownerStatus, type JobReply, type LinkedPC } from "./owner-link";
import { ownerAccess, ownerTarget, type OwnerContext } from "./owner-view";
import { visible } from "./paired-job";
import { validTitle } from "./thread-title";
import type { Office } from "./types";

export type Provider="claude"|"codex";
export type Capacity=Extract<JobReply,{status:"ready"}>;
export type Candidate=Capacity & {peer?:LinkedPC};
export type Home={host:string;target:string;access:string;provider:Provider;choice:string;model:string};
export type Remote={grant:string;scope:string};
export type Task={title:string;text:string};
const percent=(n:unknown):n is number=>typeof n==="number"&&Number.isInteger(n)&&n>=0&&n<=100;
export const preference=(n:number)=>Number.isInteger(n)&&n>=1&&n<=3;
export const sameHome=(a:Home,b?:Home)=>!!b&&a.host===b.host&&a.target===b.target&&a.access===b.access&&a.choice===b.choice&&a.provider===b.provider;
export const matches=(a:LinkedPC,b:LinkedPC)=>activePeer(a)&&a.link===b.link&&a.id===b.id&&a.label===b.label;

// 片方を使い切ったPCを、もう片方の余裕だけで選ばない。同じ点なら手元を優先する。
export function candidates(rows:Candidate[],now=Date.now()){
  const score=(c:Candidate)=>c.cpu*c.ram*c.weight;
  return rows.filter(r=>r.status==="ready"&&preference(r.weight)&&percent(r.cpu)&&percent(r.ram)&&
    r.cpu>0&&r.ram>=10&&(!r.peer||(activePeer(r.peer)&&Date.parse(r.peer.expires!)>now)))
    .sort((a,b)=>score(b)-score(a)||Number(!!a.peer)-Number(!!b.peer));
}

export function validTask(task:Task,office:Office){
  return visible(task.title,office,40)&&task.title===validTitle(task.title)&&visible(task.text,office,4000)&&
    task.text.trim()===task.text&&!commandInput(task.text)&&!task.text.includes("[[");
}
export function inspectHome(ctx=ownerContext()):Home|undefined{
  const {profile}=ownerStatus();
  if(!ctx||!ctx.launch||!profile||profile.limits?.remote!=="control"||
     (profile.phase!=="paired"&&profile.phase!=="live"))return;
  const {office}=ctx;
  if(office.worktree||!office.workspace||office.legacy||ctx.run.deviceMove||autoLevelOf(office)!=="ask")return;
  const lead=leadOf(office),choice=lead&&staffChoice(lead);
  if(!lead||!choice||office.staff.some(s=>s.cliProfile!==undefined)||(lead.provider!=="claude"&&lead.provider!=="codex"))return;
  const settings=loadSettings();
  if(settings.authMode!=="subscription"||(lead.provider==="codex"&&settings.codexWsl))return;
  const target=ownerTarget(office),access=ownerAccess(office);
  if(!target||!access)return;
  return {host:profile.host,target,access,provider:lead.provider,model:modelLabel(choice),
    choice:JSON.stringify([choice.model,choice.effort,choice.thinking,choice.contextWindow,
      lead.provider==="codex"?settings.codexSpeed:settings.claudeConnection])};
}

export function ready(home:Home,remote?:Remote):OwnerContext|undefined{
  const ctx=ownerContext(),s=ownerStatus();
  if(!ctx||s.busy||!ctx.move?.ready||!mayTransfer(ctx.office,ctx.run)||!sameHome(home,inspectHome(ctx)))return;
  if(!remote)return s.share?undefined:ctx;
  return s.share?.id===remote.scope&&s.share.target===home.target&&s.share.access===home.access&&
    s.profile?.grants.some(g=>g.id===remote.grant&&g.access==="transfer"&&g.state==="active"&&Date.parse(g.expires)>Date.now())?ctx:undefined;
}

export async function projectKey(home:Home,receipt:string,runHere:boolean,remote?:Remote){
  const ctx=ready(home,remote);
  if(!ctx||!isTicket(receipt))throw Error("JOB_NOT_READY");
  const {invoke}=await import("@tauri-apps/api/core");
  const key=await invoke<string>("device_job_key",{workspace:ctx.office.workspace,receipt,provider:runHere?home.provider:null,...remote});
  if(!/^[a-f0-9]{64}$/.test(key)||!ready(home,remote))throw Error("JOB_CHANGED");
  // 同じ契約の種類・モデル設定であることだけを照合する。フォルダ名や会話番号を送らない。
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([key,receipt,home.provider,home.choice]))));
}
export async function capacity(weight:number):Promise<Capacity|undefined>{
  if(!preference(weight))return;
  const {invoke}=await import("@tauri-apps/api/core");
  const {cpu_percent:cpu,memory_percent:ram}=await invoke<Resources>("resource_snapshot");
  if(percent(cpu)&&percent(ram))return {status:"ready",weight,cpu:100-cpu,ram:100-ram};
}
