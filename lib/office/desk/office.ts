import { agentName, agentTitle, numberAgents } from "../agents";
import { autoLevelOf, canDirect, canTakeInstruction, emptyRun, leadOf } from "../engine";
import { groupProjects, canSeparate } from "../projects";
import { containsManual, shareable } from "../shareable";
import { repairRun, savedConversation } from "../store";
import { buildOffice, OFFICE_TEMPLATES } from "../templates";
import { deskQuestion, ownerAccess, ownerTarget, shownTitle, type OwnerContext } from "../owner-view";
import { chatIdOf, ROW_TEXT, SEND_TEXT, type AnyTable, type ChatRow, type DeskHead, type DoCall, type DoOp, type ListRow, type Watch, type Why } from "../../remote/desk/contract";
import type { Office, OfficeRun } from "../types";
import { getLocale } from "../../i18n";
import { UNICREW_VERSION } from "../../whatsnew";

export type DeskSource = {
  list: () => Office[];
  observe: (office: Office) => OwnerContext | undefined;
  running: () => number;
  resume: (office: Office, saved: string | null, text: string) => boolean;
  create: (owner: Office, next: Office, text: string) => boolean;
};
type Selected = { office: Office; run: OfficeRun; live?: OwnerContext; saved?: string | null };
const clean = (o: Office, value: string) => shareable(value, 200000) && !containsManual(o,value);
const hidden = () => getLocale()==="en" ? "Visible on PC only" : "PCでのみ表示";
const visible = (o:Office,text:string) => clean(o,text) ? text : hidden();
const allowed = (text: unknown): text is string => typeof text==="string" && !!text.trim() && shareable(text,SEND_TEXT) && !/^\s*\//.test(text);
const safe = (o:Office) => !o.legacy && !!o.workspace && !!ownerTarget(o) && !!ownerAccess(o);
const idOf = (x: unknown): x is string => typeof x==="string" && /^[\w-]{1,120}$/.test(x) && !Object.hasOwn(Object.prototype,x);
const count = (n:number, max:number) => Number.isInteger(n) && n>0 ? Math.min(n,max) : 0;

export function teamOffice(source:Office, command:string, text:string, solo=false) {
  const lead=leadOf(source)!;
  const basic=OFFICE_TEMPLATES[0];
  const template={...basic,staff:solo?[basic.staff[0]]:[...basic.staff,{...basic.staff[1],
    manual:getLocale()==="en"?"Check the result independently and report any omissions.":"結果を独立に確かめ、抜けや食い違いを報告する。"}]};
  const office=buildOffice({name:text.trim().split(/\r?\n/)[0].slice(0,64),workspace:source.workspace,provider:lead.provider,template});
  const staff=office.staff.map((s,i)=>{
    const from=i ? source.staff.filter(a=>!a.lead)[i-1]??lead : lead;
    return {...s,provider:from.provider,model:from.model,cliProfile:from.cliProfile};
  });
  return numberAgents({...office,id:chatIdOf(command),staff,autoLevel:"ask",autoMode:false,agentNumbers:{}});
}

