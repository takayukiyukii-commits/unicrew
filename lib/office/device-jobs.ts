// 本人のPC同士で、新しい会話を一度だけ始める。選んだ相手の状態が不明なときに別のPCへ送り直さない。
import { withRoutineTurn } from "../routine-delivery";
import { candidates, capacity, inspectHome, matches, preference, projectKey, ready, sameHome, validTask,
  type Candidate, type Home, type Remote, type Task } from "./device-capacity";
import { activePeer, isTicket } from "./device-move";
import { transferState } from "./device-transfer";
import { bindJob, hideDevices, listPeers, ownerStatus, sendJob, showTransfer,
  type Grant, type JobReply, type JobRequest, type LinkedPC } from "./owner-link";
import { ownerAccess, ownerTarget, type OwnerContext } from "./owner-view";
import { newOffice } from "./paired-job";
import { loadOffices } from "./store";

type Sample={home:Home;receipt:string;project:string;until:number;weight:number};
export type Route=Sample & {task:Task;rows:Candidate[];skipped:number};
type Offer=Sample & {remote:Remote;key:string;sender:string};
type Arrival=Offer & {task:Task};
type Answer="received"|"refused"|"pending"|"missing";
type Sent={host:string;link:string;receipt:string;until:number;result:Answer;label:string;checking?:boolean};
type Result="started"|"declined"|"failed"|"expired"|"unknown";
type State={chosen?:{home:Home;weight:number};incoming?:Arrival;sent?:Sent;notice?:Result;busy?:boolean;route?:Route};
const offers=new Map<string,Offer>();
const replies=new Map<string,{result:Answer;until:number}>();
const listeners=new Set<()=>void>();
const no:JobReply={status:"refused"};
let state:State={};
const set=(values:Partial<State>)=>{state={...state,...values};for(const fn of listeners)fn()};
export function watchJobs(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
export function jobs(){return state}
export function weightHere(home=inspectHome()){
  const p=state.chosen;
  return p&&sameHome(p.home,home)?p.weight:0;
}
export function chooseWeight(home:Home,weight:number){
  if(!state.busy&&(weight===0||(preference(weight)&&sameHome(home,inspectHome())))){
    offers.clear();
    set({chosen:weight?{home,weight}:undefined,route:undefined});
    if(state.incoming)declineJob();
  }
}
const available=()=>!transferState().busy&&!transferState().input&&!transferState().outgoing;
function allowed(offer:Offer){
  return available()&&offer.until>Date.now()&&weightHere(offer.home)===offer.weight&&!!ready(offer.home,offer.remote);
}
function reply(job:Arrival,result:Answer){
  replies.set(job.key,{result,until:Date.now()+1800000});
  if(state.incoming===job)set({incoming:undefined});
}

async function incoming(msg:JobRequest,ctx:OwnerContext,grant:Grant):Promise<JobReply>{
  if(grant.access!=="transfer"||grant.state!=="active"||!isTicket(msg.receipt))return no;
  const key=grant.id+"."+msg.receipt;
  const prior=replies.get(key);
  if(prior)return {status:prior.result};
  if(state.incoming?.key===key)return {status:"pending"};
  if(msg.action==="assignmentState")return {status:"missing"};
  if(state.busy||state.incoming||!available())return no;
  if(msg.action==="capacity"){
    const scope=ownerStatus().share?.id,home=inspectHome(ctx);
    const weight=weightHere(home);
    if(!scope||!home||!weight||home.provider!==msg.provider||!Number.isFinite(Date.parse(grant.expires)))return no;
    const remote={grant:grant.id,scope};
    const before=state.chosen;
    const until=Math.min(Date.now()+120000,Date.parse(grant.expires));
    const offer:Offer={home,remote,key,project:msg.project,weight,sender:grant.name+" · "+grant.id.slice(-6),receipt:msg.receipt,until};
    if(!allowed(offer))return no;
    const [project,stats]=await Promise.all([projectKey(home,msg.receipt,true,remote),capacity(weight)]);
    if(before!==state.chosen||state.busy||state.incoming||!stats||project!==msg.project||!allowed(offer))return no;
    // 同じ端末からの最新の照合だけを短時間、有効にする。
    offers.set(grant.id,offer);
    return stats;
  }
  const offer=offers.get(grant.id);
  if(offer?.key!==key||!allowed(offer)||!validTask(msg,ctx.office))return no;
  offers.delete(grant.id);
  const job={...offer,task:{title:msg.title,text:msg.text}};
  set({incoming:job,notice:undefined});
  showTransfer();
  return {status:"pending"};
}

export function declineJob(){
  const job=state.incoming;
  if(job&&!state.busy){reply(job,"refused");set({notice:"declined"})}
}

async function start(sample:Sample,task:Task,valid:()=>boolean,remote?:Remote){
  const {home,receipt}=sample;
  const current=ready(home,remote);
  if(!current||!valid()||!validTask(task,current.office))return false;
  const id=crypto.randomUUID().replaceAll("-","").slice(0,24);
  const fresh=newOffice(current,id,undefined,task.title);
  if(!fresh||fresh.staff.length!==1||fresh.staff.some(s=>s.manual)||!ownerTarget(fresh))return false;
  const access=ownerAccess(fresh);
  if(!access)return false;
  // 端末の設定画面がキーボード操作を止めている間は通常の会話開始も止まる。一度閉じてから再確認。
  hideDevices();
  if(await projectKey(home,receipt,true,remote)!==sample.project)return false;
  return withRoutineTurn(opened=>{
    const ctx=ready(home,remote);
    if(!ctx?.available||!valid()||!available()||ownerStatus().open||Date.now()>=sample.until||
       opened?.filter(s=>s===ctx.office.id).length!==1||ownerAccess(fresh)!==access||
       loadOffices().some(o=>o.id===id||o.name===task.title)||!validTask(task,ctx.office))return false;
    return ctx.launch?.(ctx.office,[{office:fresh,text:task.text,notify:true}])?.[0]===true;
  });
}

export async function acceptJob(job:Arrival){
  if(state.incoming!==job||state.busy)return;
  set({busy:true});
  try{
    const ok=await start(job,job.task,()=>state.incoming===job&&allowed(job),job.remote);
    reply(job,ok?"received":"refused");
    set({notice:ok?"started":"failed"});
  }catch(error){
    console.warn("受け取った仕事の開始を確認できませんでした",error instanceof Error?error.name:"job");
    reply(job,"missing");
    set({notice:"unknown"});
  }finally{set({busy:false});showTransfer()}
}

export async function findPCs(task:Task){
  const home=inspectHome(),ctx=home&&ready(home);
  if(!home||!ctx||state.busy||state.incoming||state.sent||!available()||!validTask(task,ctx.office))return;
  const weight=weightHere(home),receipt=crypto.randomUUID();
  const until=Date.now()+90000;
  set({busy:true,route:undefined,notice:undefined});
  try{
    const project=await projectKey(home,receipt,false);
    const peers=(await listPeers()).filter(activePeer);
    const rows:Candidate[]=[];
    let skipped=0;
    if(weight){
      try{
        const [local,check]=await Promise.all([capacity(weight),projectKey(home,receipt,true)]);
        if(local&&check===project)rows.push(local);else skipped++;
      }catch{skipped++}
    }
    for(const peer of peers){
      if(!peer.link||!ready(home)||!ownerStatus().open||Date.now()>=until)return;
      try{
        const result=await sendJob(peer.link,{action:"capacity",receipt,project,provider:home.provider});
        if(result.status==="ready")rows.push({...result,peer});else skipped++;
      }catch{skipped++}
    }
    if(!ready(home)||state.incoming||!ownerStatus().open||Date.now()>=until)return;
    const ordered=candidates(rows);
    const route={home,project,receipt,task:{...task},rows:ordered,weight,until,skipped:skipped+rows.length-ordered.length};
    set({route});
    return route;
  }finally{set({busy:false})}
}

export function discardRoute(){if(!state.busy)set({route:undefined})}
function settle(s:Sent,result:Answer){
  if(state.sent?.receipt===s.receipt)set({sent:{...s,result,checking:false}});
}
export function clearDelivery(){
  if(!state.busy&&state.sent&&!state.sent.checking&&state.sent.result!=="pending")set({sent:undefined});
  if(!state.busy)set({notice:undefined});
}
export async function checkJob(){
  const s=state.sent;
  if(!s||state.busy||s.checking||s.host!==ownerStatus().profile?.host||
     !["pending","missing"].includes(s.result))return;
  if(s.until<=Date.now()){settle(s,"missing");return}
  set({sent:{...s,checking:true}});
  try{
    const res=await sendJob(s.link,{action:"assignmentState",receipt:s.receipt});
    settle(s,res.status==="ready"?"missing":res.status);
  }catch(error){
    console.warn("選んだPCで開始できたか確認できませんでした",error instanceof Error?error.name:"job");
    settle(s,"missing");
  }
}
export async function assignJob(plan:Route){
  if(state.route!==plan||state.busy||state.incoming||state.sent||!plan.rows.length)return;
  const target=plan.rows[0],{home,receipt,project,task}=plan;
  const valid=()=>!!ready(home)&&available()&&plan.until>Date.now()&&weightHere(home)===plan.weight;
  set({busy:true,route:undefined,notice:undefined});
  try{
    if(!valid()||!candidates([target]).length)throw Error("JOB_CHANGED");
    const peer=target.peer;
    if(!peer){
      const ok=await start(plan,task,valid);
      set({notice:ok?"started":"failed"});
      return;
    }
    if(!peer.link||!(await listPeers()).some(p=>matches(p,peer))||!valid()||
       await projectKey(home,receipt,false)!==project||!ownerStatus().open||!valid()||
       !validTask(task,ready(home)!.office)||!activePeer(peer))throw Error("JOB_CHANGED");
    const sent:Sent={host:home.host,receipt,link:peer.link,label:peer.label+" · "+peer.link.slice(-6),
      until:Math.min(Date.parse(peer.expires!),Date.now()+180000),result:"pending"};
    set({sent});
    const res=await sendJob(peer.link,{action:"assignment",receipt,title:task.title,text:task.text});
    settle(sent,res.status==="ready"?"missing":res.status);
  }catch(error){
    console.warn("振り分けの結果を確認できませんでした",error instanceof Error?error.name:"job");
    const sent=jobs().sent;
    if(sent?.receipt===receipt)settle(sent,"missing");
    else set({notice:target.peer?"failed":"unknown"});
  }finally{set({busy:false});if(!target.peer)showTransfer()}
}

export function maintainJobs(){
  const stop=bindJob(incoming);
  const id=window.setInterval(()=>{
    const profile=ownerStatus().profile;
    const now=Date.now();
    for(const [k,v] of replies)if(v.until<=now)replies.delete(k);
    for(const [k,v] of offers)if(v.until<=now)offers.delete(k);
    if(state.busy)return;
    if(state.sent&&profile?.host!==state.sent.host)set({sent:undefined});
    if(state.chosen&&(profile?.host!==state.chosen.home.host||profile?.limits?.remote!=="control")){
      offers.clear();set({chosen:undefined});
    }
    if(state.route&&(state.route.until<=now||!ownerStatus().open))set({route:undefined,notice:"expired"});
    if(state.incoming&&!allowed(state.incoming)){
      reply(state.incoming,"refused");set({notice:"expired"});
    }
    if(state.sent?.result==="pending")void checkJob();
  },3500);
  return ()=>{window.clearInterval(id);stop()};
}
