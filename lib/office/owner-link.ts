import { isTauri } from "../tauri";
import { autoLevelOf } from "./engine";
import { openExternal } from "../preview-window";
import { t } from "../i18n";
import { moveTitle, ownerAccess, ownerTarget, RemoteView, type OwnerContext, type Sharing, type DirectCommand } from "./owner-view";
import { RELAY_EVENT, RELAY_TICK_MS, relayContextFor, RelayShare, type RelayMessage } from "../remote/relay-link";

export type Grant = {id:string; name:string; code:string; access:"view"|"control"|"transfer"|"guest"; state:"pending"|"active"; key:string; expires:string};
export type LinkedPC = {id:string;label:string;available:boolean;link:string|null;state:"pending"|"challenge"|"active"|"detached"|null;expires:string|null};
type Limits={remote:"off"|"view"|"control";askOnly:boolean;outside:boolean};
type Profile={hooks?:unknown;limits?:Limits;phase:"new"|"matched"|"paired"|"live"; host:string; code?:string; grants:Grant[]; expires?:string;
  ended?:"idle"|"policy"|"paused"|"ended";closing?:boolean};
type Info={supported:boolean;installed:boolean;available:boolean;signed:boolean};
type Status={
  open:boolean; busy?:string; error?:string; profile?:Profile; number?:string; share?:Sharing;
  retrying?:boolean; notice?:string;
  info?:Info; peers?:LinkedPC[]; pendingPeer?:{host:string;id:string;code:string;expires:string};
  source?:{title:string;target:string;ready:boolean};
};
export type ContentMove={action:"transfer";receipt:string;title:string;summary:string;history:string;repository:string;base:string;patch:string};
export type MoveRequest=ContentMove|{action:"receipt";receipt:string};
export type CapacityRequest={action:"capacity";receipt:string;project:string;provider:"claude"|"codex"};
export type JobRequest=CapacityRequest|{action:"assignment";receipt:string;title:string;text:string}|{action:"assignmentState";receipt:string};
export type JobReply={status:"pending"|"received"|"refused"|"missing"}|{status:"ready";weight:number;cpu:number;ram:number};
export type TopicRequest={action:"topic";receipt:string;group:string;name:string}|{action:"topicState";receipt:string};
export type TopicReply={status:"pending"|"received"|"refused"|"missing"};
type TopicHandler=(message:TopicRequest,context:OwnerContext,peer:Grant)=>Promise<TopicReply>;
export type PageReply={status:"ready";port:number;image:string}|{status:"missing"};
type PageHandler=(peer:Grant,scope:string)=>PageReply;
export type BoardRequest={action:"board"}|{action:"comment";receipt:string;text:string};
type BoardHandler=(request:BoardRequest,peer:Grant,scope:string)=>object;
type Message={ticket:string;scope:string;id:string;access:Grant["access"];request:DirectCommand|MoveRequest|JobRequest|TopicRequest|BoardRequest|{action:"page"}};
type JobHandler=(message:JobRequest,context:OwnerContext,peer:Grant)=>Promise<JobReply>;
type Incoming=(message:MoveRequest,context:OwnerContext,peer:Grant)=>Promise<{status:string}>;

const site="https://hub.uni-core.jp/connect/unicrew";
const initial:Status={open:false};
let ui=initial;
let source:(()=>OwnerContext|undefined)|undefined;
let handoff:Incoming|undefined;
let handlePage:PageHandler|undefined;
let handleTopic:TopicHandler|undefined;
let handleBoard:BoardHandler|undefined;
let handleJob:JobHandler|undefined;
let epoch=0;
let release:(()=>void)|undefined;
let refreshing=false;
let checkedAt=0;
let lively=0;
let missed=false;
let lastAlert:{key:string;at:number}|undefined;
const views=new Map<string,RemoteView>();
// 端末接続の段2（開発用の門の内側だけ）：いまの共有を手元の中継との線へ流す。門が閉じていれば作らない。
let relay:{stop:()=>void}|undefined;
let managedRelay=false;
let relayRevision:number|undefined;
let relayStart=0;

