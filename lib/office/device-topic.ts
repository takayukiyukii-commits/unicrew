// 話題の名前と番号だけを両方のPCで確認する。会話や設定、フォルダ名は相手に渡さない。
import { askUser } from "../ask-user";
import { t } from "../i18n";
import { arrangement, keepReceipt, revise, tagKey, validTopic, type Revision } from "./conversation-list";
import { activePeer, isTicket } from "./device-move";
import { bindTopic, checkTopic, listPeers, onOwnerChange, ownerContext, ownerStatus, pairedHere,
  sendTopic, showTransfer, type Grant, type LinkedPC, type TopicReply, type TopicRequest } from "./owner-link";
import { ownerAccess, ownerTarget, publicText, type OwnerContext } from "./owner-view";
import { containsManual } from "./shareable";
import { loadOffices } from "./store";
import { linkTopicHere } from "./topic-group";

type Local={host:string;target:string;access:string;chat:string;before:Revision};
type Choice=Local & {group:string;name:string;pc:string;receipt:string;until:number};
type Incoming=Choice & {grant:string;scope:string;key:string};
export type Outgoing=Choice & {peer:LinkedPC};
type Notice="done"|"declined"|"changed"|"unknown"|"expired";
type State={incoming?:Incoming;sent?:Outgoing;proposal?:Outgoing;notice?:Notice;busy?:boolean;uncertain?:boolean};
const seen=new Map<string,{status:TopicReply["status"];until:number}>();
const watchers=new Set<()=>void>();
let state:State={};
function set(values:Partial<State>){state={...state,...values};for(const fn of watchers)fn()}
export function topics(){return state}
export function watchTopics(fn:()=>void){watchers.add(fn);return ()=>{watchers.delete(fn)}}

function local(ctx=ownerContext()):Local|undefined{
  const {profile,source}=ownerStatus();
  if(!ctx||!profile||!isTicket(profile.host)||profile.limits?.remote!=="control"||
    !pairedHere(ctx.office.id)||ctx.run.deviceMove||source?.title!==ctx.office.name)return;
  const {office}=ctx;
  const target=ownerTarget(office),access=ownerAccess(office),before=arrangement(office);
  if(!target||!access||before.failed||target!==source.target)return;
  return {host:profile.host,target,access,chat:office.name,before};
}
const peerMatches=(p:LinkedPC,peer:LinkedPC)=>activePeer(p)&&p.link===peer.link&&p.id===peer.id&&p.label===peer.label;
function applicable(c:Choice){
  const ctx=ownerContext(),now=local(ctx);
  if(!ctx||!now||now.host!==c.host||now.target!==c.target||now.chat!==c.chat||now.access!==c.access||
      now.before.key!==c.before.key||now.before.raw!==c.before.raw||!isTicket(c.group)||!isTicket(c.receipt)||
      c.receipt===c.group||!(c.until>Date.now())||!publicText(c.pc,40)||!publicText(c.name,32)||
      !validTopic(c.name)||containsManual(ctx.office,c.name))return;
  for(const office of loadOffices()){
    const r=arrangement(office);
    if(r.value.group?.id===c.group&&tagKey(r.value.topic??"")!==tagKey(c.name))return;
  }
  return linkTopicHere(now.before.value,c.name,c.group,c.pc);
}
function commit(c:Choice) {
  const value=applicable(c);
  if(!value)return false;
  const after=revise(c.before,value);
  if(!after)return false;
  keepReceipt({changes:[{before:c.before,after}],unfolded:[]});
  return true;
}
function validGrant(c:Incoming){
  const {profile,share}=ownerStatus();
  return share?.id===c.scope&&share.target===c.target&&share.access===c.access&&
    profile?.grants.some(g=>g.id===c.grant&&g.name===c.pc&&g.access==="transfer"&&g.state==="active"&&
      Date.parse(g.expires)>Date.now())&&!!applicable(c);
}
function answer(c:Incoming,status:"received"|"refused",notice:Notice){
  seen.set(c.key,{status,until:Date.now()+1800000});
  if(state.incoming===c)set({incoming:undefined,notice});
}
function expire(){
  const {incoming,sent,proposal}=state;
  for(const [key,prior] of seen)if(prior.until<=Date.now())seen.delete(key);
  if(state.busy)return;
  if(incoming&&!validGrant(incoming))answer(incoming,"refused","expired");
  if(sent&&!applicable(sent))set({sent:undefined,notice:"expired",uncertain:false});
  if(proposal&&!applicable(proposal))set({proposal:undefined});
}
const no:TopicReply={status:"refused"};
async function receive(msg:TopicRequest,ctx:OwnerContext,grant:Grant):Promise<TopicReply>{
  if(grant.access!=="transfer"||grant.state!=="active"||!isTicket(msg.receipt)||!isTicket(grant.id))return no;
  expire();
  const key=grant.id+"."+msg.receipt;
  const prior=seen.get(key);
  if(prior)return {status:prior.status};
  if(state.incoming?.key===key)return {status:"pending"};
  if(msg.action==="topicState")return {status:"missing"};
  const base=local(ctx),scope=ownerStatus().share?.id;
  if(!base||!isTicket(scope)||state.incoming||state.sent||state.busy||seen.size>=128)return no;
  const incoming={...base,grant:grant.id,scope,key,name:msg.name,group:msg.group,pc:grant.name,
    receipt:msg.receipt,until:Math.min(Date.now()+180000,Date.parse(grant.expires))};
  if(!validGrant(incoming))return no;
  set({incoming,proposal:undefined,notice:undefined});
  showTransfer();
  return {status:"pending"};
}
export function maintainTopics(){
  const off=bindTopic(receive),watch=onOwnerChange(expire);
  const id=window.setInterval(expire,3000);
  return ()=>{off();watch();window.clearInterval(id)};
}

