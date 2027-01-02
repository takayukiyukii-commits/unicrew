import { DeskBridge, deskCode, type DeskAsk } from "../remote/desk/bridge";
import type { DeskSource } from "./desk/source";
import { autoJoins, checkAutoJoin, forgetAutoJoin, noteAllowed, noteJoined, offersAutoJoin, resetAutoJoin, setAutoJoin } from "./desk-auto";
import { notify } from "../notices";
import { showToast } from "../toast";
import { isTauri } from "../tauri";
import { autoLevelOf } from "./engine";
import { openExternal } from "../preview-window";
import { getLocale, t } from "../i18n";
import { moveTitle, ownerAccess, ownerTarget, RemoteView, shownTitle, type OwnerContext, type Sharing, type DirectCommand } from "./owner-view";
import { RELAY_EVENT, RELAY_TICK_MS, relayContextFor, RelayShare, type RelayMessage } from "../remote/relay-link";

export type Grant = {id:string; name:string; code:string; access:"view"|"control"|"transfer"|"guest"; state:"pending"|"active"; key:string; expires:string};
export type LinkedPC = {id:string;label:string;available:boolean;link:string|null;state:"pending"|"challenge"|"active"|"detached"|null;expires:string|null};
type Limits={remote:"off"|"view"|"control";askOnly:boolean;outside:boolean};
type Profile={direct?:boolean;kept?:boolean;noVault?:boolean;hooks?:unknown;limits?:Limits;phase:"new"|"matched"|"paired"|"live"; host:string; code?:string; grants:Grant[]; expires?:string;
  ended?:"idle"|"policy"|"paused"|"ended";closing?:boolean};
