// 送信側で確かめた開発ページの画像を、この場で本人の別PCに一度だけ届ける。
// 相手が指定するURL・ポートへ接続する機能や、ログイン状態・通信の転送は持たない。
import { askUser } from "../ask-user";
import { t } from "../i18n";
import { places,serviceOrigin } from "../preview-places";
import { activePeer,isTicket } from "./device-move";
import { htmlSample } from "./html-sample";
import { measureHtml } from "./html-preview";
import { bindPage,checkPage,collectPage,listPeers,onOwnerChange,ownerContext,ownerStatus,pairedHere,readPageHere,
  type Grant,type LinkedPC,type PageReply } from "./owner-link";
import { ownerAccess,ownerTarget,publicText } from "./owner-view";
import { canQuote,containsManual } from "./shareable";
import type { Office } from "./types";

export type Picture=Extract<PageReply,{status:"ready"}>;
type Local={host:string;target:string;access:string};
type Snapshot=Local & {grant:string;name:string;scope:string;origin:string;picture:Picture;until:number};
type Received=Local & {peer:LinkedPC;picture:Picture;until:number};
type State={sample?:Snapshot;published?:Snapshot;received?:Received;busy?:string;note?:{id:string;message:string}};
const missing:PageReply={status:"missing"};
const watchers=new Set<()=>void>();
let state:State={};
let epoch=0;
export function pageState(){return state}
export function watchPage(fn:()=>void){watchers.add(fn);return ()=>{watchers.delete(fn)}}
function set(values:Partial<State>){state={...state,...values};for(const fn of watchers)fn()}
function note(id:string,message:string){set({note:{id,message}})}

function local():Local|undefined{
  const {open,profile,source}=ownerStatus(),ctx=ownerContext();
  if(!open||!ctx||!profile||!isTicket(profile.host)||profile.limits?.remote!=="control"||
    !profile.limits.outside||!pairedHere(ctx.office.id)||ctx.run.deviceMove)return;
  const target=ownerTarget(ctx.office),access=ownerAccess(ctx.office);
  if(!access||!target||target!==source?.target)return;
  return {host:profile.host,target,access};
}
function current(c:Local){
  const here=local();
  return here&&here.host===c.host&&here.target===c.target&&here.access===c.access;
}
export function localPages(){
  const workspace=ownerContext()?.office.workspace;
  return workspace&&local() ? places(workspace,"default").origins.filter(s=>serviceOrigin(s)===s) : [];
}
function bound(c:Omit<Snapshot,"picture">){
  const {share,profile}=ownerStatus();
  return current(c)&&share?.id===c.scope&&share.target===c.target&&share.access===c.access&&c.until>Date.now()&&
    profile?.grants.some(g=>g.access==="transfer"&&g.state==="active"&&g.id===c.grant&&g.name===c.name&&
      Date.parse(g.expires)>Date.now())&&localPages().includes(c.origin);
}
function matches(v:LinkedPC,p:LinkedPC){
  return activePeer(v)&&activePeer(p)&&v.link===p.link&&v.id===p.id&&v.label===p.label;
}
function linked(c:Local,p:LinkedPC){
  return current(c)&&ownerStatus().peers?.some(item=>matches(item,p));
}
function expire(){
  const {sample,published,received}=state;
  if(!ownerStatus().open){
    if(state.busy||sample||published||received||state.note){epoch++;state={};set({})}
    return;
  }
  if(sample&&!bound(sample)){set({sample:undefined});note(sample.grant,"expired")}
  if(published&&!bound(published)){set({published:undefined});note(published.grant,"expired")}
  if(received&&(!linked(received,received.peer)||received.until<=Date.now()))set({received:undefined});
}
export function clearPage(){
  epoch++;
  state={};
  set({});
}
function pickup(grant:Grant,scope:string):PageReply{
  const p=state.published;
  if(!p||p.grant!==grant.id||p.scope!==scope||grant.access!=="transfer"||grant.state!=="active"||
    grant.name!==p.name||!bound(p))return missing;
  set({published:undefined,note:{id:grant.id,message:"collected"}});
  return p.picture;
}
export function maintainPages(){
  const off=bindPage(pickup),watch=onOwnerChange(expire);
  const id=window.setInterval(expire,1000);
  return ()=>{off();watch();window.clearInterval(id);clearPage()};
}