export function prepareTopic(peer:LinkedPC,name:string,group?:string):Outgoing|undefined{
  const base=local();
  if(!base||!activePeer(peer)||!peer.expires||state.busy||state.incoming||state.sent)return;
  const saved=base.before.value.group?.id;
  if(group!==undefined&&group!==saved)return;
  const draft={...base,peer,name,group:saved??crypto.randomUUID(),receipt:crypto.randomUUID(),pc:peer.label,
    until:Math.min(Date.now()+180000,Date.parse(peer.expires))};
  if(applicable(draft))return draft;
}
export function proposeTopic(p:Outgoing){
  if(state.busy||state.incoming||state.sent||!activePeer(p.peer)||!applicable(p))return false;
  set({proposal:p,notice:undefined});
  showTransfer();
  return true;
}
export function dismissTopic(){
  if(!state.busy)set({proposal:undefined,notice:undefined});
}
export function declineTopic(){
  if(!state.busy&&state.incoming)answer(state.incoming,"refused","declined");
}
function confirmTopic(c:Choice,sending:boolean){
  return askUser(t(sending?"deviceTopic.askSend":"deviceTopic.askAdd",
    {name:c.name,id:c.group.slice(0,8),pc:c.pc,chat:c.chat}));
}
function usable(c:Choice){
  return ownerStatus().open&&!ownerStatus().busy&&!!applicable(c);
}
export async function acceptTopic(c:Incoming){
  if(state.busy||state.incoming!==c)return;
  set({busy:true});
  try{
    if(!await confirmTopic(c,false))return;
    if(validGrant(c)&&usable(c)&&await checkTopic(c.grant,c.scope)&&state.incoming===c&&
      validGrant(c)&&usable(c)&&commit(c))answer(c,"received","done");
    else answer(c,"refused","changed");
  }catch(error){
    console.warn("話題の参加を確認できませんでした",error instanceof Error?error.name:"topic");
    answer(c,"refused","changed");
  }finally{set({busy:false});expire()}
}

// 相手の確認が終わるまでは、送り元も書き換えない。返事を受け取れなかったら番号で照会する。
async function exchange(p:Outgoing,check:boolean){
  if(state.busy||state.incoming||(check?state.sent!==p:!!state.sent))return;
  let attempted=false;
  set({busy:true,notice:undefined});
  try{
    if(!check&&!await confirmTopic(p,true))return;
    if(!usable(p)||!p.peer.link||!(await listPeers()).some(v=>peerMatches(v,p.peer))||!usable(p)){
      set({notice:"changed",proposal:undefined,sent:undefined});
      return;
    }
    set({sent:p,proposal:undefined,uncertain:false});
    attempted=true;
    const {status}=await sendTopic(p.peer.link,check?{action:"topicState",receipt:p.receipt}:
      {action:"topic",name:p.name,group:p.group,receipt:p.receipt});
    if(status==="pending")return;
    if(status==="refused"){set({sent:undefined,notice:"declined"});return}
    if(status==="received"&&usable(p)&&commit(p))set({sent:undefined,notice:"done"});
    else set({uncertain:true});
  }catch(error){
    console.warn("別のPCの話題を確認できませんでした",error instanceof Error?error.name:"topic");
    if(attempted||check)set({uncertain:true});
    else set({notice:"changed"});
  }finally{set({busy:false});expire()}
}
export function sendGroup(c:Outgoing){return exchange(c,false)}
export function checkGroup(c:Outgoing){return exchange(c,true)}