// 設定変更や本人の再確認で線が後から開く場合にも、現在共有している会話だけを結び直す。
export function syncRelayStatus(status:{active?:boolean;enabled?:boolean;revision?:number}){
  const enabled=status.enabled===true;
  const changed=enabled!==managedRelay;
  managedRelay=enabled;
  if(changed&&enabled&&ui.profile)void refreshOwner(true);
  if(!status.active){
    relayStart++;
    relay?.stop();
    relay=undefined;
    relayRevision=undefined;
  }else if(ui.share&&(!relay||relayRevision!==status.revision)){
    void startRelay(ui.share,epoch);
  }
}
const subscribers=new Set<()=>void>();
const no=()=>{throw new Error("CONNECTION_REFUSED")};
function set(values:Partial<Status>) {
  ui={...ui,...values};
  for(const listener of subscribers)listener();
}
async function native<T>(action:string,fields:Record<string,unknown>={}):Promise<T> {
  if(!isTauri())throw new Error("CONNECTION_DESKTOP");
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<T>("owner_link",{request:{action,...fields}});
}
export function connectionError(error:unknown) {
  const code=error instanceof Error?error.message:String(error);
  return t("devices." + (({
    CONNECTION_BUSY:"busy",CONNECTION_DISABLED:"disabled",CONNECTION_CLEANUP:"cleanup",
    CONNECTION_TAIL_OFF:"tailOff",CONNECTION_TAIL_BUSY:"tailBusy",
    CONNECTION_TAIL_CERT:"tailCert",CONNECTION_TAIL_ROUTE:"tailRoute",
    CONNECTION_NAME:"nameError",CONNECTION_LIMIT:"limit",CONNECTION_PROGRAM:"program",
    CONNECTION_ROUTE:"route",CONNECTION_INSTALL:"installFirst",CONNECTION_OFFLINE:"offline",
    CONNECTION_DESKTOP:"desktop",CONNECTION_PLATFORM:"platform",CONNECTION_SIZE:"size",
    CONNECTION_ENDED:"ended",CONNECTION_REFUSED:"refused",CONNECTION_INFO:"infoFailed",
    CONNECTION_IDLE:"idle",CONNECTION_POLICY:"policyEnded",CONNECTION_RETRYING:"retrying",CONNECTION_PAUSED:"paused",
  } as Record<string,string>)[code] ?? "problem"));
}
export function sharingEnded(reason:Profile["ended"]){
  return connectionError(reason==="paused"?"CONNECTION_PAUSED":reason==="idle"?"CONNECTION_IDLE":
    reason==="policy"?"CONNECTION_POLICY":"CONNECTION_ENDED");
}
export function onOwnerChange(cb:()=>void){subscribers.add(cb);return ()=>{subscribers.delete(cb)}}
export function ownerStatus(){return ui}
export function ownerContext(){return source?.()}
export async function signalAction(step:"bind"|"off"|"take",id:string,binding:string) {
  return native<boolean>("signal",{step,id,binding})
}
export function pairedHere(officeId:string) {
  const c=source?.();
  return !!c&&c.office.id===officeId&&!c.run.deviceMove&&!ui.profile?.closing&&!ui.retrying&&ui.profile?.limits?.remote!=="off"&&
    (ui.profile?.phase==="paired"||ui.profile?.phase==="live")&&
    !!ui.source?.target&&ui.source.target===ownerTarget(c.office)&&!!ownerAccess(c.office);
}
export function bindBoard(fn:BoardHandler){handleBoard=fn;return ()=>{if(handleBoard===fn)handleBoard=undefined}}
export function guestOpen(){return native<{code:string;expires:string}>("guestOpen")}
export function guestCancel(){return native<boolean>("guestCancel")}
export function checkGuest(id:string,scope:string){return native<boolean>("checkGuest",{id,scope})}
export function bindPage(fn:PageHandler){handlePage=fn;return ()=>{if(handlePage===fn)handlePage=undefined}}
export function readPageHere(id:string,scope:string,origin:string){return native<string>("previewPage",{id,scope,origin})}
export function checkPage(id:string,scope:string){return native<boolean>("checkPage",{id,scope})}
export function collectPage(id:string){return native<PageReply>("peer",{id,request:{action:"page"}})}
export function bindTopic(fn:TopicHandler){handleTopic=fn;return ()=>{if(handleTopic===fn)handleTopic=undefined}}
export function sendTopic(id:string,request:TopicRequest){return native<TopicReply>("peer",{id,request})}
export function checkTopic(id:string,scope:string){return native<boolean>("checkTopic",{id,scope})}
export function bindJob(fn:JobHandler){handleJob=fn;return ()=>{if(handleJob===fn)handleJob=undefined}}
export function sendJob(id:string,request:JobRequest){
  return native<JobReply>("peer",{id,request});
}
export function bindHandoff(fn:Incoming){handoff=fn;return ()=>{if(handoff===fn)handoff=undefined}}
export function bindOwner(read:()=>OwnerContext|undefined){
  source=read;
  const context=read();
  const next=context&&!context.run.deviceMove?{title:moveTitle(context.office),target:ownerTarget(context.office),ready:!!context.move?.ready}:undefined;
  if(next?.target!==ui.source?.target||next?.title!==ui.source?.title||next?.ready!==ui.source?.ready)set({source:next});
  if(ui.share && ui.share.target!==next?.target) void disconnect(false,t("devices.moved"));
  return ()=>{if(source===read)source=undefined};
}
function closeConnection() {
  epoch++;
  lastAlert=undefined;
  release?.();
  release=undefined;
  views.clear();
  relay?.stop();
  relay=undefined;
}
export async function disconnect(signout:boolean,note?:string) {
  closeConnection();
  const profile=ui.profile;
  set({share:undefined,profile:signout||!profile?undefined:{...profile,phase:"paired",grants:[]},
    ...(signout?{number:undefined,peers:undefined,pendingPeer:undefined}:{}),busy:"stop",error:undefined,
    retrying:false,notice:note});
  try {await native(signout?"signout":"stop");return true}
  catch(e){set({error:connectionError(e)});return false}
  finally{set({busy:undefined})}
}

