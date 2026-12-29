import { OfficeDesk } from "../../office/desk/office";
import type { OwnerContext } from "../../office/owner-view";
import { MAX_DOWN_BYTES, MAX_WATCH, PART_BYTES, type AnyTable, type DoCall, type Watch } from "./contract";

type Native=(command:string,args:Record<string,unknown>)=>Promise<unknown>;
type Sub=Watch&{sub:string};
type Peer={conn:string;opened:number;device:string;control:boolean};
type Event=Peer&{scope:string;msg?:{t:"watch";on:Sub[]}|{t:"read";id:string;op:string;args:Record<string,unknown>};request?:{action:"do";id:string;call:DoCall};ticket?:string};
type Page={sub:Sub;n:number;last?:AnyTable};
type Line=Peer&{pages:Map<string,Page>;desk:OfficeDesk;busy:boolean;seen:number;beat:number;refused?:boolean};
const key=(s:unknown)=>typeof s==="string"&&/^[\w-]{43}$/.test(s);
const uuid=(s:unknown)=>typeof s==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(s);
export function deskCode(device:string) {
  const raw=atob(device.replaceAll("-","+").replaceAll("_","/")+"=");
  const digits=String(new DataView(Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer).getUint32(0)%1_000_000).padStart(6,"0");
  return digits.slice(0,3)+" "+digits.slice(3);
}
export type DeskAsk={device:string;code:string;until:number;control:boolean;answer:(allowed:boolean)=>void};
type Access={control:boolean;askOnly:boolean;active:boolean};
const valid=(s:Sub)=>s&&typeof s.sub==="string"&&/^[a-zA-Z0-9]{1,16}$/.test(s.sub)&&
  (s.ch==="desk"||((s.ch==="list"&&(!s.sections||Array.isArray(s.sections)))||(s.ch==="chat"&&typeof s.id==="string"))&&Number.isInteger(s.limit)&&s.limit>0);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function patch(prev:AnyTable,now:AnyTable){
  const drop=prev.order.filter(id=>!Object.hasOwn(now.rows,id));
  const changed=now.order.filter(id=>!same(now.rows[id],prev.rows[id]));
  const head=!same(prev.head,now.head),order=!same(prev.order,now.order);
  if(!head&&!order&&!changed.length&&!drop.length)return;
  return {...(head&&{head:now.head}),...(order&&{order:now.order}),...(drop.length&&{drop}),
    ...(changed.length&&{set:Object.fromEntries(changed.map(id=>[id,now.rows[id]]))})};
}
export function split(msg:object) {
  const bytes=new TextEncoder().encode(JSON.stringify(msg));
  if(bytes.length>MAX_DOWN_BYTES)throw new Error("too_big");
  if(bytes.length<=PART_BYTES)return [msg];
  const of=Math.ceil(bytes.length/PART_BYTES),id=crypto.randomUUID();
  return Array.from({length:of},(_,i)=>({t:"part",id,i,of,d:btoa(String.fromCharCode(...bytes.subarray(i*PART_BYTES,(i+1)*PART_BYTES)))}));
}