// 印の中身（作業場所、許可の対象、依頼の世代）は PC のメモリだけに置く。
export class OfficeDesk {
  private marks = new Map<string,{value:string;id:string}>();
  private sent = new Map<string,string>();
  private mark(key:string,value:string) {
    const prev=this.marks.get(key);
    if(prev?.value===value)return prev.id;
    const id=crypto.randomUUID(); this.marks.set(key,{id,value}); return id;
  }
  constructor(private current:()=>OwnerContext|undefined,private canControl:()=>boolean,private askOnly:()=>boolean) {}
  private roster() {
    const host=this.current();
    if(!host?.desk || host.run.deviceMove)return [];
    return host.desk.list().filter(o=>idOf(o.id)&&!o.legacy&&!!o.workspace&&!!leadOf(o));
  }
  private saved(office:Office,saved:string|null|undefined):Selected|undefined {
    if(saved===undefined)return;
    try {
      const run=saved===null?emptyRun(office):repairRun(JSON.parse(saved),office);
      if(run&&!run.deviceMove&&run.officeId===office.id)return {office,run,saved};
    }catch{return}
  }
  private select(office:Office):Selected|undefined {
    const host=this.current();
    if(!host?.desk)return;
    const live=office.id===host.office.id?host:host.desk.observe(office);
    if(live)return live.run.deviceMove || live.office!==office ? undefined : {office,run:live.run,live};
    return this.saved(office,savedConversation(office));
  }
  // 一覧の毎秒の更新で、停止中の全会話を毎回復元しない。端末の線を閉じれば控えも手放す。
  // 本文の取得・操作には使わない。別窓の保存、実行再開、表示言語の変更もその場で反映する。
  private summaries=new WeakMap<Office,{raw:string|null;locale:string;row:ListRow}>();
  private summary(office:Office,project:string,host:OwnerContext) {
    const live=office.id===host.office.id?host:host.desk?.observe(office);
    if(live&&(live.run.deviceMove||live.office!==office))return;
    const raw=live?undefined:savedConversation(office);
    const locale=getLocale();
    const cached=this.summaries.get(office);
    if(cached&&cached.raw===raw&&cached.locale===locale&&cached.row.project===project)return cached.row;
    this.summaries.delete(office);
    const run=live?.run??this.saved(office,raw)?.run;
    if(!run)return;
    const asks=run.permissions.length+Number(!!run.approval);
    const state=asks?"waiting":run.busy?"working":"idle";
    const row:ListRow={project,section:state==="idle"?"active":state,state,asks,
      at:run.log.at(-1)?.at??office.updatedAt,title:visible(office,shownTitle(office,run)),agents:office.staff.map(s=>s.provider)};
    if(raw!==undefined)this.summaries.set(office,{raw,locale,row});
    return row;
  }
  private project(o:Office){
    const path=o.worktree?.source??o.workspace;
    return this.mark("p:"+path,path??"");
  }
  private isWritable(o:Office) {return this.canControl() && (!this.askOnly()||autoLevelOf(o)==="ask") && safe(o)}
  private turn({office,run}:Selected) {
    return this.mark("t:"+office.id, JSON.stringify([ownerTarget(office),ownerAccess(office),run.busy,
      Object.values(run.staff).map(r=>[r.turnSource,r.started,r.status]),run.pending,run.pausedRequests]));
  }
  private rows({office:o,run}:Selected) {
    const rows:Record<string,ChatRow>=Object.create(null);
    const lead=leadOf(o)!;
    for(const row of run.log){
      if(!idOf(row.id)||row.kind==="system"||row.workOnly||!row.text.trim())continue;
      const hide=!!row.privateQuote||!clean(o,row.text);
      const base={text:hide?hidden():row.text.slice(0,ROW_TEXT),at:row.at,...(hide?{hidden:true as const}:row.text.length>ROW_TEXT?{cut:true as const}:{})};
      rows[row.id]=row.kind==="boss"?{...base,kind:"me"}:{...base,kind:"say",by:agentName(o,lead),...(row.stopped?{stopped:true}:{})};
    }
    // 担当の全文は本人がその担当を開いたときだけ渡す。会話には受け渡しの時点を載せる。
    for(const staff of o.staff){
      if(staff.lead)continue;
      for(const line of run.threads?.[staff.id]??[]){
        if(!idOf(line.id)||(line.role!=="in"&&line.role!=="out"))continue;
        rows["job:"+line.id]={kind:"job",staff:staff.id,name:agentName(o,staff),at:line.at,
          phase:line.role==="in"?"given":line.stopped?"stopped":"reported",
          title:line.role==="in"&&!line.privateQuote?visible(o,line.text).slice(0,60):""};
      }
    }
    const draft=run.staff[lead.id]?.draft??"";
    const part=draft.slice(0,Math.max(0,draft.lastIndexOf("\n")));
    if(run.busy&&part.trim()&&clean(o,draft))rows["open:"+lead.id]={kind:"say",text:part.slice(0,ROW_TEXT),at:run.log.at(-1)?.at??o.updatedAt,by:agentName(o,lead),open:true};
    return Object.fromEntries(Object.entries(rows).sort(([,a],[,b])=>a.at-b.at));
  }
  table(what:Watch):AnyTable|undefined {
    const host=this.current(); if(!host?.desk)return;
    const list=this.roster();
    const control=this.canControl();
    if(what.ch==="desk"){
      const lead=leadOf(host.office); if(!lead)return;
      const projects=groupProjects(list).map(({conversations,workspace})=>({id:this.project(conversations[0]),name:visible(conversations[0],workspace?.split(/[\\/]/).filter(Boolean).pop()??"–")}));
      const dos:DoOp[]=control?["chat.start","chat.send","chat.stop","chat.answer","member.tell"]:[];
      const head:DeskHead={name:"UNICREW",app:UNICREW_VERSION,lang:getLocale()==="en"?"en":"ja",control,projects,dos,reads:["list.find","chat.member","chat.text","chat.older"],
        agents:[{provider:lead.provider,name:agentTitle(lead.provider),ready:null,models:[],files:null}],
        start:{project:this.project(host.office),agent:{provider:lead.provider},level:"ask",team:"auto"},most:"ask",sure:{},running:{now:host.desk.running(),max:4}};
      return {head,order:[],rows:{}};
    }
    if(what.ch==="list"&&count(what.limit,250)){
      const rows:Record<string,ListRow>=Object.create(null);
      const counts:Partial<Record<ListRow["section"],number>>={}; let waiting=0;
      for(const office of list){
        const project=this.project(office);
        if(what.project&&what.project!==project)continue;
        const row=this.summary(office,project,host);if(!row)continue;
        const {section,asks=0}=row;
        waiting+=asks;counts[section]=(counts[section]??0)+1;
        if(what.sections&&!what.sections.includes(section))continue;
        rows[office.id]=row;
      }
      const ids=Object.keys(rows).sort((a,b)=>rows[b].at-rows[a].at);
      const order=ids.slice(0,count(what.limit,250));
      return {head:{counts,waiting,more:ids.length>order.length},order,rows:Object.fromEntries(order.map(id=>[id,rows[id]]))};
    }
    if(what.ch!=="chat"||!count(what.limit,400))return;
    const o=list.find(o=>o.id===what.id);
    const item=o&&this.select(o); if(!o||!item)return;
    const {run,live}=item,lead=leadOf(o)!;
    const writable=this.isWritable(o) && (live?live.reachable??live.available:canSeparate(run));
    const q=deskQuestion(o,run,shareable);
    const answerable=!!(writable&&live&&q?.canAnswer);
    const send=writable&&!q&&canTakeInstruction(run,o);
    const can:DoOp[]=[];
    if(send)can.push("chat.send");
    if(answerable)can.push("chat.answer");
    if(writable&&run.busy&&live)can.push("chat.stop");
    const all=this.rows(item), ids=Object.keys(all),order=ids.slice(-count(what.limit,400));
    const team=o.staff.filter(s=>!s.lead).map(s=>{
      const rt=run.staff[s.id],tell=!!(live&&writable&&canDirect(run,o,s.id));
      if(tell&&!can.includes("member.tell"))can.push("member.tell");
      // 子の指示・出力・提供元の識別子はPCに残し、呼出順と状態だけ同期する。
      const kids=Object.values(rt?.tools??{}).filter(t=>["Agent","Task","spawn_agent"].includes(t.name)).map((t,i)=>({
        id:"child-"+i,name:(getLocale()==="en"?"Subagent ":"子の担当 ")+(i+1),
        state:t.error?"failed" as const:t.done?"done" as const:rt.status==="working"?"working" as const:"stopped" as const,
      }));
      return {id:s.id,name:agentName(o,s),agent:{provider:s.provider},state:rt?.status==="done"?"reported" as const:rt?.status??"idle",
        ...(kids.length?{kids}:{}),
        job:rt?.job?visible(o,rt.job):undefined,said:rt?.said?visible(o,rt.said).slice(0,200):undefined,can:tell?["member.tell" as const]:[]};
    });
    this.sent.set(o.id,JSON.stringify([ownerTarget(o),ownerAccess(o)]));
    return {head:{title:visible(o,shownTitle(o,run)),project:this.project(o),agent:{provider:lead.provider,name:agentName(o,lead)},level:autoLevelOf(o),
      send:send?run.busy?"queue":"now":"no",busy:run.busy,hold:!control?"view_only":q?"asking":!send?"pc_only":undefined,turn:this.turn(item),can,files:null,
      team,asks:q?[{type:"permission",id:this.mark("q:"+o.id,q.mark),by:agentName(o,lead),at:run.permissions[0]?.at??run.approval?.at??0,can:answerable,tool:"",text:q.text,note:false}]:[],
      older:order.length<ids.length},order,rows:Object.fromEntries(order.map(id=>[id,all[id]]))};
  }
  read(op:string,args:Record<string,unknown>) {
    if(op==="list.find"&&typeof args.q==="string"&&args.q.trim()){
      const q=args.q.toLowerCase(),rows=[];
      for(const o of this.roster()){
        if(args.project&&this.project(o)!==args.project)continue;
        const item=this.select(o);if(!item)continue;
        const title=visible(o,shownTitle(o,item.run));
        const hit=Object.entries(this.rows(item)).find(([,v])=>"text" in v&&v.text.toLowerCase().includes(q));
        if(hit||title.toLowerCase().includes(q))rows.push({id:o.id,title,row:hit?.[0],text:hit&&"text" in hit[1]?hit[1].text.slice(0,240):"",at:hit?.[1].at??o.updatedAt});
        if(rows.length>=count(Number(args.limit),100))break;
      }
      return {rows};
    }
    const o=this.roster().find(o=>o.id===args.id),item=o&&this.select(o);
    if(!item||!o)return;
    if(op==="chat.member" && idOf(args.staff)&&o.staff.some(s=>!s.lead&&s.id===args.staff)){
      const rows=(item.run.threads?.[args.staff]??[]).filter(l=>l.role!=="tool"&&l.role!=="system");
      const end=args.before?rows.findIndex(l=>l.id===args.before):rows.length;
      if(end<0)return;
      const begin=Math.max(0,end-count(Number(args.limit),100));
      return {older:begin>0,rows:rows.slice(begin,end).map(l=>({id:l.id,at:l.at,from:l.role==="in"?"lead":l.role==="direct"?"me":"member",text:l.privateQuote?hidden():visible(o,l.text)}))};
    }
    if(op==="chat.text"){
      const r=item.run.log.find(l=>l.id===args.row&&l.kind!=="system"&&!l.workOnly&&!l.privateQuote);
      if(r&&clean(o,r.text))return {text:r.text};
    }
    if(op==="chat.older"){
      const rows=this.rows(item),keys=Object.keys(rows),end=keys.indexOf(String(args.before));if(end<0)return;
      const start=Math.max(0,end-count(Number(args.limit),100)),order=keys.slice(start,end);
      return {order,rows:Object.fromEntries(order.map(k=>[k,rows[k]])),older:start>0};
    }
  }
  // ここからPCの入力口まで同期で通す。失効・別画面への移動の隙に別の仕事を動かさない。
  act(cmd:string,call:DoCall):Why|undefined {
    const host=this.current(), source=host?.desk;
    if(!host||!source||!this.canControl())return "view_only";
    if(!call?.args||typeof call.args!=="object")return "bad";
    if(call.op==="chat.start"){
      const a=call.args;
      if(!allowed(a.text)||a.files?.length||a.plan||a.level&&a.level!=="ask"||a.agent&&(a.agent.provider!==leadOf(host.office)?.provider||a.agent.model||a.agent.account||a.agent.effort))return "bad";
      const list=this.roster();
      if(list.some(o=>o.id===chatIdOf(cmd)))return "changed";
      const office=a.project===null?host.office:list.find(o=>this.project(o)===a.project&&!o.worktree);
      if(!office||!safe(office)||office.worktree||!host.available||source.running()>=4)return "pc_only";
      return source.create(host.office,teamOffice(office,cmd,a.text,a.team==="one"),a.text.trim())?undefined:"failed";
    }
    if(!("id" in call.args))return "old";
    const o=this.roster().find(o=>"id" in call.args&&o.id===call.args.id),item=o&&this.select(o);
    if(!o||!item)return "gone";
    if(!this.isWritable(o)||this.sent.get(o.id)!==JSON.stringify([ownerTarget(o),ownerAccess(o)]))return "changed";
    const {run,live}=item;
    if(live&&!(live.reachable??live.available))return "pc_only";
    let ok=false;
    const at=Date.now(), q=deskQuestion(o,run,shareable);
    switch(call.op){
      case "chat.send":{
        const {text,files,plan}=call.args;
        if(!allowed(text)||files?.length||plan)return "bad";
        if(q||!canTakeInstruction(run,o))return "asking";
        ok=live?live.dispatch({t:"boss",text:text.trim(),at}):item.saved!==undefined&&source.resume(o,item.saved,text.trim());
        break;
      }
      case "chat.stop":
        ok=!!live&&run.busy&&call.args.turn===this.turn(item)&&live.dispatch({t:"stop",at});break;
      case "member.tell":{
        const {text,staff}=call.args;
        ok=!!live&&allowed(text)&&canDirect(run,o,staff)&&live.dispatch({t:"direct",staffId:staff,text:text.trim(),at});break;
      }
      case "chat.answer":{
        const {answer,ask}=call.args;
        if(!live||!q?.canAnswer||this.mark("q:"+o.id,q.mark)!==ask||!answer||!["allow","deny"].includes(answer.kind))return "changed";
        const allow=answer.kind==="allow";
        ok=live.dispatch(q.approval?{t:"approve",approvalId:q.id,ok:allow,comment:"",at}:{t:"permission",askId:q.id,allow,at});break;
      }
      default:return "old";
    }
    return ok?undefined:"changed";
  }
}