// 段2の線へ渡す会話。receive の current() と同じ確かめ（同じ共有・同じ会話・実際に効く設定が同じ）。
// UNIHUB の許可の一覧の代わりに、端末の登録と見るだけ／操作の範囲は PC 役（src-tauri/src/remote_relay/）が確かめる。
function relayContext(started:Sharing){
  return relayContextFor(started,ui.share,source?.());
}
async function startRelay(started:Sharing,now:number){
  const request=++relayStart;
  // 前の共有の線への流しは、ここで止める（止めずに残すと、前の共有が新しい共有の紐付けを外し続ける）
  relay?.stop();
  relay=undefined;
  if(!isTauri())return;
  try{
    const {invoke}=await import("@tauri-apps/api/core");
    // 配布版の既定・開発用の環境変数が無いときは active にならない（何も始めない・画面にも出さない）
    const status=await invoke<{active?:boolean;revision?:number}>("remote_relay_status");
    if(status?.active!==true||request!==relayStart||now!==epoch||ui.share!==started)return;
    const {listen}=await import("@tauri-apps/api/event");
    const share=new RelayShare(started,{invoke:<T,>(cmd:string,args?:Record<string,unknown>)=>invoke<T>(cmd,args),context:()=>relayContext(started),limits:()=>ui.profile?.limits});
    const remove=await listen<RelayMessage>(RELAY_EVENT,e=>{if(now===epoch)void share.receive(e.payload)});
    if(request!==relayStart||now!==epoch||ui.share!==started){remove();return}
    const timer=window.setInterval(()=>void share.tick(),RELAY_TICK_MS);
    relayRevision=status.revision;
    relay={stop:()=>{window.clearInterval(timer);remove();void share.stop()}};
    void share.tick();
  }catch{/* 門が閉じている */}
}

