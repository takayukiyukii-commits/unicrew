import { containsManual } from "./shareable";
import { t } from "../i18n";
import { emptyRun, leadOf } from "./engine";
import { importChat, type ImportedChat, type ImportedLine } from "./imported-chat";
import type { ContentMove, LinkedPC } from "./owner-link";
import { moveTitle, ownerTarget, publicText, safePath } from "./owner-view";
import { canSeparate } from "./projects";
import type { Office, OfficeRun } from "./types";
import { activeProjectJobs } from "../project-jobs";
import { storedRoutineRecords } from "../routines";
import { finished, readWorkflows } from "../workflow";
import { isTicket, type DeviceMove } from "./device-receipt";

export type GitTransfer={repository:string;base:string;patch:string};
export type SeparateWork={workspace:string;path:string;branch:string;start:string;sourceBranch?:string|null};
export { isTicket } from "./device-receipt";
export type { DeviceMove } from "./device-receipt";
export type ReviewedMove={transfer:ContentMove;chat:ImportedChat;omitted:number};
export interface MoveControl {
  ready:boolean;
  hold:(move:DeviceMove)=>Promise<boolean>;
  settle:(receipt:string,received:boolean)=>boolean;
  accept:(input:ReviewedMove,grant:string,scope:string,valid:()=>boolean)=>Promise<{saved:boolean;folder?:string}>;
}
const size=(s:string)=>new TextEncoder().encode(s).length;
const words=(s:unknown,n:number):s is string=>publicText(s,n)&&s===s.trim();

export function mayTransfer(office:Office,run:OfficeRun){
  return run.officeId===office.id&&!!ownerTarget(office)&&!office.legacy&&!run.deviceMove&&!run.limitWait&&
    !run.reports.length&&!run.interruption&&canSeparate(run)&&
    !["running","waiting"].includes(run.routineResults?.[0]?.state??"");
}

export function noRelatedJobs(id:string){
  try{
    const tasks=storedRoutineRecords();
    return Array.isArray(tasks)&&tasks.every(v=>v&&typeof v.enabled==="boolean"&&
      (!v.enabled||(typeof v.target?.id==="string"&&v.target.id!==id)))&&
      !readWorkflows().some(w=>!finished(w)&&w.target.id===id)&&!activeProjectJobs().some(job=>job.target.id===id);
  }catch(error){
    console.warn("別の端末に移す前に予定と作業を確認できませんでした",error instanceof Error?error.name:"check")
    return false
  }
}

export function activePeer(p:LinkedPC){
  return p.available&&p.state==="active"&&isTicket(p.link)&&isTicket(p.id)&&words(p.label,40)&&
    !!p.expires&&Date.parse(p.expires)>Date.now();
}

export function visibleLayers(input:GitTransfer) {
  if(!input.patch)return input.repository===""&&input.base===""?[]:null;
  if(!words(input.repository,512)||/[@?\s]/.test(input.repository)||!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.base)||
    size(input.patch)>160*1024)return null;
  try {
    const object=JSON.parse(input.patch);
    if(!object||typeof object!=="object"||Object.keys(object).sort().join()!=="combined,staged")return null;
    const {staged,combined}=object;
    if(typeof combined!=="string"||typeof staged!=="string"||(!combined&&(!staged||staged==="same")))return null;
    const layers=[staged==="same"?combined:staged,combined];
    for(const patch of layers){
      if(!patch)continue;
      // ハッシュの行だけを検査から外す。追加行も取り除いた行も同じ基準で確かめる。
      const plain=patch.replace(/^index (?:[0-9a-f]{40}|[0-9a-f]{64})\.\.(?:[0-9a-f]{40}|[0-9a-f]{64})(?: 100(?:644|755))?$/gm,"");
      if(!plain.startsWith("diff --git ")||!publicText(plain,160*1024))return null;
      for(const row of plain.split("\n")){
        if(!/^(?:\+\+\+ b\/|--- a\/)/.test(row))continue;
        const path=row.slice(6).trimEnd();
        if(!safePath(path))return null;
      }
    }
    return layers;
  } catch {return null}
}

export function publicHistory(office:Office,run:OfficeRun) {
  const lines:ImportedLine[]=[];
  let omitted=0;
  // もとの発言は書き換えない。添付・道具・個別の相談・設定・権限の記録は送らない。
  for(const item of run.importedChat?.messages??[]){
    if(item.privateQuote||!item.createdAt||!publicText(item.text,32000)||containsManual(office,item.text)){omitted++;continue}
    lines.push({role:item.role,text:item.text,createdAt:item.createdAt});
  }
  for(const item of run.log){
    if(item.kind==="system"||item.workOnly)continue;
    if(item.privateQuote||item.stopped||item.manualAttachment||item.publication||!publicText(item.text,32000)||containsManual(office,item.text)||
        !Number.isSafeInteger(item.at)||item.at<0||item.at>8.64e15){omitted++;continue}
    lines.push({role:item.kind==="boss"?"user":"assistant",text:item.text,createdAt:new Date(item.at).toISOString()});
  }
  let bytes=0,count=0;
  for(const line of [...lines].reverse()){
    bytes+=size(JSON.stringify(line))+1;
    if(bytes>188*1024||count>=2000)break;
    count++;
  }
  return {messages:lines.slice(lines.length-count),omitted:omitted+lines.length-count};
}

