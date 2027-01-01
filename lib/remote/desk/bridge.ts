import { OfficeDesk, type DeskRead } from "../../office/desk/office";
import { placePapers } from "../../office/desk/papers";
import { forgetClosed } from "../../office/desk/rows";
import type { DeskSource } from "../../office/desk/source";
import { withRoutineTurn } from "../../routine-delivery";
import { MAX_DOWN_BYTES, MAX_READS, MAX_WATCH, PART_BYTES, type AnyTable, type DoCall, type Watch, type Why } from "./contract";

type Native=(command:string,args:Record<string,unknown>)=>Promise<unknown>;
type Sub=Watch&{sub:string};
type Peer={conn:string;opened:number;device:string;control:boolean};
type Event=Peer&{scope:string;msg?:{t:"watch";on:Sub[]}|{t:"read";id:string;op:string;args:Record<string,unknown>};request?:{action:"do";id:string;call:DoCall};ticket?:string};
type Page={sub:Sub;n:number;last?:AnyTable;failing?:number};
type Line=Peer&{pages:Map<string,Page>;desk:OfficeDesk;busy:boolean;reads:number;seen:number;beat:number;refused?:boolean};
/** 会話の切り替え・保存の途中に届いた指示を待つ時間。窓が指示を受け取る期限（Rust の 8 秒）より短くする。 */
const PAUSE_MS=4000;
/** 覚えておく端末の数。本体（pc.rs の MAX_SAVED_DEVICES）と同じ。サインインし直すたびに1つ増える */
const KEPT=64;
/** 作れない表を、直るのを待たずに終わらせるまでの時間。 */
const BROKEN_MS=5000;
const key=(s:unknown)=>typeof s==="string"&&/^[\w-]{43}$/.test(s);
const uuid=(s:unknown)=>typeof s==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(s);
export function deskCode(device:string) {
  const raw=atob(device.replaceAll("-","+").replaceAll("_","/")+"=");
  const digits=String(new DataView(Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer).getUint32(0)%1_000_000).padStart(6,"0");
  return digits.slice(0,3)+" "+digits.slice(3);
}
/** answer の返り値＝許可できたか（時間が切れた・端末が離れたあとは、許可にならない） */
export type DeskAsk={device:string;code:string;until:number;control:boolean;answer:(allowed:boolean)=>boolean};
/** auto＝本人が PC で「次からは聞かずにつなぐ」を選んでいる。登録ずみの端末に、もう一度は聞かない */
type Access={control:boolean;askOnly:boolean;active:boolean;auto?:boolean};
const valid=(s:Sub)=>s&&typeof s.sub==="string"&&/^[a-zA-Z0-9]{1,16}$/.test(s.sub)&&
  (s.ch==="desk"||((s.ch==="list"&&(!s.sections||Array.isArray(s.sections)))||(s.ch==="chat"&&typeof s.id==="string"))&&Number.isInteger(s.limit)&&s.limit>0);
