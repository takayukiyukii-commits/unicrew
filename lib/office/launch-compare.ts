// 本人が同じ依頼を比べるとき専用。新しい作業場所が全部そろうまで、AIには渡さない。
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { mcpSession } from "../agent-mcp";
import { skillKey } from "../agent-skills";
import { currentBranch, worktreeBases, workspaceStatus, type CliEntry } from "../tauri";
import type { AppSettings } from "../types";
import { worktreeBranch, type WorktreeBase, type WorktreeOptions } from "../worktree";
import { agentName, numberAgents } from "./agents";
import { validProfile } from "./cli-profile";
import { commandInput } from "./composer-command";
import { isExtraModel, modelLabel, setStaffChoice, staffChoice } from "./model-options";
import { canQuote, shareable } from "./shareable";
import type { Office, OfficeRun, Staff } from "./types";

export type Comparison = {
  id:string; source:string; createdAt:number; visit?:string; base:string; index:number; size:number; requestDigest:string;
};
export type Alternative = { office:Office; label:string; from:string; branch:string; limits:string };
export type ComparisonPlan = {
  id:string; text:string; source:Office; base:WorktreeBase; options:WorktreeOptions;
  choices:Alternative[]; settingsKey:string;
};
export type Progress = {created:number;started:number};

export function canCompare(staff:Staff){
  if(!["claude","codex"].includes(staff.provider)||
    (staff.cliProfile!==undefined&&!validProfile(staff.cliProfile)))return false;
  const choice=staffChoice(staff);
  return !!choice&&!isExtraModel(choice.model);
}
export function compareLabel(source:Office,staff:Staff){
  const choice=staffChoice(staff);
  return choice?agentName(source,staff)+" · "+modelLabel(choice):"";
}
export function compareInput(source:Office,value:string){
  return canQuote(source,value,4000)&&!commandInput(value.trim());
}

function settingsKey(s:AppSettings){
  return JSON.stringify([s.authMode,s.codexWsl,s.codexSpeed,s.claudeConnection,s.jobTokenBudget,
    s.worktreeParent,s.worktreePrefix??"unicrew",s.fastWorktreeCheckout===true]);
}
function limits(office:Office,provider:string){
  const mcp=mcpSession(office,provider), skills=skillKey(office,provider);
  if(!mcp||mcp.extra.length||skills===null)return null;
  return JSON.stringify([mcp.key,skills]);
}

export async function compareBase(folder:string){
  const branch=await currentBranch(folder);
  if(!shareable(branch,180))return;
  const bases=await worktreeBases(folder);
  const found=bases.filter(b=>b.reference==="refs/heads/"+branch);
  if(found.length===1&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(found[0].commit))return found[0];
}

export function planComparison(source:Office,settings:AppSettings,base:WorktreeBase,ids:string[],text:string,
  accounts:CliEntry[]=[]):ComparisonPlan|undefined{
  if(!source.workspace||source.worktree||source.legacy||settings.authMode!=="subscription"||
     !base.reference.startsWith("refs/heads/")||!shareable(base.reference,200)||
     !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base.commit)||ids.length<2||ids.length>3||
     new Set(ids).size!==ids.length||!compareInput(source,text))return;
  const group=crypto.randomUUID(),now=Date.now();
  const options:WorktreeOptions={base,directory:settings.worktreeParent,prefix:settings.worktreePrefix??"unicrew",
    name:"compare",fromRemote:false,submodules:"none",parallelCheckout:settings.fastWorktreeCheckout===true};
  const choices:Alternative[]=[];
  for(const id of ids){
    const member=source.staff.find(s=>s.id===id);
    if(!member||!canCompare(member))return;
    const account=member.cliProfile?accounts.find(a=>a.id===member.cliProfile&&a.provider===member.provider&&!a.billing):undefined;
    if(member.cliProfile&&!account)return;
    const label=compareLabel(source,member)+(account?" · "+account.name:"");
    const current=limits(source,member.provider);
    if(!current||!shareable(label,220))return;
    // 担当の番号も新しくする。個別手順、許可、会話番号、他の担当や進行中の仕事は渡さない。
    const staff=setStaffChoice({id:"s"+crypto.randomUUID().replaceAll("-","").slice(0,18),
      lead:true,provider:member.provider,model:"sonnet",manual:"",deptId:null,
      ...(member.cliProfile?{cliProfile:member.cliProfile}:{})},staffChoice(member)!);
    const entry=numberAgents({id:crypto.randomUUID().replaceAll("-","").slice(0,24),
      name:group.slice(0,5)+" "+String.fromCharCode(65+choices.length)+" · "+agentName(source,member),
      workspace:source.workspace,theme:source.theme,departments:[],staff:[staff],tagline:"",
      autoLevel:"ask",autoMode:false,createdAt:now,updatedAt:now});
    if(limits(entry,staff.provider)!==current)return;
    choices.push({office:entry,from:id,label,branch:worktreeBranch(entry.id,options),limits:current});
  }
  return {id:group,source,base,options,choices,text:text.trim(),settingsKey:settingsKey(settings)};
}

