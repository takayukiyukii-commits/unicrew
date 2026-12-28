import { t } from "../i18n";
import { activePeer, composeMove, isTicket, readChanges, reviewMove, type DeviceMove, type ReviewedMove } from "./device-move";
import { bindHandoff, hideDevices, listPeers, ownerContext, ownerStatus, sendMove, showTransfer, type Grant, type LinkedPC, type MoveRequest } from "./owner-link";
import { ownerAccess, ownerTarget, type OwnerContext } from "./owner-view";

type Delivery="pending"|"received"|"refused"|"missing";
type Waiting={link:string;until:number;busy?:boolean;outcome?:Delivery};
type Incoming={offer:ReviewedMove;grant:Grant;scope:string;target:string;key:string;until:number};
type State={input?:Incoming;busy?:boolean;notice?:string;folder?:string;outgoing?:string;uncertain?:string;
  remind?:{target:string;boss?:string;host:string;peer:string};suggested?:string;proposal?:string};
let state:State={};
const watchers=new Set<()=>void>();
const decisions=new Map<string,{at:number;status:Delivery}>();
const waiting=new Map<string,Waiting>();
export function watchTransfer(fn:()=>void){watchers.add(fn);return ()=>{watchers.delete(fn)}}
export function transferState(){return state}
function set(values:Partial<State>){state={...state,...values};for(const fn of watchers)fn()}
export function clearMoveNotice(){set({notice:undefined,folder:undefined})}
export function proposeDevice(id:string,peer=""){
  if(!ownerStatus().profile||ownerContext()?.office.id!==id)return false;
  set({proposal:id,suggested:peer,remind:undefined});
  showTransfer();
  return true;
}
export function stopReminder(){set({remind:undefined,suggested:undefined,proposal:undefined})}
const latest=(c:OwnerContext)=>[...c.run.log].reverse().find(m=>m.kind==="boss")?.id;
export function afterReply(peer:LinkedPC){
  const c=ownerContext(),host=ownerStatus().profile?.host;
  if(!host||!c?.run.busy||!activePeer(peer))return;
  set({remind:{target:ownerTarget(c.office),boss:latest(c),host,peer:peer.id}});
}
export function checkReminder(){
  const {remind}=state;
  if(!remind)return;
  const c=ownerContext();
  if(!c||ownerTarget(c.office)!==remind.target||ownerStatus().profile?.host!==remind.host||latest(c)!==remind.boss){
    stopReminder();return;
  }
  if(c.move?.ready)proposeDevice(c.office.id,remind.peer);
}

const samePeer=(a:LinkedPC,b:LinkedPC)=>activePeer(a)&&a.link===b.link&&a.id===b.id&&a.label===b.label;
const currently=(job:Incoming)=>{
  const c=ownerContext(),user=ownerStatus();
  return job.until>Date.now()&&!!c&&job.target===ownerTarget(c.office)&&user.share?.id===job.scope&&
    user.share.access===ownerAccess(c.office)&&
    !!user.profile?.grants.some(g=>g.id===job.grant.id&&g.access==="transfer"&&g.key===job.grant.key&&g.state==="active");
};
function decide(job:Incoming,status:Delivery){
  decisions.set(job.key,{at:Date.now(),status});
  if(state.input===job)set({input:undefined});
}

async function incoming(message:MoveRequest,context:OwnerContext,grant:Grant):Promise<{status:Delivery}>{
  if(grant.access!=="transfer"||!isTicket(message.receipt))return {status:"refused"};
  const key=grant.id+"."+message.receipt;
  const prior=decisions.get(key);
  if(prior)return {status:prior.status};
  if(state.input?.key===key)return {status:"pending"};
  if(message.action==="receipt")return {status:"missing"};
  const scope=ownerStatus().share?.id;
  if(!scope||state.input||state.busy||state.outgoing||!context.move?.ready||context.office.worktree)return {status:"refused"};
  const offer=await reviewMove(message);
  if(!offer||state.input||state.busy||!isFinite(Date.parse(grant.expires)))return {status:"refused"};
  const job:Incoming={grant,scope,key,offer,target:ownerTarget(context.office),until:Math.min(Date.now()+180000,Date.parse(grant.expires))};
  if(!currently(job))return {status:"refused"};
  set({input:job,notice:undefined,folder:undefined});
  showTransfer();
  return {status:"pending"};
}
export function refuseMove(){
  if(state.input&&!state.busy)decide(state.input,"refused");
}
export async function acceptMove(expected:ReviewedMove){
  const job=state.input,ctx=ownerContext();
  if(!job||job.offer!==expected||state.busy||!ctx?.move?.ready)return false;
  const valid=()=>state.input===job&&currently(job);
  set({busy:true});
  try{
    if(!valid())throw new Error("TRANSFER_CHANGED");
    const result=await ctx.move.accept(job.offer,job.grant.id,job.scope,valid);
    decide(job,result.saved?"received":"refused");
    set({notice:t(result.saved?"devices.saved":"devices.notSaved"),folder:result.folder});
    return result.saved;
  }catch(error){
    console.warn("移動する会話を受け取れませんでした",error instanceof Error?error.name:"transfer");
    decide(job,"refused");
    set({notice:t("devices.notSaved")});
    return false;
  }finally{set({busy:false})}
}