export async function reviewMove(transfer:ContentMove):Promise<ReviewedMove|null>{
  const {receipt,title,summary,history}=transfer;
  if(!isTicket(receipt)||!words(title,80)||/[\r\n\t]/.test(title)||!words(summary,4000)||
      typeof history!=="string"||size(history)>192*1024||!visibleLayers(transfer))return null;
  const chat=await importChat(history);
  if(!chat||chat.messages.some(row=>!publicText(row.text,32000)))return null;
  const raw=JSON.parse(history);
  if(!isTicket(raw.source.environmentId)||raw.source.handoffId!==receipt||!words(raw.source.threadId,128))return null;
  // 内部の指示を紛れ込ませる余分な項目は受け付けない。
  const expected=JSON.stringify({source:{environmentId:raw.source.environmentId,threadId:raw.source.threadId,handoffId:receipt},messages:chat.messages});
  if(expected!==history)return null;
  return {transfer,chat,omitted:0};
}

export async function composeMove(office:Office,run:OfficeRun,host:string,summary:string,git?:GitTransfer,receipt:string=crypto.randomUUID()){
  if(!mayTransfer(office,run)||!isTicket(host))return null;
  // 送る題は本人が付けた題を先に（無ければ前からの題）。受け取り側でも本人の題として残す
  const title=moveTitle(office);
  if(containsManual(office,office.name)||containsManual(office,title)||containsManual(office,summary))return null;
  if(git){
    const layers=visibleLayers(git);
    if(!layers||containsManual(office,git.repository)||layers.some(patch=>containsManual(office,patch.replace(/^[ +-]/gm,""))))return null;
  }
  const {messages,omitted}=publicHistory(office,run);
  const transfer:ContentMove={action:"transfer",receipt,title,summary:summary.trim(),
    history:JSON.stringify({source:{environmentId:host,threadId:office.id,handoffId:receipt},messages}),
    repository:git?.repository??"",base:git?.base??"",patch:git?.patch??""};
  const result=await reviewMove(transfer);
  return result?{...result,omitted}:null;
}

export async function readChanges(office:Office){
  if(!office.workspace)throw new Error("TRANSFER_REPOSITORY");
  const {invoke}=await import("@tauri-apps/api/core");
  const result=await invoke<GitTransfer>("preview_device_changes",{workspace:office.workspace});
  if(!result.patch)return;
  if(!visibleLayers(result))throw new Error("TRANSFER_UNSUPPORTED");
  return result;
}

export async function applyTransferredChanges(office:Office,input:ContentMove,grant:string,scope:string){
  const {repository,base,patch,receipt}=input;
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<{tree:SeparateWork;applied:boolean}>("receive_device_changes",{
    workspace:office.workspace,receipt,grant,scope,package:{repository,base,patch}});
}

// 新しい会話は受け手の担当で都度確認に戻す。自動でAIに依頼したり、遠隔の指示や権限を取り込んだりしない。
export function receivedOffice(current:Office,offer:ReviewedMove,work?:SeparateWork,now=Date.now()) {
  const lead=leadOf(current);
  if(!lead||!current.workspace||!!offer.transfer.patch!==!!work||work&&work.start!==offer.transfer.base)return;
  const id=offer.transfer.receipt.replaceAll("-","").slice(0,24);
  const office:Office={
    id,createdAt:now,updatedAt:now,name:offer.transfer.title,
    ...(offer.transfer.title.trim()?{userTitle:offer.transfer.title}:{}),workspace:work?.workspace??current.workspace,
    theme:current.theme,tagline:"",staff:[{...lead,manual:"",deptId:null,taskKind:undefined}],
    departments:[],autoLevel:"ask",autoMode:false,importedKey:offer.chat.key,
    ...(work?{worktree:{root:work.path,branch:work.branch,source:current.workspace},
      worktreeStart:{sourceBranch:work.sourceBranch??null,start:work.start}}:
      current.localBranch?{localBranch:{...current.localBranch}}:{}),
  };
  const run=emptyRun(office);
  run.importedChat=offer.chat;
  run.log.push({id:"from."+id,staffId:null,at:now,kind:"system",text:t("devices.arrived")+"\n"+offer.transfer.summary,
    handoffDraft:offer.transfer.summary});
  return {office,run};
}
