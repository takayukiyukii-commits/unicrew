// 相手には、この掲示板で人が確かめた文だけを見せる。会話ログへの追加やAIへの入力経路は作らない。
import { askUser } from "../ask-user";
import { t } from "../i18n";
import { isTicket } from "./device-receipt";
import { bindBoard, checkGuest, guestCancel, guestOpen, onOwnerChange, ownerContext, ownerStatus,
  showTransfer, type BoardRequest, type Grant } from "./owner-link";
import { ownerAccess,ownerTarget,publicText } from "./owner-view";
import { containsManual } from "./shareable";

type Invitation={scope:string;url:string;code:string;expires:number};
type Line={id:string;role:"host"|"guest";text:string};
type Comment={receipt:string;text:string;expires:number};
type Board={scope:string;id:string;name:string;lines:Line[];pending?:Comment;declined?:string};
type State={invitation?:Invitation;board?:Board;busy?:boolean;problem?:string};
const watchers=new Set<()=>void>();
const received=new Set<string>();
let state:State={};
function set(values:Partial<State>){state={...state,...values};for(const fn of watchers)fn()}
export function watchBoard(fn:()=>void){watchers.add(fn);return ()=>{watchers.delete(fn)}}
export function boardState(){return state}

function room(){
  const {profile,share}=ownerStatus(),ctx=ownerContext();
  if(!ctx||!share||!profile||ctx.run.deviceMove||profile.phase!=="live"||!isTicket(share.id)||!isTicket(profile.host)||
    !profile.limits?.outside||profile.limits.remote!=="control"||!share.access||share.access!==ownerAccess(ctx.office)||
    share.target!==ownerTarget(ctx.office))return;
  const guest=profile.grants.find(g=>g.access==="guest"&&Date.parse(g.expires)>Date.now());
  return {scope:share.id,host:profile.host,guest,office:ctx.office};
}
function same(b:Board){
  const r=room();
  return r?.scope===b.scope&&r.guest?.state==="active"&&b.id===r.guest.id&&b.name===r.guest.name;
}
function valid(text:unknown,limit:number){
  const c=ownerContext();
  return !!c&&publicText(text,limit)&&!!text.trim()&&!containsManual(c.office,text);
}
function expire(){
  const {invitation,board}=state;
  if(!board&&!invitation)return;
  const now=room();
  if(invitation&&(!now||now.scope!==invitation.scope||invitation.expires<=Date.now()||now.guest))
    set({invitation:undefined,problem:undefined});
  if(board&&!same(board)){
    received.clear();
    set({board:undefined,problem:undefined});
  }else if(board?.pending&&board.pending.expires<=Date.now())
    set({board:{...board,declined:board.pending.receipt,pending:undefined}});
}
function receive(request:BoardRequest,grant:Grant,scope:string){
  expire();
  const now=room();
  if(!now||now.scope!==scope||now.guest?.id!==grant.id||grant.access!=="guest"||grant.state!=="active"||
    now.guest.state!=="active"||!isTicket(grant.id))return {ok:false};
  const b=state.board??{id:grant.id,scope,name:grant.name,lines:[]};
  if(!same(b))return {ok:false};
  if(request.action==="board")return {ok:true,lines:b.lines,waiting:b.pending?.receipt,declined:b.declined};
  // 受付結果からPC側の個別指示を推測できないよう、手元の情報との照合は本人が表示を承認するときだけ。
  if(!isTicket(request.receipt)||!publicText(request.text,1000))return {ok:false};
  if(received.has(request.receipt))return {ok:true,duplicate:true};
  if(b.pending||state.busy||received.size>=64)return {ok:false};
  received.add(request.receipt);
  set({board:{...b,pending:{receipt:request.receipt,text:request.text,expires:Date.now()+90000}},problem:undefined});
  showTransfer();
  return {ok:true};
}
export function maintainBoard(){
  const off=bindBoard(receive),watch=onOwnerChange(expire);
  const timer=window.setInterval(expire,2000);
  return ()=>{off();watch();window.clearInterval(timer)};
}
function failed(error:unknown){
  console.warn("招待の操作を確認できませんでした",error instanceof Error?error.name:"board");
  set({problem:"guest.changed"});
}
export async function inviteGuest(){
  const now=room();
  if(!now||now.guest||state.invitation||state.busy||ownerStatus().busy)return;
  set({busy:true,problem:undefined});
  try{
    if(!await askUser(t("guest.confirmOpen")))return;
    if(!ownerStatus().open||room()?.scope!==now.scope||room()?.guest)throw Error("CHANGED");
    const response=await guestOpen();
    const expires=Date.parse(response.expires);
    if(room()?.scope!==now.scope||!/^\d{8}$/.test(response.code)||!(expires>Date.now()))throw Error("CHANGED");
    set({invitation:{scope:now.scope,url:"https://hub.uni-core.jp/connect/unicrew?guest="+now.host,code:response.code,expires}});
  }catch(error){failed(error)}finally{set({busy:false});expire()}
}
export async function cancelGuest(){
  if(!state.invitation||state.busy)return;
  set({busy:true,problem:undefined});
  try{
    if(!await guestCancel())throw Error("UNKNOWN");
    set({invitation:undefined});
  }catch(error){failed(error)}finally{set({busy:false});expire()}
}
export function latestReport(){
  const run=ownerContext()?.run;
  if(!run||run.busy)return;
  const row=run.log.findLast(entry=>entry.kind==="lead"&&!entry.workOnly&&!entry.publication&&
    !entry.stopped&&!entry.handoffDraft&&!entry.manualAttachment);
  if(row&&!row.privateQuote&&valid(row.text,4000))return row.text;
}
export function declineComment(receipt:string){
  const b=state.board;
  if(!b||state.busy||b.pending?.receipt!==receipt)return;
  set({board:{...b,pending:undefined,declined:receipt},problem:undefined});
}
export async function publishBoard(grant:Grant,text:string,receipt?:string){
  if(state.busy||ownerStatus().busy)return false;
  const r=room();
  if(!r||r.guest?.id!==grant.id||grant.access!=="guest"||grant.state!=="active")return false;
  const b=state.board??{id:grant.id,scope:r.scope,name:grant.name,lines:[]};
  const allowed=()=>ownerStatus().open&&!ownerStatus().busy&&same(b)&&state.board===b&&
    (!receipt||b.pending?.receipt===receipt&&b.pending.text===text&&b.pending.expires>Date.now());
  if(!valid(text,receipt?1000:4000)){
    set({problem:"guest.private"});
    return false;
  }
  set({board:b,busy:true,problem:undefined});
  try{
    if(!allowed())throw Error("CHANGED");
    if(!await askUser(t(receipt?"guest.acceptConfirm":"guest.shareConfirm",{name:b.name})+"\n\n"+text))return false;
    if(!allowed()||!await checkGuest(b.id,b.scope)||!allowed()||!valid(text,receipt?1000:4000))throw Error("CHANGED");
    const line:Line={role:receipt?"guest":"host",text,id:receipt??crypto.randomUUID()};
    set({board:{...b,lines:[...b.lines.slice(-23),line],pending:receipt?undefined:b.pending}});
    return true;
  }catch(error){failed(error);return false}finally{set({busy:false});expire()}
}