function finish(receipt:string,result:Delivery) {
  const item=waiting.get(receipt);
  if(!item)return;
  item.outcome=result;
  if(result==="pending")return;
  if(result==="missing"){set({uncertain:receipt});return}
  const c=ownerContext();
  if(!c||!c.move||c.run.deviceMove?.receipt!==receipt)return;
  if(c.move.settle(receipt,result==="received")){
    waiting.delete(receipt);
    set({outgoing:undefined,uncertain:undefined,notice:t(result==="received"?"devices.received":"devices.refused")});
    if(result==="refused")showTransfer();
  }
}

export async function checkDelivery(receipt:string){
  const item=waiting.get(receipt);
  if(!item||item.busy)return;
  if(item.outcome&&item.outcome!=="pending"&&item.outcome!=="missing"){finish(receipt,item.outcome);return}
  if(Date.now()>item.until){finish(receipt,"missing");return}
  item.busy=true;
  try{
    const res=await sendMove(item.link,{action:"receipt",receipt});
    finish(receipt,res.status);
  }catch(error){
    console.warn("相手のPCに受け取りを確認できませんでした",error instanceof Error?error.name:"connection");
    finish(receipt,"missing");
  }finally{item.busy=false}
}

export function releaseUnknown(receipt:string) {
  const c=ownerContext(),item=waiting.get(receipt);
  if((item&&(item.busy||item.outcome!=="missing"))||!c?.move?.settle(receipt,false))return false;
  waiting.delete(receipt);
  set({outgoing:undefined,uncertain:undefined});
  return true;
}

export async function deliver(peer:LinkedPC,review:ReviewedMove,access:string) {
  if(state.busy||state.input||state.outgoing||!activePeer(peer)||!peer.link)return false;
  const host=ownerStatus().profile?.host;
  const before=ownerContext();
  if(!host||!before?.move?.ready||!access||ownerAccess(before.office)!==access)return false;
  const {transfer}=review;
  const {receipt,summary,patch}=transfer;
  const marker:DeviceMove={receipt,peer:peer.label,at:Date.now(),state:"pending"};
  set({busy:true,notice:undefined,folder:undefined});
  let held=false,sent=false;
  const valid=()=>{
    const c=ownerContext();
    return c&&c.office===before.office&&ownerStatus().profile?.host===host&&ownerAccess(c.office)===access&&
      ownerStatus().peers?.some(p=>samePeer(p,peer))?c:undefined;
  };
  try{
    if(!(await listPeers()).some(p=>samePeer(p,peer)))return false;
    const c=valid();
    if(!c?.move?.ready||c.run!==before.run)return false;
    const git=patch?await readChanges(c.office):undefined;
    const updated=await composeMove(c.office,c.run,host,summary,git,receipt);
    if(!updated||JSON.stringify(updated.transfer)!==JSON.stringify(transfer)||valid()?.run!==c.run)return false;
    held=await c.move.hold(marker);
    if(!held)return false;
    waiting.set(receipt,{link:peer.link,until:Math.min(Date.parse(peer.expires!),Date.now()+210000),busy:true});
    set({outgoing:receipt,remind:undefined,suggested:undefined,proposal:undefined});
    if(patch&&JSON.stringify(await readChanges(c.office))!==JSON.stringify(git))return false;
    if(valid()?.run.deviceMove?.receipt!==receipt)return false;
    sent=true;
    hideDevices();
    const answer=await sendMove(peer.link,transfer);
    finish(receipt,answer.status);
    return true;
  }catch(error){
    console.warn("会話の移動を確認できませんでした",error instanceof Error?error.name:"move");
    if(sent)finish(receipt,"missing");
    return sent;
  }finally{
    const item=waiting.get(receipt);
    if(item)item.busy=false;
    if(held&&!sent)finish(receipt,"refused");
    set({busy:false});
  }
}

export function maintainTransfers(){
  const unbind=bindHandoff(incoming);
  const id=window.setInterval(()=>{
    checkReminder();
    if(state.proposal&&state.proposal!==ownerContext()?.office.id)stopReminder();
    for(const [key,item] of decisions)if(item.at<Date.now()-1800000)decisions.delete(key);
    if(state.input&&!state.busy&&!currently(state.input)){
      decide(state.input,"refused");set({notice:t("devices.moveExpired")})
    }
    const receipt=ownerContext()?.run.deviceMove?.receipt;
    const job=receipt&&waiting.get(receipt);
    if(receipt&&job&&job.outcome!=="missing")void checkDelivery(receipt);
  },3500);
  return ()=>{unbind();window.clearInterval(id)}
}
