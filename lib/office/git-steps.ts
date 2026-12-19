import { branchUpstream, fetchBranch, githubActivity, githubProject, previewBranch, type GitHubSource } from "../tauri";
import { commitSubject } from "../git-writing";
import { changeTopic, type TopicSource } from "./github-topic";
import { shareable } from "./shareable";
import type { ChangeStatus } from "./change-review";
import type { OfficeKey } from "./i18n";

export type StepSource=Omit<GitHubSource,"head">&{head:string|null};
export interface Choice { file:string; staged:boolean }
export interface SaveRequest {source:StepSource; items:Choice[]; title:string}
export interface SavePlan {request:SaveRequest; author:string; committer:string; fingerprint:string}
export interface DeliveryTarget {source:GitHubSource; repository:string; transport:"https"|"ssh"; database:string}
export interface DeliveryPlan {
  target:DeliveryTarget; remote:{base:string;baseHead:string;head:string|null};
  next:"push"|"pull"|"fetch"|"diverged"|"current"|"createPull";
  commits:string[];files:string[];
}

const invoke=async <T>(cmd:string,args:Record<string,unknown>)=>(await import("@tauri-apps/api/core")).invoke<T>(cmd,args);

export function stepSource(workspace:string,status:ChangeStatus):StepSource|undefined{
  const history=status.history;
  if(!workspace||!history?.branch||status.truncated||status.paths.some(x=>x.conflict))return;
  return {workspace,branch:history.branch,head:history.commits[0]?.id??null};
}

export function choices(status:ChangeStatus,selected:ReadonlySet<string>,title:string){
  if(!selected.size||selected.size>12||status.truncated||status.paths.some(x=>x.conflict)||
    commitSubject(title)!==title||!shareable(title,72))return;
  const items=status.paths.filter(x=>selected.has(x.file)).map(({file,staged})=>({file,staged}));
  if(items.length===selected.size&&new Set(items.map(x=>x.file)).size===selected.size&&items.every(x=>shareable(x.file,400)))return items;
}

export const savePlan=(request:SaveRequest)=>invoke<SavePlan>("git_save_plan",{request});
export const saveSelected=(plan:SavePlan,english:boolean)=>invoke<string|null>("git_save_selection",{plan,english});
export const destination=(source:StepSource)=>invoke<DeliveryTarget>("git_delivery_target",{source});
export const deliveryPlan=(target:DeliveryTarget)=>invoke<DeliveryPlan>("git_delivery_plan",{target});
export const sendChanges=(plan:DeliveryPlan,typedBranch:string,english:boolean)=>invoke<boolean>("git_delivery_push",{plan,typedBranch,english});

function changed():never {throw Error("GIT_SELECTION_CHANGED");}

// 読み取り時点と同じ接続・履歴・行き先だけを、既存の取り込み確認へ渡す。
export async function downloadPlan(plan:DeliveryPlan,current:()=>boolean){
  const {workspace,branch,head}=plan.target.source;
  if(!current()||!["pull","fetch"].includes(plan.next)||!plan.remote.head)changed();
  const fresh=await destination(plan.target.source);
  if(JSON.stringify(fresh)!==JSON.stringify(plan.target)||!current())changed();
  const upstream=await branchUpstream(workspace,branch,head);
  if(upstream!=="origin/"+branch||!current())changed();
  const result=await fetchBranch(workspace,branch,head,upstream);
  if(result!==upstream||!current())changed();
  const check=await previewBranch(workspace,null);
  if(!current()||!check.update||check.branch!==branch||check.workspace!==workspace||check.head!==head||
     check.target!==upstream||check.commit!==plan.remote.head)changed();
  return check;
}

export function pullLink(repo:string,number:number,url:string) {
  return Number.isSafeInteger(number)&&number>0&&url.toLowerCase()==="https://github.com/"+repo.toLowerCase()+"/pull/"+number;
}

export async function pullStatus(plan:DeliveryPlan,current:()=>boolean) {
  const {source,repository}=plan.target;
  if(!current()||plan.next!=="createPull"||source.head!==plan.remote.head||source.branch===plan.remote.base)changed();
  const project=await githubProject(source);
  if(!current()||project.repo!==repository||project.searchBranch!==source.branch)changed();
  const page=await githubActivity(source,project,"pulls");
  if(!current()||page.limited)changed();
  const same=page.items.find(item=>item.base===plan.remote.base&&item.head===source.head&&pullLink(project.repo,item.number,item.url));
  if(!same&&page.items.some(item=>item.base===plan.remote.base))changed();
  return {source:{...source,project},existing:same?.url};
}

export function pullText(title:string,body:string){
  return shareable(title,200)&&title.trim()===title&&!/[\n\t\r]/.test(title)&&
    shareable(body,1200)&&!/\r|\t/.test(body);
}

export async function createPull(plan:DeliveryPlan,source:TopicSource,title:string,body:string,english:boolean) {
  if(!pullText(title,body)||source.head!==plan.remote.head||source.workspace!==plan.target.source.workspace||
    source.project.repo!==plan.target.repository||source.branch!==plan.target.source.branch||
    source.project.searchBranch!==source.branch||plan.next!=="createPull")changed();
  const result=await changeTopic(source,{action:"createPull",title,body,base:plan.remote.base,draft:true},null,english,Date.now()+85_000);
  if(!result.sent)return null;
  if(!result.number||!result.url||!pullLink(plan.target.repository,result.number,result.url))throw Error("GITHUB_UNCERTAIN");
  return result.url;
}

export function stepError(reason:unknown):OfficeKey{
  const code=String(reason);
  if(/GIT_SELECTION_AUTHOR/.test(code))return "gitStep.authorError";
  if(/GIT_SELECTION_PRIVATE|GIT_DELIVERY_REVIEW/.test(code))return "gitStep.private";
  if(/GIT_SELECTION_STAGED/.test(code))return "gitStep.stagedError";
  if(/UNCERTAIN/.test(code))return "gitStep.unknown";
  if(/GIT_DELIVERY_DESTINATION/.test(code))return "gitStep.noDestination";
  if(/GIT_DELIVERY_READ|BRANCH_FETCH|BRANCH_UPSTREAM/.test(code))return "gitStep.remoteError";
  if(/GITHUB_LOCAL_ONLY/.test(code))return "gitStep.unavailable";
  if(/GIT_SELECTION_CHANGED|BRANCH_CHANGED|GITHUB_CHANGED/.test(code))return "gitStep.changed";
  if(/GIT_SELECTION_BUSY|BRANCH_BUSY/.test(code))return "gitStep.busy";
  if(/GITHUB/.test(code))return "gitStep.github";
  return "gitStep.error";
}