const same=(a:unknown,b:unknown)=>a===b||JSON.stringify(a)===JSON.stringify(b);
const tooBig=(error:unknown)=>error instanceof Error&&error.message==="too_big";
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
  /** 接続の番号ごと。同じ端末でも、画面（タブ）ごとに1本ある */
  private lines=new Map<string,Line>();
  private closed=false;
  private ready="";
  private ask?:DeskAsk;
  private granted=new Map<string,boolean>();
  private changing=false;
  private pausing=new Set<()=>void>();
  private readonly record:string;
  /** prompt は、許可を求める札を出す（ask あり）・下げる（ask なし。答えが出ていれば result）。joined は、聞かずに見せ始めた端末。 */
  constructor(private scope:string,host:string,private invoke:Native,private source:()=>DeskSource|undefined,
    private access:()=>Access, private prompt:(ask?:DeskAsk,result?:"allowed"|"refused")=>void, private joined?:(device:string)=>void) {
    this.record="unicrew.desk.allowed.v1."+host;
    try {
      const data:unknown=JSON.parse(localStorage.getItem(this.record)??"[]");
      if(Array.isArray(data))for(const r of data.slice(-KEPT))if(Array.isArray(r)&&key(r[0])&&typeof r[1]==="boolean")this.granted.set(r[0],r[1]);
    }catch{this.granted.clear()}
  }
  private remember(){
    try {localStorage.setItem(this.record,JSON.stringify([...this.granted]))}
    catch {console.warn("RUNner の端末の許可は今回だけ有効です")}
  }
  forget(device?:string){
    if(!device||device===this.ask?.device){this.ask=undefined;this.prompt()}
    if(device){this.granted.delete(device);this.of(device).forEach(line=>this.drop(line))}
    else {this.granted.clear();this.lines.clear();forgetClosed()}
    this.remember();
  }
  enroll(device:string,control:boolean){
    if(this.closed||!key(device)||!this.access().active)return;
    if(this.ask?.device===device){this.ask=undefined;this.prompt(undefined,"allowed")}
    this.granted.set(device,control&&this.access().control);this.remember();
  }
  private of(device:string){return [...this.lines.values()].filter(line=>line.device===device)}
  private alive(line:Line){return !this.closed&&this.lines.get(line.conn)===line}
  /** 見ている画面がなくなったら、読んでおいた会話の記録も手放す。 */
  private drop(line:Line){
    if(this.lines.get(line.conn)!==line)return;
    this.lines.delete(line.conn);
    if(!this.lines.size)forgetClosed();
  }
  /** 会話を切り替えている間だけ待つ。窓が隠れていると時計が遅れるので、中継の合図（tick）でも確かめる。 */
  private settle(done:()=>boolean){
    return new Promise<void>(resolve=>{
      const until=Date.now()+PAUSE_MS;
      const check=()=>{
        if(!done()&&Date.now()<until)return;
        clearInterval(timer);this.pausing.delete(check);resolve();
      };
      const timer=setInterval(check,100);
      this.pausing.add(check);check();
    });
  }
  private async send(line:Line,msg:object){
    const {conn,opened,device}=line;
    for(const part of split(msg)){
      if(!this.alive(line)||!this.access().active)return false;
      if(await this.invoke("remote_relay_desk_send",{scope:this.scope,conn,opened,device,msg:part})!==true){
        this.drop(line);
        return false;
      }
    }
    return true;
  }
  private allow(line:Line){
    if(this.granted.has(line.device))return true;
    if(line.refused||this.ask&&this.ask.device!==line.device)return false;
    if(!this.ask&&this.access().auto){
      this.granted.set(line.device,line.control&&this.access().control);this.remember();
      this.joined?.(line.device);
      return true;
    }
    if(!this.ask){
      const {device}=line,until=Date.now()+120000;
      const ask:DeskAsk={device,until,control:line.control&&this.access().control,code:deskCode(device),answer:allow=>{
        if(this.closed||this.ask!==ask)return false;
        this.ask=undefined;
        const lines=this.of(device);
        if(!allow||Date.now()>=until||!this.access().active||!lines.length){
          this.prompt(undefined,"refused");
          // 同じ接続の定期通知では再度聞かない。本人の再接続では改めて許可を求める。
          for(const line of lines){
            line.refused=true;
            void this.send(line,{t:"access",state:"refused"}).catch(()=>this.drop(line));
          }
          return false;
        }
        this.prompt(undefined,"allowed");
        this.granted.set(device,ask.control);this.remember();
        void this.tick();
        return true;
      }};
      this.ask=ask;this.prompt(ask);
    }
    return false;
  }
  async receive(input:unknown){
    const e=input as Event;
    if(this.closed||!e||e.scope!==this.scope||!key(e.device)||!this.access().active)return;
    const msg=e.msg,found=this.lines.get(e.conn);
    let line=found?.opened===e.opened&&found.device===e.device?found:undefined;
    if(!msg){
      const {ticket,request}=e,sender=line;
      if(!ticket||request?.action!=="do"||!uuid(request.id))return;
      const usable=()=>!!sender?.control&&this.alive(sender)&&!!this.granted.get(e.device)&&this.access().active&&this.access().control;
      let why:Why|undefined="view_only";
      try {
        if(sender&&usable()){
          await this.settle(()=>!usable()||!sender.desk.pausing(request.call));
          if(usable()){
            why="failed";
            let names:string[]|undefined;
            const enter=(windows?:readonly string[]):Why|undefined=>{
              try {return sender.desk.act(request.id,request.call,windows,names)}
              catch(error){console.warn("端末からの操作を会話に入れられませんでした",error instanceof Error?error.name:"desk");return "failed"}
            };
            // 資料は、ほかに断る理由が無いと分かってから、会話の置き場へ移す。
            const papers=sender.desk.papers(request.id,request.call);
            why=papers&&enter();
            if(papers&&why==="files"){
              const placed=await placePapers(papers.chat,papers.ids);
              if(typeof placed==="string")why=placed;
              else{names=placed;why=undefined}
            }
            if(!why){
              // 確かめ（札）から会話へ入れるまでは、待ちを挟まない。
              const act=async(windows?:readonly string[]):Promise<Why|undefined>=>
                await this.invoke("remote_relay_check",{ticket})===true&&usable()?enter(windows):"failed";
              why=await(sender.desk.alone(request.call)?withRoutineTurn(act):act());
            }
          }
        }
        // 断った理由は、成否より先に送る。成否を返す仕組み（Rust）は理由を運ばない。
        if(why&&sender&&this.alive(sender))await this.send(sender,{t:"reply",id:request.id,ok:false,why}).catch(()=>{});
      } finally {await this.invoke("remote_relay_reply",{ticket,reply:{ok:!why}})}
      if(!why)await this.tick();
      return;
    }
    if(msg.t==="watch"){
      if(!Array.isArray(msg.on)||msg.on.length>MAX_WATCH||!msg.on.every(valid)||new Set(msg.on.map(s=>s.sub)).size!==msg.on.length)return;
      if(line?.control!==e.control)line=undefined;
      if(!line){
        if(this.ask?.device===e.device){this.ask=undefined;this.prompt()}
        line={conn:e.conn,opened:e.opened,device:e.device,control:e.control,pages:new Map(),busy:false,reads:0,seen:Date.now(),beat:0,
          desk:new OfficeDesk(this.source,()=>!!this.granted.get(e.device)&&e.control&&this.access().control,()=>this.access().askOnly)};
        this.lines.set(e.conn,line);
      }
      line.seen=Date.now();
      if(!msg.on.length){
        this.drop(line);
        if(this.ask?.device===e.device&&!this.of(e.device).length){this.ask=undefined;this.prompt()}
        return;
      }
      if(!this.allow(line)){
        await this.send(line,{t:"access",state:line.refused?"refused":"waiting",code:deskCode(e.device)});
      }
      const before=line.pages;
      line.pages=new Map(msg.on.map(s=>[s.sub,same(before.get(s.sub)?.sub,s)?before.get(s.sub)!:{sub:s,n:0}]));
      if(this.granted.has(e.device))await this.tick();
    }else if(msg.t==="read"&&line&&this.granted.has(e.device)&&uuid(msg.id)&&msg.args){
      const reader=line,still=()=>this.alive(reader);
      const reply=(result:DeskRead)=>this.send(reader,"why" in result?{t:"reply",id:msg.id,ok:false,why:result.why}:{t:"reply",id:msg.id,ok:true,data:result.data});
      if(reader.reads>=MAX_READS){await reply({why:"full"});return}
      let result:DeskRead;
      reader.reads++;
      try {result=await reader.desk.read(msg.op,msg.args,still)}
      catch(error){result={why:"failed"};console.warn("端末へ返す内容を読めませんでした",error instanceof Error?error.name:"desk")}
      finally {reader.reads--}
      if(!still())return;
      try {await reply(result)}
      catch(error){if(!tooBig(error))throw error;await reply({why:"too_big"})}
    }
  }
  /** 表の今の中身。1つの会話の記録が壊れていても、ほかの表とつながりは止めない。 */
  private read(line:Line,page:Page):{table?:AnyTable;why?:Why}|undefined{
    try {
      const table=line.desk.table(page.sub);
      page.failing=undefined;
      return table?{table}:{why:"gone"};
    }catch(error){
      if(!page.failing)console.warn("端末に見せる表を作れませんでした",error instanceof Error?error.name:"desk");
      page.failing??=Date.now();
      return Date.now()-page.failing>=BROKEN_MS?{why:"failed"}:undefined;
    }
  }
  async tick(){
    for(const check of [...this.pausing])check();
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
    // 1本の線が詰まる・失敗しても、ほかの線には同じ回に届ける
    const failed=(await Promise.allSettled([...this.lines.values()].map(line=>this.serve(line)))).find(done=>done.status==="rejected");
    if(failed)throw failed.reason;
  }
  /** 1本の線へ、変わった所だけを送る。 */
  private async serve(line:Line){
    if(!this.granted.has(line.device)||line.busy)return;
    if(Date.now()-line.seen>45000){this.drop(line);return}
    line.busy=true;
    try{
      for(const p of line.pages.values()){
        if(!this.alive(line)||!this.access().active)return;
        // 起動の途中などで会話を読めない間は、購読を残し、読めるようになったら差分を送る。
        if(!this.source())break;
        const now=this.read(line,p);
        if(!now)continue;
        const {table:state}=now;
        let why=now.why;
        if(state){
          const delta=p.last?patch(p.last,state):undefined;
          if(p.last&&!delta)continue;
          try {
            if(!await this.send(line,{t:"push",sub:p.sub.sub,n:p.n+1,...(delta?{patch:delta}:{state})}))break;
            p.last=state;p.n++;line.beat=Date.now();
          }catch(error){if(!tooBig(error))throw error;why="too_big"}
        }
        if(why){await this.send(line,{t:"end",sub:p.sub.sub,why});line.pages.delete(p.sub.sub)}
      }
      if(Date.now()-line.beat>=10000){await this.send(line,{t:"beat"});line.beat=Date.now()}
    }finally{line.busy=false}
  }
  async stop(){
    this.closed=true;this.lines.clear();this.ask=undefined;this.prompt();forgetClosed();
    for(const check of [...this.pausing])check();
    await this.invoke("remote_relay_unshare",{conv:this.scope});
  }
}