// 保存後に別の依頼を送った会話や、担当・モデルを変えた会話から新しい回答を拾わない。
function requestDigest(group:string,office:Office,text:string){
  const member=office.staff[0];
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([group,office.id,member.id,member.provider,
    member.cliProfile,staffChoice(member),text]))));
}

export function originalComparison(office:Office,run:OfficeRun){
  const c=office.comparison;
  if(!c||run.officeId!==office.id||office.staff.length!==1||!office.staff[0].lead||
      office.staff[0].manual||office.autoMode||office.autoLevel!=="ask"||run.deviceMove||run.importedChat)return false;
  const prompts=run.log.filter(row=>row.kind==="boss");
  return prompts.length===1&&prompts[0].staffId===null&&!prompts[0].manualAttachment&&
    typeof prompts[0].text==="string"&&prompts[0].text.length<=4000&&
    c.requestDigest===requestDigest(c.id,office,prompts[0].text);
}

export function comparisonMark(plan:ComparisonPlan,index:number):Comparison{
  const {source}=plan;
  return {id:plan.id,source:source.id,createdAt:source.createdAt,...(source.folderVisit?{visit:source.folderVisit}:{}),
    base:plan.base.commit,index,size:plan.choices.length,requestDigest:requestDigest(plan.id,plan.choices[index].office,plan.text)};
}
export function comparisonFor(source:Office,other:Office){
  const c=other.comparison;
  return !!(c&&!source.worktree&&source.workspace&&other.worktree?.source===source.workspace&&
    (!source.folderVisit||typeof source.folderVisit==="string")&&c.visit===source.folderVisit&&
    c.source===source.id&&c.createdAt===source.createdAt&&typeof c.id==="string"&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(c.id)&&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(c.base)&&other.worktreeStart?.start===c.base&&
    (c.size===2||c.size===3)&&Number.isInteger(c.index)&&c.index>=0&&c.index<c.size&&other.id!==source.id);
}

export function planCurrent(plan:ComparisonPlan,settings:AppSettings){
  return plan.settingsKey===settingsKey(settings)&&settings.authMode==="subscription"&&
    plan.choices.every(({office,limits:key})=>limits(plan.source,office.staff[0].provider)===key&&
      limits(office,office.staff[0].provider)===key);
}
export function prepared(plan:ComparisonPlan,office:Office,index:number){
  const item=plan.choices[index],member=office.staff[0];
  return !!item&&item.office.id===office.id&&office.autoLevel==="ask"&&!office.autoMode&&
    office.staff.length===1&&JSON.stringify(member)===JSON.stringify(item.office.staff[0])&&
    !!office.workspace&&office.worktree?.branch===item.branch&&comparisonFor(plan.source,office)&&
    office.comparison?.id===plan.id&&office.comparison.index===index&&
    office.comparison.requestDigest===requestDigest(plan.id,office,plan.text)&&
    limits(office,member.provider)===item.limits;
}

export async function unchangedStart(office:Office){
  if(!office.workspace||!office.worktree||!office.comparison)return false;
  const base=await compareBase(office.workspace);
  if(!base||base.commit!==office.comparison.base||base.reference!=="refs/heads/"+office.worktree.branch)return false;
  const status=await workspaceStatus(office.workspace);
  return status.truncated===false&&status.paths.length===0;
}

// 分岐作成は順番に行う。どれか一つでも作成・記録・照合できなければ、既存の仕事や作成済みの場所を消さない。
export async function runComparison(plan:ComparisonPlan,ops:{
  current:()=>boolean;
  create:(item:Alternative,index:number)=>Promise<Office|undefined>;
  verify:(office:Office)=>Promise<boolean>;
  launch:(places:Office[])=>Promise<number>;
}):Promise<Progress>{
  const places:Office[]=[];
  const progress={created:0,started:0};
  for(const [index,entry] of plan.choices.entries()){
    if(!ops.current())return progress;
    const next=await ops.create(entry,index);
    if(!next)return progress;
    progress.created++;
    if(!prepared(plan,next,index)||places.some(o=>o.workspace===next.workspace||o.worktree!.root===next.worktree!.root))return progress;
    places.push(next);
  }
  for(const place of places)if(!ops.current()||!await ops.verify(place))return progress;
  if(ops.current())progress.started=await ops.launch(places);
  return progress;
}