async function receive({ticket,scope,id,access,request}:Message) {
  const started=ui.share;
  const grant=ui.profile?.grants.find(p=>p.id===id&&p.state==="active"&&p.access===access);
  const current=()=>{
    const context=source?.();
    return started?.id===scope && started===ui.share && context && ownerTarget(context.office)===started.target &&
      started.access && started.access===ownerAccess(context.office) &&
      ui.profile?.grants.some(p=>p.id===id&&p.state==="active"&&p.access===access)?context:undefined;
  };
  let reply:object={ok:false};
  const context=current();
  try {
    if(context&&started&&grant) {
      if(request.action==="page"){
        if(access==="transfer"&&handlePage&&ui.profile?.limits?.outside)reply=handlePage(grant,scope);
      }else if(request.action==="board"||request.action==="comment"){
        if(access==="guest"&&handleBoard)reply=handleBoard(request,grant,scope);
      }else if(request.action==="transfer"||request.action==="receipt") {
        if(access==="transfer"&&handoff)reply=await handoff(request,context,grant);
      }else if(request.action==="capacity"||request.action==="assignment"||request.action==="assignmentState"){
        if(access==="transfer"&&handleJob)reply=await handleJob(request,context,grant);
      }else if(request.action==="topic"||request.action==="topicState"){
        if(access==="transfer"&&handleTopic)reply=await handleTopic(request,context,grant);
      }else if(access==="view"||access==="control"){
        const view=views.get(id)??new RemoteView();
        views.set(id,view);
        if(request.action==="view")reply=await view.read(context,started,request.seen);
        else if(access==="control")reply={ok:view.act(context,request)};
      }
    }
  }catch(error){console.warn("本人からの操作を処理できませんでした",error instanceof Error?error.name:"request")}
  try {
    const {invoke}=await import("@tauri-apps/api/core");
    await invoke("owner_link_reply",{ticket,scope,reply:current()?reply:{ok:false}});
  }catch(e){console.warn("接続先に結果を返せませんでした",connectionError(e))}
}