type Info={supported?:boolean;installed?:boolean;available:boolean;signed:boolean;kept?:boolean;host?:string;noVault?:boolean};
type Status={
  deskAsk?:DeskAsk;
  open:boolean; busy?:string; error?:string; profile?:Profile; number?:string; share?:Sharing;
  /** relayClosed＝UNIHUB が受付を止めているので戻れない（使用量の上限・点検）。通信の不調と分けて見せる */
  relayReady?:boolean;relayClosed?:boolean;notify?:boolean;awake?:boolean;awakeFailed?:boolean;
  retrying?:boolean; notice?:string; keptOffline?:boolean; removed?:boolean;
  info?:Info; peers?:LinkedPC[]; pendingPeer?:{host:string;id:string;code:string;expires:string};
  /** title＝別の PC へ渡すときの題。label＝この PC の一覧と見出しに出ている題（画面に出すのはこちら） */
  source?:{title:string;label:string;target:string;ready:boolean};
  /** 本人が「RUNnerでも同じ会話を使う」をオンにした。切れている間も、自分でつなぎ直す */
  deskKept?:boolean;
  /** 本人が「次からは聞かずにつなぐ」を選んだ。2台目からの自分の端末は、PC で聞かない */
  deskAuto?:boolean;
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
/** 端末に見せる会話の読み口。source と違い、PC でどの画面・どの窓を開いているかに左右されない。 */
let conversations:(()=>DeskSource|undefined)|undefined;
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
// 会話を共有している間だけ、中継へ差分を送る。
let relay:{stop:()=>void}|undefined;
let deskBridge:DeskBridge|undefined;
export function forgetDesk(device:string){
  deskBridge?.forget(device);
  const host=ui.profile?.host;
  if(!host||!ui.deskAuto)return;
  resetAutoJoin(host);
  set({deskAuto:autoJoins(host)});
  showToast(getLocale()==="en"?"The next device you connect will be confirmed on this PC.":"次につなぐ端末は、このPCで確かめます");
}
/** 本人が「聞かずにつなぐ」を切った回数。許可の画面は、開いた後にほかの所で切られたら、自分の印も外す。 */
let autoOffs=0;
export const deskAutoOffs=()=>autoOffs;
/** 2台目からの自分の端末を、PC で聞かずにつなぐか。gen＝いまの、端末を外した回数。 */
export function setDeskAuto(on:boolean,gen?:number){
  const host=ui.profile?.host;
  if(!host)return;
  if(!on)autoOffs++;
  setAutoJoin(host,on,gen);
  // 保存できなかったときは、聞く側に倒す
  set({deskAuto:autoJoins(host)});
}
/** 許可の画面に、はじめに出す印（まだ選んでいなければオン。本人が切っていれば、切ったまま）。 */
export const offersDeskAuto=()=>offersAutoJoin(ui.profile?.host);
/** オンにしてから端末が外されていたら、聞く側へ戻す。gen＝いま読んだ、端末を外した回数。返り値＝聞かずにつないでよいか。 */
export function checkDeskAuto(gen?:number){
  const host=ui.profile?.host,auto=!!host&&checkAutoJoin(host,gen);
  if(auto!==!!ui.deskAuto)set({deskAuto:auto});
  return auto;
}
type Waiting={gen?:number;limits:{remote:boolean;control:boolean};devices?:{id:string;access?:string}[];enrollments:{key:string;device:string;access:"view"|"control"}[]};
/** 許可を待っている自分の端末を、PC で聞かずにつなぐ（本人が選んだときだけ）。1台でもつないだら true。 */
export async function joinDesk(scope:string,{gen,limits,devices,enrollments}:Waiting){
  const host=ui.profile?.host,bridge=deskBridge;
  const current=()=>!!host&&!!bridge&&bridge===deskBridge&&!!ui.share?.desk&&ui.share.id===scope&&ui.profile?.host===host;
  if(!host||!current()||!devices||!checkDeskAuto(gen)||!enrollments.length)return false;
  // 聞かずに渡すのは、PC の前で一度許可した範囲まで。見るだけで許可した端末しか無ければ、操作もする端末は PC で確かめる
  const control=limits.control&&devices.some(d=>d.access==="control");
  const {invoke}=await import("@tauri-apps/api/core");
  let joined=false;
  for(const {key,device,access} of enrollments){
    // 読んでから許すまでに、本人が止めた・外したときは、つながない
    if(!current()||!autoJoins(host))break;
    if(!/^[\w-]{43}$/.test(device)||!limits.remote||access==="control"&&!control)continue;
    if(await invoke<boolean>("remote_relay_approve",{key,allow:true})!==true)continue;
    joined=true;
    if(!current())break;
    bridge?.enroll(device,access==="control");
    void tellJoined(host,device);
  }
  return joined;
}
/** 聞かずにつないだことを、必ず本人に見せる。窓を見ていないときは OS の通知でも知らせる。 */
async function tellJoined(host:string,device:string){
  noteJoined(host,device);
  // 書けなかったときは、設定も消えている。その場で、聞く側に倒す
  if(ui.deskAuto&&!autoJoins(host))set({deskAuto:false});
  const en=getLocale()==="en",code=deskCode(device);
  const body=en?"Your device "+code+" is now connected to RUNner. If this wasn’t you, remove it.":"自分の端末（番号 "+code+"）を、RUNner につなぎました。心当たりが無ければ、外してください。";
  notify({key:"desk-joined-"+device,body,timeoutMs:null,actions:[{label:en?"View devices":"端末を見る",primary:true,run:()=>void showDevices()}]});
  if(document.hasFocus()&&!document.hidden)return;
  try{
    const {invoke}=await import("@tauri-apps/api/core");
    await invoke("notify_work_done",{title:"UNICREW",body});
  }catch{console.warn("端末をつないだことを、OS の通知で知らせられませんでした")}
}
/** last＝ほかに許可を待っている端末が無い。用が済んだので窓を閉じる。 */
export function allowDesk(scope:string,device:string,control:boolean,last:boolean){
  if(!ui.share?.desk||ui.share.id!==scope)return;
  deskBridge?.enroll(device,control);
  if(ui.profile?.host)noteAllowed(ui.profile.host,device);
  if(last&&ui.open)deskAllowed();
}
function deskAllowed(){
  hideDevices();
  showToast(getLocale()==="en"?"Connected to RUNner":"RUNnerとつながりました");
}
let relayRevision:number|undefined;
let relayStart=0;

/** オンにしたときの PC の登録番号。サインインし直して番号が変わったら、もう一度オンにするまでつながない。 */
const DESK_KEEP="unicrew.desk.keep.v1";
/** 断られ続けたときに空ける時間。UNIHUB への問い合わせは、回数に応じて費用がかかる。 */
const DESK_WAITS=[10_000,30_000,60_000,300_000,600_000];
/** これだけ続けてつながったら、落ち着いたとみなす。電波が戻った合図で待ち時間を飛ばすのも、この間に1回まで。 */
const STEADY=60_000;
/** 切れてから、戻るのを PC を起こしたまま待つ時間。 */
const AWAKE_WAIT=30*60_000;
/** since＝いま続いているつながりの始まり。linked＝つながっているのを最後に見た時刻。hurried＝待ち時間を最後に飛ばした時刻 */
const again={tries:0,at:0,since:0,linked:0,hurried:0,looked:false};
function keptDesk(){
  try{return localStorage.getItem(DESK_KEEP)||undefined}
  catch{return undefined}
}
function keepDesk(host?:string){
  again.tries=again.at=0;
  if(!host)again.linked=0;
  try{if(host)localStorage.setItem(DESK_KEEP,host);else localStorage.removeItem(DESK_KEEP)}
  catch{console.warn("RUNner とのつながりの設定を保存できませんでした")}
  set({deskKept:!!host});
}
function waitDesk(){again.at=Date.now()+DESK_WAITS[Math.min(again.tries++,DESK_WAITS.length-1)]}
/** 会話の一覧を読める間だけ動く。PC でどの画面を開いているかには左右されない。 */
async function resumeDesk(){
  const host=keptDesk();
  if(!host||ui.share||ui.busy||refreshing||!conversations?.()||Date.now()<again.at)return;
  if(!ui.profile){
    // 起動のあと、まだサインインを読み戻していない。1回だけ読む
    if(again.looked||ui.removed)return;
    again.looked=true;
    await prepareLogin();
  }
  if(!ui.profile||ui.share||ui.busy)return;
  if(ui.profile.host!==host){keepDesk();return}
  if(ui.profile.phase!=="paired"||ui.profile.closing)return;
  waitDesk();
  // 圏外で起動したときは、直前に確かめていても、制限をまだ受け取れていない
  if(ui.profile.limits&&!ui.keptOffline)await verifyLimits();
  else await refreshOwner(true);
  // いま確かめられなかったら、前に受け取った制限のままでは始めない。確かめている間に本人が止めたときも、始めない
  if(ui.keptOffline||keptDesk()!==host)return;
  if(ui.profile?.limits&&ui.profile.limits.remote!=="off"&&!ui.share)await shareDesk();
}
/** 待ち時間を飛ばして、いま試す。 */
export function retryDesk(){
  again.tries=again.at=0;
  return resumeDesk();
}
/** 本人が止めた。起動し直しても、つなぎ直さない。 */
export function stopSharing(){
  keepDesk();
  return disconnect(false);
}

type RelayStatus={active?:boolean;connected?:boolean;scope?:string;revision?:number;issue?:string;control?:boolean};
export function syncRelayStatus(status:RelayStatus){
  if(!ui.share?.relay||status.scope!==ui.share.id)return;
  if(status.active&&relay&&relayRevision!==status.revision)void startRelay(ui.share,epoch);
}
export const SHARE_AWAKE_KEY="unicrew.shareAwake";
/**
 * 共有のために PC を起こしておくか。つながっている間と、切れてから30分まで。
 * まだ1度もつながっていない間は、ふだんどおり眠らせる（起動するたびに自分でつなぎに行くので、つながらない場所でも起こし続けないように）。
 */
export function keepsAwake(){
  return !!ui.awake&&!!(ui.share?.relay||ui.deskKept)&&again.linked>0&&Math.abs(Date.now()-again.linked)<AWAKE_WAIT;
}
export function shareAwake(on:boolean){
  try {localStorage.setItem(SHARE_AWAKE_KEY,on?"1":"0")}catch{console.warn("共有中のスリープ設定を保存できませんでした")}
  set({awake:on});
}
export function reportShareAwake(failed:boolean){
  if(ui.awakeFailed!==failed)set({awakeFailed:failed});
}
export async function shareNotifications(enabled:boolean){
  const share=ui.share;
  if(!share?.relay)return;
  try{await native("notifications",{enabled});if(ui.share===share)set({notify:enabled})}
  catch(e){if(ui.share===share)set({error:connectionError(e)})}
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
  const sent=epoch;
  try { return await invoke<T>("owner_link",{request:{action,...fields}}); }
  catch(error){
    if(sent===epoch&&(error instanceof Error?error.message:error)==="CONNECTION_SIGNED_OUT")ownerSignedOut();
    throw error;
  }
}
export function connectionError(error:unknown) {
  const code=error instanceof Error?error.message:String(error);
  return t("devices." + (({
    CONNECTION_RELAY_TIMEOUT:"relayTimeout",CONNECTION_CLOCK:"relayClock",CONNECTION_STORAGE:"relayStorage",
    CONNECTION_TLS:"relayTls",CONNECTION_RELAY:"relayClosed",
    CONNECTION_VAULT:"vaultFailed",CONNECTION_SIGNED_OUT:"signedOut",CONNECTION_BUSY:"busy",CONNECTION_DISABLED:"disabled",CONNECTION_CLEANUP:"cleanup",CONNECTION_BROWSER:"browserFailed",
    CONNECTION_TAIL_OFF:"tailOff",CONNECTION_TAIL_BUSY:"tailBusy",
    CONNECTION_TAIL_CERT:"tailCert",CONNECTION_TAIL_ROUTE:"tailRoute",
    CONNECTION_NAME:"nameError",CONNECTION_LIMIT:"limit",CONNECTION_PCS:"relayPcs",CONNECTION_PROGRAM:"program",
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
export function bindDesk(read:()=>DeskSource|undefined){
  conversations=read;
  return ()=>{if(conversations===read)conversations=undefined};
}
export function bindOwner(read:()=>OwnerContext|undefined){
  source=read;
  const context=read();
  const next=context&&!context.run.deviceMove?{title:moveTitle(context.office),label:shownTitle(context.office,context.run),target:ownerTarget(context.office),ready:!!context.move?.ready}:undefined;
  if(next?.target!==ui.source?.target||next?.title!==ui.source?.title||next?.label!==ui.source?.label||next?.ready!==ui.source?.ready)set({source:next});
  if(ui.share && !ui.share.desk && ui.share.target!==next?.target) void disconnect(false,t("devices.moved"));
  return ()=>{if(source===read)source=undefined};
}
function closeConnection() {
  epoch++;
  relayStart++;
  lastAlert=undefined;
  release?.();
  release=undefined;
  views.clear();
  relay?.stop();
  relay=undefined;
  deskBridge=undefined;
}
// 別の端末から外された場合は手元の表示だけを戻す。新しい登録への signout は送らない。
export function ownerSignedOut(){
  if(ui.removed)return;
  deskBridge?.forget();
  keepDesk();
  forgetAutoJoin();
  const temporary=ui.info?.noVault||(ui.profile?.phase==="paired"&&!ui.profile.kept);
  closeConnection();
  set({removed:true,deskAuto:false,share:undefined,profile:undefined,number:undefined,peers:undefined,
    pendingPeer:undefined,retrying:false,keptOffline:false,error:undefined,notice:temporary?t("devices.expired"):undefined});
}
export async function disconnect(signout:boolean,note?:string) {
  if(signout){deskBridge?.forget();keepDesk();forgetAutoJoin();set({deskAuto:false})}
  again.linked=0;
  closeConnection();
  const profile=ui.profile;
  set({share:undefined,profile:signout||!profile?undefined:{...profile,phase:"paired",grants:[]},
    ...(signout?{number:undefined,peers:undefined,pendingPeer:undefined,keptOffline:false,removed:false}:{}),busy:"stop",error:undefined,
    retrying:false,notice:note});
  try {await native(signout?"signout":"stop");return true}
  catch(e){set({error:signout&&String(e).includes("CONNECTION_OFFLINE")?t("devices.signoutOffline"):connectionError(e)});return false}
  finally{set({busy:undefined})}
}

// 段2の線へ渡す会話。receive の current() と同じ確かめ（同じ共有・同じ会話・実際に効く設定が同じ）。
// UNIHUB の許可の一覧の代わりに、端末の登録と見るだけ／操作の範囲は PC 役（src-tauri/src/remote_relay/）が確かめる。
function relayContext(started:Sharing){
  return relayContextFor(started,ui.share,source?.());
}
async function startRelay(started:Sharing,now:number){
  const request=++relayStart;
  relay?.stop();
  relay=undefined;
  const cleanup:Array<()=>void>=[];
  const current=()=>request===relayStart&&now===epoch&&ui.share===started;
  const end=(error:string)=>{
    if(!current())return;
    closeConnection();
    // 自分でつなぎ直す間は、「終わりました」と出さない。組織の設定で終わったときだけは、理由を出す
    const resume=started.desk&&!!keptDesk();
    // すぐ切れたときの待ち時間は、始めたときに1段進めてある
    if(resume&&error==="CONNECTION_POLICY"&&!again.at)waitDesk();
    set({share:undefined,retrying:false,relayReady:false,notice:resume&&error!=="CONNECTION_POLICY"?undefined:connectionError(error)});
  };
  try{
    const {invoke}=await import("@tauri-apps/api/core");
    const {listen}=await import("@tauri-apps/api/event");
    const status=()=>invoke<RelayStatus>("remote_relay_status",{scope:started.id});
    const first=await status();
    if(!current())return;
    if(!first?.active||first.scope!==started.id){end("CONNECTION_ENDED");return}
    let control=first.control;
    // 許可を求めるために、こちらから開いた窓か。答えが出たら閉じる（本人が開いていた窓は、断ったときは残す）。
    let opened=false;
    const desk=started.desk&&ui.profile?.host?new DeskBridge(started.id,ui.profile.host,
      (cmd,args)=>invoke(cmd,args),()=>conversations?.(),
      ()=>({active:current()&&!!ui.profile?.limits&&ui.profile.limits.remote!=="off"&&!ui.relayClosed&&!ui.retrying,
        control:control===true&&ui.profile?.limits?.remote==="control",askOnly:ui.profile?.limits?.askOnly===true,auto:ui.deskAuto===true}),
      (deskAsk,result)=>{
        if(deskAsk){
          if(!current())return;
          opened=!ui.open;
          set({deskAsk,open:true});
        }else if(ui.deskAsk){
          if(result==="allowed"&&ui.profile?.host)noteAllowed(ui.profile.host,ui.deskAsk.device);
          set({deskAsk:undefined,...(opened?{open:false}:{})});
          opened=false;
          if(result==="allowed")deskAllowed();
        }
      },device=>{if(ui.profile?.host)void tellJoined(ui.profile.host,device)}):undefined;
    if(started.desk&&!desk)throw new Error("CONNECTION_REFUSED");
    deskBridge=desk;
    const share=desk??new RelayShare(started,{invoke:<T,>(cmd:string,args?:Record<string,unknown>)=>invoke<T>(cmd,args),context:()=>relayContext(started),limits:()=>{
      const limits=ui.profile?.limits;
      return limits?.remote==="control"&&control===false?{...limits,remote:"view"}:limits;
    }});
    let running=false;
    const step=async()=>{
      if(!current()||running)return;
      running=true;
      try {
        const next=await status();
        if(!current())return;
        if(!next?.active||next.scope!==started.id){end("CONNECTION_ENDED");return}
        if(next.revision!==relayRevision){void startRelay(started,now);return}
        const context=relayContext(started);
        if(!desk&&!context){void disconnect(false,t("devices.moved"));return}
        control=next.control;
        // 受付が止まると、スマホの札の更新も断られる。PC の線が残っている間（最長5分）も「使えます」とは出さない
        const relayClosed=next.issue==="disabled";
        const ready=!!next.connected&&!relayClosed;
        if(ready){
          again.linked=Date.now();
          again.since||=again.linked;
          // 落ち着いたら、次に切れたときは初めの段から試す
          if(again.linked-again.since>=STEADY)again.tries=again.at=0;
        }else again.since=0;
        const retrying=!ready&&(!!next.issue||!!ui.relayReady||!!ui.retrying);
        if(ready!==ui.relayReady||retrying!==ui.retrying||relayClosed!==!!ui.relayClosed)set({relayReady:ready,retrying,relayClosed});
        await share.tick();
        if(current()&&ui.notify)void sendAlert(now);
      }catch{
        if(current())set({retrying:true,relayReady:false});
      }finally{running=false}
    };
    const clock=relayClock(step);
    cleanup.push(await listen<RelayMessage>(RELAY_EVENT,e=>{if(current())void share.receive(e.payload).catch(()=>console.warn("端末の操作を確認できませんでした"))}));
    cleanup.push(await listen<string>("remote-relay://pulse",e=>{if(e.payload===started.id)clock.pulse()}));
    cleanup.push(await listen<{scope:string;error:string}>("remote-relay://ended",e=>{if(e.payload.scope===started.id)end(e.payload.error)}));
    cleanup.push(await listen<{scope:string;profile:Profile}>("remote-relay://profile",e=>{
      if(current()&&e.payload.scope===started.id){checkedAt=Date.now();set({profile:e.payload.profile})}
    }));
    if(!current()){cleanup.forEach(fn=>fn());return}
    const timer=window.setInterval(clock.backup,RELAY_TICK_MS);
    const unload=()=>{if(current())void disconnect(false)};
    window.addEventListener("pagehide",unload);
    relayRevision=first.revision;
    relay={stop:()=>{window.clearInterval(timer);window.removeEventListener("pagehide",unload);cleanup.forEach(fn=>fn());void share.stop().catch(()=>console.warn("端末の共有終了を確認できませんでした"))}};
    clock.pulse();
  }catch{
    cleanup.forEach(fn=>fn());
    if(current())void disconnect(false,t("devices.relayClosed"));
  }
}

// 隠した窓は Rust の合図で進める。合図と予備が同時なら一方だけを使う。
export function relayClock(step:()=>void){
  let lastPulse=-Infinity,lastRun=-Infinity;
  const run=(pulse:boolean)=>{
    const now=performance.now();
    if(pulse)lastPulse=now;
    if((!pulse&&now-lastPulse<2*RELAY_TICK_MS)||now-lastRun<RELAY_TICK_MS/2)return;
    lastRun=now;
    step();
  };
  return {pulse:()=>run(true),backup:()=>run(false)};
}
async function sendAlert(now:number){
  const pending=source?.()?.run;
  const key=pending?.permissions[0]?.id??pending?.approval?.id;
  if(!key||key===lastAlert?.key||Date.now()-(lastAlert?.at??0)<61000)return;
  lastAlert={key,at:Date.now()};
  try {await native("alert",{alert:crypto.randomUUID()})}
  catch {if(now===epoch){lastAlert={key:"",at:Date.now()};set({error:t("devices.alertError")})}}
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
export function checkEvery(now:{profile?:Profile;open:boolean;retrying?:boolean},quiet:number,failed=false,sharing=false) {
  const p=now.profile;
  if(!p||sharing)return Infinity;
  if(p.phase==="new"||p.phase==="matched"||p.closing||now.retrying||p.grants.some(g=>g.state==="pending"))return 4000;
  if(p.phase!=="paired")return quiet<180_000?4000:16_000;
  if(now.open&&quiet<180_000)return 20_000;
  // 外からの合図を受け取る設定がある間と、確認に失敗した後は1分ごと。
  return failed||hasSignal(p.hooks)?60_000:600_000;
}
function hasSignal(hooks:unknown){
  return Array.isArray(hooks)&&hooks.some(h=>!!h&&typeof h==="object"&&(h as {bound?:unknown}).bound===true);
}
export async function refreshOwner(force=false) {
  if(ui.share?.relay||refreshing||(!force&&(ui.busy||!ui.profile)))return;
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
    set({profile,keptOffline:false,retrying:false,...(added?{open:true}:{}),number:profile.phase==="new"?ui.number:undefined});
    if(profile.phase==="live"&&ui.share?.notify)await sendAlert(now);
  }catch(e){
    if(epoch!==now||String(e).includes("CONNECTION_BUSY"))return;
    missed=true;
    if(String(e).includes("CONNECTION_RETRYING")&&ui.share){
      set({retrying:true});
      return;
    }
    if(ui.profile?.kept && !ui.share && /CONNECTION_(OFFLINE|DISABLED|REFUSED)/.test(String(e))){
      set({keptOffline:true,error:undefined,retrying:false});
      return;
    }
    const lost=!ui.profile?.kept&&String(e).includes("CONNECTION_REFUSED");
    const shared=!!ui.share;
    if(shared)closeConnection();
    const reason=lost&&ui.profile?.phase==="paired"?t("devices.expired"):connectionError(e);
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
  return prepareLogin();
}
export async function prepareLogin() {
  return attempt("info",async()=>{
    const info=await readInfo();
    if(info&&(info.signed||ui.profile))await refreshOwner(true)
  });
}
/** 準備の確かめ（info）。断られるのはメインの窓でない・アプリのフォルダが取れないときだけなので、番号・期限・権限の誤りとは分けて伝える */
async function readInfo(){
  const now=epoch;
  const info=await native<Info>("info").catch(error=>{
    if(now!==epoch)return;
    // 前に確かめた結果は使わない（準備できていないのにサインインを押せるままにしない）
    set({info:undefined});
    throw new Error(String(error instanceof Error?error.message:error).includes("CONNECTION_DESKTOP")?"CONNECTION_DESKTOP":"CONNECTION_INFO");
  });
  if(now!==epoch||!info)return;
  // 最初の通信が圏外でも、保存済みのPCは確認を続け、端末画面からサインアウトできる。
  if(info.signed&&info.kept&&info.host&&!ui.profile&&!ui.removed){
    set({info,profile:{phase:"paired",kept:true,host:info.host,grants:[]}});
  }else set({info});
  return info;
}
// 外のアプリをつなぐ直前に、登録だけの間に変わったかもしれない組織の制限を取り直す。
export async function verifyLimits(){
  if(ui.profile&&Math.abs(Date.now()-checkedAt)>=60_000)await refreshOwner(true);
}
export function hideDevices(){set({open:false,error:undefined,notice:undefined})}
export function showTransfer(){set({open:true})}
export async function enterAccount(desktop=false) {
  if(!ui.profile)return;
  if(desktop){
    await native("desktopLogin");
    return;
  }
  await openExternal(site+"?host="+encodeURIComponent(ui.profile.host));
}
export function reopenAccount(desktop=false){
  return attempt("reopen",()=>enterAccount(desktop));
}
// 名前は同じOSユーザーの入力補助だけ。番号・サインイン状態や実際の端末名は使わない。
const pcLabelKey="unicrew.owner.pc-label.v1";
function isPcLabel(name:string){
  return !!name && name.length<=40 && !/[<>/\\:@]/u.test(name) &&
    !Array.from(name).some(ch=>{const n=ch.charCodeAt(0);return n<32||(n>=127&&n<160)});
}
const osName=()=>typeof navigator==="undefined"?"":navigator.platform||navigator.userAgent;
// Linux では、足りない部品を入れれば残せる。その名前まで案内する
export const noVaultKey=()=>/Linux/i.test(osName())?"devices.noVaultLinux":"devices.noVault";
export function initialPcLabel(){
  try{
    const saved=localStorage.getItem(pcLabelKey)?.trim();
    if(saved&&isPcLabel(saved))return saved;
  }catch{console.warn("PC名を読み込めないため初期名を使います")}
  const os=osName();
  if(/Mac/i.test(os))return "Mac";
  if(/Win/i.test(os))return getLocale()==="ja"?"Windows の PC":"Windows PC";
  if(/Linux/i.test(os))return getLocale()==="ja"?"Linux の PC":"Linux PC";
  return "PC";
}
export async function signInOwner(label:string,desktop=false){
  return attempt("begin",async()=>{
    const {host,code}=await native<{host:string;code:string}>("begin",{label});
    if(isPcLabel(label.trim())){
      try{localStorage.setItem(pcLabelKey,label.trim())}
      catch{console.warn("次回用のPC名を保存できませんでした")}
    }
    set({profile:{phase:"new",host,grants:[]},number:code,notice:undefined,removed:false});
    await enterAccount(desktop)
  });
}
export async function confirmAccount(){
  return attempt("accept",async()=>{
    if(ui.profile?.phase!=="matched"||!ui.profile.code)no();
    const now=epoch;
    const result=await native<Pick<Info,"host"|"kept"|"noVault">>("accept",{code:ui.profile?.code});
    if(now!==epoch)return;
    if(result?.kept&&result.host){
      set({profile:{phase:"paired",host:result.host,kept:true,grants:[]},number:undefined});
    }else if(result?.noVault&&ui.info)set({info:{...ui.info,noVault:true}});
    await refreshOwner(true)
  });
}
async function programInfo(){
  const now=epoch;
  const result=await native<Pick<Info,"installed"|"supported">>("programInfo");
  if(now===epoch&&ui.info&&ui.profile?.direct)set({info:{...ui.info,installed:result.installed,supported:result.supported}});
}
export function checkProgram(){
  if(ui.profile?.direct&&!ui.share)return attempt("programInfo",programInfo);
}
export async function installProgram(){
  return attempt("install",async()=>{
    await native("install");
    await programInfo();
  });
}
export async function readTailAddress(){
  if(!ui.profile?.limits?.outside||ui.profile.phase!=="paired"||ui.share||ui.busy)return no();
  const value=await native<string>("tailInfo");
  if(!value||typeof value!=="string")return no();
  return value;
}
export async function startSharing(target:string,terminal:boolean,file?:string,notify=false,tail?:string,direct=false){
  return attempt("share",async()=>{
    const context=source?.();
    const access=context&&ownerAccess(context.office);
    if(!target||!access||!context||ownerTarget(context.office)!==target)return no();
    const ask=autoLevelOf(context.office)==="ask";
    if(ui.profile?.limits?.askOnly&&!ask)return no();
    await share({target,terminal,file,notify,access,tail,relay:!tail&&!direct},ask,direct);
  });
}
/** この PC の会話を、RUNner でも使えるようにする。開いている会話には左右されない（会話ごとの制限は OfficeDesk が見る）。 */
export function shareDesk(){
  return attempt("share",async()=>{
    if(!conversations?.())return no();
    await share({target:"",terminal:false,notify:false,relay:true,desk:true},true);
    const host=ui.share?.desk&&ui.profile?.host;
    if(host&&keptDesk()!==host)keepDesk(host);
  });
}
async function share({desk,...fields}:Omit<Sharing,"id">,ask:boolean,direct=false){
  const {target,access,tail,notify=false}=fields;
  if(ui.profile?.phase!=="paired"||ui.profile.closing||ui.profile.limits?.remote==="off"||(direct&&!ui.profile.direct)||
      (tail!==undefined&&(!tail||!ui.profile.limits?.outside)))return no();
  const now=++epoch;
  const id=crypto.randomUUID();
  const {listen}=await import("@tauri-apps/api/event");
  const remove=await listen<Message>("owner-link://request",e=>{if(now===epoch)void receive(e.payload)});
  try{
    if(epoch!==now) {remove();return}
    release=remove;
    let awake=true;
    try{awake=localStorage.getItem(SHARE_AWAKE_KEY)!=="0"}catch{console.warn("スリープ設定を読み込めませんでした")}
    again.since=0;
    set({share:{id,...fields,...(desk?{desk}:{})},notice:undefined,retrying:false,keptOffline:false,relayReady:false,relayClosed:false,notify,awake});
    await native("share",{scope:id,notify,ask,tail,...(direct?{direct:true}:{})});
    if(epoch!==now)return;
    const latest=source?.();
    if(!desk&&(!latest||ownerTarget(latest.office)!==target||ownerAccess(latest.office)!==access)){await disconnect(false,t("devices.moved"));return}
    if(ui.share?.relay)await startRelay(ui.share,now);
    else await refreshOwner(true);
  }catch(e){remove();if(epoch===now){closeConnection();set({share:undefined})}throw e}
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
    keepDesk();
    forgetAutoJoin();
    set({deskAuto:false});
    if(ui.share?.relay){closeConnection();set({share:undefined,retrying:false})}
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
  set({deskKept:!!keptDesk()});
  const interval=window.setInterval(()=>{
    void resumeDesk();
    if(!ui.profile)return;
    const context=source?.();
    if(ui.share&&!ui.share.desk&&(!context||ui.share.access!==ownerAccess(context.office))) {void disconnect(false,t("devices.moved"));return;}
    // 画面を閉じたままでも、組織の変更・切断は次の確認で届く。時計が戻ったときは待たずに確かめる。
    const age=Date.now()-checkedAt;
    if(age<0||age>=checkEvery(ui,Math.abs(Date.now()-lively),missed,!!ui.share?.relay)-500)void refreshOwner()
  },4000);
  // 窓を切り替えるたびには聞かない。しばらく離れていたときだけ確かめる。
  const resume=()=>{if(document.visibilityState==="visible"&&Math.abs(Date.now()-checkedAt)>=(ui.share?10_000:120_000))void refreshOwner()};
  // 電波が戻ったら、待ち時間を飛ばしてつなぎ直す。切れたり戻ったりが続く間は、待ち時間どおりに試す
  const online=()=>{
    if(Math.abs(Date.now()-again.hurried)<STEADY)return;
    again.hurried=Date.now();
    void retryDesk();
  };
  document.addEventListener("visibilitychange",resume);
  window.addEventListener("focus",resume);
  window.addEventListener("online",online);
  return ()=>{
    window.clearInterval(interval);
    document.removeEventListener("visibilitychange",resume);
    window.removeEventListener("focus",resume);
    window.removeEventListener("online",online);
  };
}