export class DeskBridge {
  private lines=new Map<string,Line>();
  private closed=false;
  private ready="";
  private ask?:DeskAsk;
  private granted=new Map<string,boolean>();
  private changing=false;
  private readonly record:string;
  constructor(private scope:string,host:string,private invoke:Native,private context:()=>OwnerContext|undefined,
    private access:()=>Access, private prompt:(ask?:DeskAsk)=>void) {
    this.record="unicrew.desk.allowed.v1."+host;
    try {
      const data:unknown=JSON.parse(localStorage.getItem(this.record)??"[]");
      if(Array.isArray(data))for(const r of data.slice(0,12))if(Array.isArray(r)&&key(r[0])&&typeof r[1]==="boolean")this.granted.set(r[0],r[1]);
    }catch{this.granted.clear()}
  }
  private remember(){
    try {localStorage.setItem(this.record,JSON.stringify([...this.granted]))}
    catch {console.warn("RUNner の端末の許可は今回だけ有効です")}
  }
  forget(device?:string){
    if(!device||device===this.ask?.device){this.ask=undefined;this.prompt()}
    if(device){this.granted.delete(device);this.lines.delete(device)}
    else {this.granted.clear();this.lines.clear()}
    this.remember();
  }
  enroll(device:string,control:boolean){
    if(this.closed||!key(device)||!this.access().active)return;
    if(this.ask?.device===device){this.ask=undefined;this.prompt()}
    this.granted.set(device,control&&this.access().control);this.remember();
  }
  private async send(line:Line,msg:object){
    const {conn,opened,device}=line;
    for(const part of split(msg)){
      if(this.closed||this.lines.get(device)!==line||!this.access().active)return false;
      if(await this.invoke("remote_relay_desk_send",{scope:this.scope,conn,opened,device,msg:part})!==true){
        if(this.lines.get(device)===line)this.lines.delete(device);
        return false;
      }
    }
    return true;
  }
  private allow(line:Line){
    if(this.granted.has(line.device))return true;
    if(line.refused||this.ask&&this.ask.device!==line.device)return false;
    if(!this.ask){
      const {device}=line,until=Date.now()+120000;
      const ask:DeskAsk={device,until,control:line.control&&this.access().control,code:deskCode(device),answer:allow=>{
        if(this.closed||this.ask!==ask)return;
        this.ask=undefined;this.prompt();
        if(!allow||Date.now()>=until||!this.access().active||this.lines.get(device)!==line){
          // 同じ接続の定期通知では再度聞かない。本人の再接続では改めて許可を求める。
          line.refused=true;
          void this.send(line,{t:"access",state:"refused"}).catch(()=>this.lines.delete(device));
          return;
        }
        this.granted.set(device,ask.control);this.remember();
        void this.tick();
      }};
      this.ask=ask;this.prompt(ask);
    }
    return false;
  }
  async receive(input:unknown){
    const e=input as Event;
    if(this.closed||!e||e.scope!==this.scope||!key(e.device)||!this.access().active)return;
    const msg=e.msg;
    let line=this.lines.get(e.device);
    if(!msg){
      if(!e.ticket||e.request?.action!=="do"||!uuid(e.request.id))return;
      let ok=false;
      try {
        if(line?.control&&this.granted.get(e.device)&&await this.invoke("remote_relay_check",{ticket:e.ticket})===true&&
          !this.closed&&this.access().active&&this.access().control&&this.lines.get(e.device)===line&&this.granted.get(e.device)){
          const reason=line.desk.act(e.request.id,e.request.call);ok=!reason;
        }
      } finally {await this.invoke("remote_relay_reply",{ticket:e.ticket,reply:{ok}})}
      if(ok)await this.tick();
      return;
    }
    if(msg.t==="watch"){
      if(!Array.isArray(msg.on)||msg.on.length>MAX_WATCH||!msg.on.every(valid)||new Set(msg.on.map(s=>s.sub)).size!==msg.on.length)return;
      if(!line||line.conn!==e.conn||line.opened!==e.opened||line.control!==e.control){
        if(this.ask?.device===e.device){this.ask=undefined;this.prompt()}
        line={conn:e.conn,opened:e.opened,device:e.device,control:e.control,pages:new Map(),busy:false,seen:Date.now(),beat:0,
          desk:new OfficeDesk(this.context,()=>!!this.granted.get(e.device)&&e.control&&this.access().control,()=>this.access().askOnly)};
        this.lines.set(e.device,line);
      }
      line.seen=Date.now();
      if(!msg.on.length){
        if(this.ask?.device===e.device){this.ask=undefined;this.prompt()}
        this.lines.delete(e.device);return;
      }
      if(!this.allow(line)){
        await this.send(line,{t:"access",state:line.refused?"refused":"waiting",code:deskCode(e.device)});
      }
      const before=line.pages;
      line.pages=new Map(msg.on.map(s=>[s.sub,same(before.get(s.sub)?.sub,s)?before.get(s.sub)!:{sub:s,n:0}]));
      if(this.granted.has(e.device))await this.tick();
    }else if(msg.t==="read"&&line&&line.conn===e.conn&&line.opened===e.opened&&this.granted.has(e.device)&&uuid(msg.id)&&msg.args){
      const data=line.desk.read(msg.op,msg.args);
      await this.send(line,data?{t:"reply",id:msg.id,ok:true,data}:{t:"reply",id:msg.id,ok:false,why:"gone"});
    }
  }
  async tick(){
    if(this.closed||this.changing)return;
    const {active,control}=this.access();
    if(!active)return;
    if(this.ask&&Date.now()>=this.ask.until)this.ask.answer(false);
    if(String(control)!==this.ready){
      this.changing=true;
      try{
        await this.invoke("remote_relay_share",{shared:[{conv:this.scope,jobs:["desk_v1"],control}]});
        this.ready=String(control);
      }finally{this.changing=false}
    }
    for(const line of this.lines.values()){
      if(!this.granted.has(line.device)||line.busy)continue;
      if(Date.now()-line.seen>45000){this.lines.delete(line.device);continue}
      line.busy=true;
      try{
        for(const p of line.pages.values()){
          if(this.closed||this.lines.get(line.device)!==line||!this.access().active)return;
          // PCで別の画面に切り替えた間は一覧を読めない。購読を残し、復帰後に差分を送る。
          if(!this.context()?.desk)break;
          const state=line.desk.table(p.sub);
          if(!state){
            await this.send(line,{t:"end",sub:p.sub.sub,why:"gone"});line.pages.delete(p.sub.sub);continue;
          }
          const delta=p.last?patch(p.last,state):undefined;
          if(p.last&&!delta)continue;
          if(!await this.send(line,{t:"push",sub:p.sub.sub,n:p.n+1,...(delta?{patch:delta}:{state})}))break;
          p.last=state;p.n++;line.beat=Date.now();
        }
        if(Date.now()-line.beat>=10000){await this.send(line,{t:"beat"});line.beat=Date.now()}
      }finally{line.busy=false}
    }
  }
  async stop(){
    this.closed=true;this.lines.clear();this.prompt();
    await this.invoke("remote_relay_unshare",{conv:this.scope});
  }
}
