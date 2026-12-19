// 照合番号は接続の見分けにだけ使う。外部アプリに渡すものはこの画面の確認ごとに組み直す。
import { newOffice, visible } from "./paired-job";
import { workflowTeam } from "../workflow-schedule";
import { autoLevelOf, canTakeInstruction, leadOf } from "./engine";
import { staffChoice } from "./model-options";
import { ownerAccess, ownerTarget, type OwnerContext } from "./owner-view";
import type { Office } from "./types";

export interface OutsideGrant {
  target: string;
  access: string;
  control: boolean;
  officeId: string;
}
export interface ExternalRequest {
  kind: "conversation_tool";
  action: string;
  session_id: string;
  request_id: string;
  arguments: Record<string, unknown>;
  expires_at: number;
}
type Details = {
  action:string;
  output:string;
  body?:string;
  launch?:Office;
  mark:string;
};
export function outsideGrant(context:OwnerContext|undefined,control:boolean):OutsideGrant|undefined {
  if(!context || context.run.deviceMove || context.office.id!==context.run.officeId || context.office.legacy)return;
  const {office}=context;
  const target=ownerTarget(office), access=ownerAccess(office);
  if(!target||!access|| (control&&autoLevelOf(office)!=="ask"))return;
  return {officeId:office.id,target,access,control};
}
export function boundTo(grant:OutsideGrant,context:OwnerContext|undefined):context is OwnerContext {
  const current=outsideGrant(context,grant.control);
  return !!current&&grant.officeId===current.officeId&&grant.target===current.target&&grant.access===current.access;
}
function recent(context:OwnerContext) {
  const {office,run}=context;
  const rows:{role:string;text:string}[]=[];
  const lead=leadOf(office);
  for(const row of run.log.slice(-30).reverse()){
    if(rows.length>=4)break;
    if(row.privateQuote||row.workOnly||row.stopped||row.steering||row.manualAttachment||row.handoffDraft||row.rewindDraft||
        row.forkHistory||row.publication||row.mergedReply||!visible(row.text,office,1000))continue;
    if(row.kind==="boss"&&row.instruction===true)rows.push({role:"user",text:row.text});
    if(row.kind==="lead"&&row.staffId===lead?.id)rows.push({role:"assistant",text:row.text});
  }
  return rows.reverse();
}
export function outsideStatus(context:OwnerContext) {
  const run=context.run;
  if(run.approval || run.permissions.length>0 || run.log.some(line=>line.kind==="question"&&!line.answered))return "waiting";
  return run.busy?"working":"idle";
}
export function outsideReview(context:OwnerContext,grant:OutsideGrant,call:ExternalRequest,newId:string,existing?:Office):Details|undefined {
  if(!boundTo(grant,context)||!context.available)return;
  const {office,run}=context;
  const lead=leadOf(office);
  if(!lead || !call.arguments || typeof call.arguments!=="object" || Array.isArray(call.arguments))return;
  const args=call.arguments, action=call.action;
  const keys=Object.keys(args).sort().join(",");
  const status=outsideStatus(context);
  const title=visible(office.name,office,90)?office.name:undefined;
  const thread={threadId:"current",projectId:"current",title,status};
  const info=staffChoice(lead);
  const model=info?.model && visible(info.model,office,150)?info.model:undefined;
  let value:object, body:string|undefined, launch:Office|undefined;
  if(action==="project_list"&&keys==="")value={projects:[{projectId:"current"}]};
  else if(action==="thread_list"&&keys==="projectId"&&args.projectId==="current")value={threads:[thread]};
  else if(action==="thread_launch"&&grant.control&&keys==="projectId,text"&&args.projectId==="current"){
    if(!visible(args.text,office,4000)||/^\s*\//.test(args.text)||!context.launch||!/^[a-f0-9]{24}$/.test(newId))return;
    launch=newOffice(context,newId,existing);
    if(!launch||!ownerAccess(launch)||!ownerTarget(launch))return;
    body=args.text.trim();
    value={started:true,shared:false};
  }else if(args.threadId==="current"&&keys==="text,threadId"&&action==="thread_send"&&grant.control){
    if(status!=="idle"||run.pending?.length||run.pausedRequests?.length||!canTakeInstruction(run,office)||
        !visible(args.text,office,4000)||/^\s*\//.test(args.text))return;
    body=args.text.trim();
    value={accepted:true};
  }else if(args.threadId==="current"&&keys==="threadId"){
    if(action==="thread_read")value={...thread,messages:recent(context)};
    else if(action==="thread_configure")value={threadId:"current",provider:lead.provider,model,permission:autoLevelOf(office)};
    else if(action==="thread_wait")value={threadId:"current",status};
    else if(action==="thread_interrupt"&&grant.control&&status==="working")value={requested:true};
    else return;
  }else return;
  const output=JSON.stringify(value,null,2);
  if(new TextEncoder().encode(output).length>16384)return;
  const mark=JSON.stringify([action,body,output,office.name,status,run.usage.startedAt,run.log.at(-1)?.id,
    launch?.id,launch?.name,launch&&ownerTarget(launch),launch&&ownerAccess(launch),launch&&workflowTeam(launch,"subscription")]);
  return {action,output,body,mark,launch};
}
export function deliverOutside(context:OwnerContext,grant:OutsideGrant,call:ExternalRequest,review:Details,now:number) {
  if(call.expires_at<=now)return false;
  const current=outsideReview(context,grant,call,review.launch?.id??"",review.launch);
  if(!current||review.mark!==current.mark)return false;
  if(current.launch&&current.body){
    return context.launch?.(context.office,[{office:current.launch,text:current.body,notify:true}])?.[0]===true;
  }
  if(current.action==="thread_send"&&current.body)return context.dispatch({t:"boss",at:now,text:current.body});
  if(current.action==="thread_interrupt")return context.dispatch({t:"stop",at:now});
  return true;
}