// UNIHUBへの確認は回数に応じて費用がかかる。人が待っている間だけ短くし、動きのない時間は空ける。
// 共有中は45秒、登録だけなら12分で手元の許可が切れるので、それより短く保つ。
export function checkEvery(now:{profile?:Profile;open:boolean;retrying?:boolean},quiet:number,failed=false,relayOn=false) {
  const p=now.profile;
  if(!p)return Infinity;
  if(p.phase==="new"||p.phase==="matched"||p.closing||now.retrying||p.grants.some(g=>g.state==="pending"))return 4000;
  if(p.phase!=="paired")return quiet<180_000?4000:16_000;
  if(now.open&&quiet<180_000)return 20_000;
  // 外からの合図を受け取る設定がある間と、確認に失敗した後は1分ごと。
  return relayOn||failed||hasSignal(p.hooks)?60_000:600_000;
}
function hasSignal(hooks:unknown){
  return Array.isArray(hooks)&&hooks.some(h=>!!h&&typeof h==="object"&&(h as {bound?:unknown}).bound===true);
}
export async function refreshOwner(force=false) {
  if(refreshing||(!force&&(ui.busy||!ui.profile)))return;
  const now=epoch;
  refreshing=true;
  checkedAt=Date.now();
  try {
    const profile=await native<Profile>("poll");
    if(now!==epoch)return;
    missed=false;
    if(profile.limits?.remote!=="control"&&ui.peers)set({peers:undefined,pendingPeer:undefined});
    if(profile.phase==="live"&&!ui.share){await disconnect(false);return;}
    if(ui.share && profile.phase!=="live"){
      closeConnection();
      set({share:undefined,notice:sharingEnded(profile.ended)});
    }
    const before=ui.profile;
    if(profile.phase!==before?.phase||profile.grants.length!==before.grants.length||
      profile.grants.some(g=>!before.grants.some(p=>p.id===g.id&&p.state===g.state)))lively=Date.now();
    const added=profile.grants.some(entry=>entry.state==="pending"&&!before?.grants.some(p=>p.id===entry.id));
    for(const key of views.keys())if(!profile.grants.some(g=>g.id===key&&g.state==="active"))views.delete(key);
    set({profile,retrying:false,...(added?{open:true}:{}),number:profile.phase==="new"?ui.number:undefined});
    const pending=source?.()?.run;
    const key=pending?.permissions[0]?.id??pending?.approval?.id;
    if(profile.phase==="live"&&ui.share?.notify&&key&&key!==lastAlert?.key&&Date.now()-(lastAlert?.at??0)>=61000){
      lastAlert={key,at:Date.now()};
      try {await native("alert",{alert:crypto.randomUUID()})}
      catch {if(now===epoch)set({error:t("devices.alertError")})}
    }
  }catch(e){
    if(epoch!==now||String(e).includes("CONNECTION_BUSY"))return;
    missed=true;
    if(String(e).includes("CONNECTION_RETRYING")&&ui.share){
      set({retrying:true});
      return;
    }
    const lost=String(e).includes("CONNECTION_REFUSED");
    const shared=!!ui.share;
    if(shared)closeConnection();
    const reason=connectionError(e);
    set({share:undefined,retrying:false,
      ...(shared||lost?{notice:reason,error:undefined}:{error:reason}),
      ...(lost?{profile:undefined,number:undefined,peers:undefined,pendingPeer:undefined}
        :shared&&ui.profile?{profile:{...ui.profile,phase:"paired",grants:[]}}:{})});
  }finally{refreshing=false}
}
async function attempt(action:string,task:()=>Promise<void>) {
  if(ui.busy)return false;
  set({busy:action,error:undefined});
  try {await task();return true}
  catch(error){set({error:connectionError(error)});return false}
  finally{set({busy:undefined})}
}
export async function showDevices() {
  lively=Date.now();
  set({open:true,error:undefined});
  return attempt("info",async()=>{
    const info=await readInfo();
    if(info.signed||ui.profile)await refreshOwner(true)
  });
}
/** 準備の確かめ（info）。断られるのはメインの窓でない・アプリのフォルダが取れないときだけなので、番号・期限・権限の誤りとは分けて伝える */
async function readInfo(){
  const info=await native<Info>("info").catch(error=>{
    // 前に確かめた結果は使わない（準備できていないのにサインインを押せるままにしない）
    set({info:undefined});
    throw new Error(String(error instanceof Error?error.message:error).includes("CONNECTION_DESKTOP")?"CONNECTION_DESKTOP":"CONNECTION_INFO");
  });
  set({info});
  return info;
}
// 外のアプリをつなぐ直前に、登録だけの間に変わったかもしれない組織の制限を取り直す。
export async function verifyLimits(){
  if(ui.profile&&Math.abs(Date.now()-checkedAt)>=60_000)await refreshOwner(true);
}
export function hideDevices(){set({open:false,error:undefined,notice:undefined})}
export function showTransfer(){set({open:true})}
export async function enterAccount() {
  if(!ui.profile)return;
  await openExternal(site+"?host="+encodeURIComponent(ui.profile.host));
}
export async function signInOwner(label:string){
  return attempt("begin",async()=>{
    const {host,code}=await native<{host:string;code:string}>("begin",{label});
    set({profile:{phase:"new",host,grants:[]},number:code,notice:undefined});
    await enterAccount()
  });
}
export async function confirmAccount(){
  return attempt("accept",async()=>{
    if(ui.profile?.phase!=="matched"||!ui.profile.code)no();
    await native("accept",{code:ui.profile?.code});
    await refreshOwner(true)
  });
}
export async function installProgram(){
  return attempt("install",async()=>{
    await native("install");
    await readInfo();
  });
}
export async function readTailAddress(){
  if(!ui.profile?.limits?.outside||ui.profile.phase!=="paired"||ui.share||ui.busy)return no();
  const value=await native<string>("tailInfo");
  if(!value||typeof value!=="string")return no();
  return value;
}
export async function startSharing(target:string,terminal:boolean,file?:string,notify=false,tail?:string){
  return attempt("share",async()=>{
    const context=source?.();
    const access=context&&ownerAccess(context.office);
    if(!target||!access||ui.profile?.phase!=="paired"||ui.profile.closing||!context||ownerTarget(context.office)!==target)no();
    if(!context||ui.profile?.limits?.remote==="off"||
        (tail!==undefined&&(!tail||!ui.profile?.limits?.outside)))return no();
    const ask=autoLevelOf(context.office)==="ask";
    if(ui.profile?.limits?.askOnly&&!ask)return no();
    const now=++epoch;
    const id=crypto.randomUUID();
    const {listen}=await import("@tauri-apps/api/event");
    const remove=await listen<Message>("owner-link://request",e=>{if(now===epoch)void receive(e.payload)});
    try{
      if(epoch!==now) {remove();return}
      release=remove;
      set({share:{id,target,terminal,file,notify,access,tail},notice:undefined,retrying:false});
      await native("share",{scope:id,notify,ask,tail});
      if(epoch!==now)return;
      const latest=source?.();
      if(!latest||ownerTarget(latest.office)!==target||ownerAccess(latest.office)!==access){await disconnect(false,t("devices.moved"));return}
      if(ui.share)void startRelay(ui.share,now);
      await refreshOwner(true);
    }catch(e){remove();if(epoch===now){closeConnection();set({share:undefined})}throw e}
  });
}
export async function reviewGrant(grant:Grant,allow:boolean) {
  return attempt("allow",async()=>{
    const current=ui.profile?.grants.find(g=>g.id===grant.id);
    if(!current||current.key!==grant.key||current.code!==grant.code||current.access!==grant.access)no();
    if(allow&&(ui.retrying||ui.profile?.limits?.remote==="off"||(ui.profile?.limits?.remote==="view"&&grant.access!=="view")))return no();
    if(allow&&grant.access==="guest"&&(!ui.profile?.limits?.outside||ui.profile.limits.remote!=="control"))return no();
    if(allow)await native("allow",{id:grant.id,code:grant.code,access:grant.access,client:grant.key});
    else {views.delete(grant.id);await native("revoke",{id:grant.id})}
    await refreshOwner(true)
  })
}
export async function removeAll(){
  return attempt("revokeAll",async()=>{
    views.clear();
    await native("revokeAll");
    set({pendingPeer:undefined,peers:undefined});
    await refreshOwner(true)
  })
}
export async function listPeers(){
  if(ui.profile?.limits&&ui.profile.limits.remote!=="control")return [];
  const peers=await native<LinkedPC[]>("peers");
  set({peers,pendingPeer:peers.some(p=>p.link===ui.pendingPeer?.id&&p.state==="challenge")?ui.pendingPeer:undefined});
  return peers;
}
export function refreshPeers(){return attempt("peers",async()=>{await listPeers()})}
export function openInvite(){
  const p=ui.pendingPeer;
  if(!p)return;
  return openExternal(site+"?host="+encodeURIComponent(p.host)+"&invite="+encodeURIComponent(p.id));
}
export function invitePeer(peer:LinkedPC){
  return attempt("invite",async()=>{
    const current=(await listPeers()).find(p=>p.id===peer.id&&p.label===peer.label&&!p.link&&p.available);
    if(!current)no();
    const invite=await native<NonNullable<Status["pendingPeer"]>>("invite",{target:peer.id});
    set({pendingPeer:invite});
    await openInvite();
    await listPeers()
  })
}
export function removePeer(peer:LinkedPC) {
  return attempt("revoke",async()=>{
    if(!peer.link)no();
    await native("revoke",{id:peer.link});
    await listPeers()
  })
}
export async function sendMove(id:string,request:MoveRequest){
  return native<{status:"pending"|"received"|"refused"|"missing"}>("peer",{id,request});
}
export function maintainOwner() {
  const interval=window.setInterval(()=>{
    if(!ui.profile)return;
    const context=source?.();
    if(ui.share&&(!context||ui.share.access!==ownerAccess(context.office))) {void disconnect(false,t("devices.moved"));return;}
    // 画面を閉じたままでも、組織の変更・切断は次の確認で届く。時計が戻ったときは待たずに確かめる。
    const age=Date.now()-checkedAt;
    if(age<0||age>=checkEvery(ui,Math.abs(Date.now()-lively),missed,managedRelay)-500)void refreshOwner()
  },4000);
  // 窓を切り替えるたびには聞かない。しばらく離れていたときだけ確かめる。
  const resume=()=>{if(document.visibilityState==="visible"&&Math.abs(Date.now()-checkedAt)>=(ui.share?10_000:120_000))void refreshOwner()};
  document.addEventListener("visibilitychange",resume);
  window.addEventListener("focus",resume);
  return ()=>{
    window.clearInterval(interval);
    document.removeEventListener("visibilitychange",resume);
    window.removeEventListener("focus",resume);
  };
}