// フォーム、非表示の本文、リンク、スクリプト、外部の画像を渡さない。
// 画面上で分割された個別指示や文字参照も、画像化する前に確認する。
export function printablePage(office:Pick<Office,"staff">,source:string){
  if(!canQuote(office,source,384*1024))return;
  const sanitized=htmlSample(source);
  if(!sanitized)return;
  const doc=new DOMParser().parseFromString(sanitized,"text/html");
  for(const field of doc.querySelectorAll("form,input,textarea,select,button,[hidden],[contenteditable]"))field.remove();
  for(const field of doc.querySelectorAll("style"))if(!canQuote(office,field.textContent||" ",64000))field.remove();
  const copy=doc.body.cloneNode(true) as HTMLElement;
  for(const style of copy.querySelectorAll("style"))style.remove();
  const words=copy.textContent??"";
  if(!publicText(words,120000)||containsManual(office,words))return;
  return doc.documentElement.outerHTML;
}
export async function preparePage(grant:Grant,origin:string,mobile:boolean){
  const here=local(),scope=ownerStatus().share?.id;
  if(state.busy||state.received||state.published||state.sample||!here||!isTicket(scope)||!isTicket(grant.id)||!localPages().includes(origin))return;
  const mark=++epoch,id=grant.id;
  const c={...here,grant:id,name:grant.name,scope,origin,until:Math.min(Date.parse(grant.expires),Date.now()+90000)};
  if(!bound(c))return;
  set({busy:id,sample:undefined,note:undefined});
  try{
    if(!await askUser(t("pageShare.readConfirm",{origin:origin+"/"})))return;
    if(epoch!==mark||!bound(c))return;
    const source=await readPageHere(id,scope,origin);
    const ctx=ownerContext();
    if(epoch!==mark||!ctx||!bound(c))return;
    const html=printablePage(ctx.office,source);
    if(!html)return note(id,"protected");
    const {shot}=await measureHtml(html,mobile?390:1280,mobile?844:900);
    if(epoch!==mark||!bound(c))return;
    set({sample:{...c,picture:{status:"ready",image:shot.data,port:Number(new URL(origin).port)}}});
  }catch(error){
    console.warn("開発ページを確認できませんでした",error instanceof Error?error.name:"page");
    if(epoch===mark)note(id,"failed");
  }finally{if(epoch===mark){set({busy:undefined});expire()}}
}
export async function publishPage(p:Snapshot){
  if(state.busy||state.sample!==p||!bound(p))return;
  const mark=++epoch;
  set({busy:p.grant});
  try{
    if(!await askUser(t("pageShare.sendConfirm",{name:p.name,origin:p.origin+"/"})))return;
    if(epoch!==mark||!bound(p)||state.sample!==p)return;
    if(!await checkPage(p.grant,p.scope))throw Error("EXPIRED");
    if(epoch===mark&&bound(p)&&state.sample===p)set({sample:undefined,published:p});
  }catch(error){
    console.warn("別PCとの接続を確認できませんでした",error instanceof Error?error.name:"page");
    if(epoch===mark){set({sample:undefined});note(p.grant,"failed")}
  }finally{if(epoch===mark){set({busy:undefined});expire()}}
}
export async function requestPage(peer:LinkedPC){
  const here=local();
  if(!here||state.busy||state.sample||state.published||!peer.link||!linked(here,peer))return;
  const mark=++epoch,id=peer.link;
  set({busy:id,received:undefined,note:undefined});
  try{
    if(!await askUser(t("pageShare.fetchConfirm",{name:peer.label})))return;
    if(epoch!==mark||!linked(here,peer)||!(await listPeers()).some(p=>matches(p,peer)))return;
    if(epoch!==mark||!linked(here,peer))return;
    const picture=await collectPage(id);
    if(epoch!==mark||!linked(here,peer))return;
    if(picture.status==="missing")return note(id,"missing");
    if(picture.status!=="ready"||!Number.isInteger(picture.port)||picture.port<1024||picture.port>65535||
      picture.image.length>160000||!/^\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(picture.image))throw Error("IMAGE");
    set({received:{...here,peer,picture,until:Math.min(Date.now()+180000,Date.parse(peer.expires!))}});
  }catch(error){
    console.warn("別PCから画面を受け取れませんでした",error instanceof Error?error.name:"page");
    if(epoch===mark)note(id,"failed");
  }finally{if(epoch===mark){set({busy:undefined});expire()}}
}
