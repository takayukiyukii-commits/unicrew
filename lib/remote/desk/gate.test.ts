// 許可していない端末・外した端末・止めた共有に、会話を1文字も渡さないこと。頼み方を全部並べて確かめる。
import {beforeEach,expect,it,vi} from "vitest";
import {leadOf} from "../../office/engine";
import {deskFixture,makeOffice} from "../../office/desk/desk.fixture";
import type {Thread} from "../../types";
import {DeskBridge,type DeskAsk} from "./bridge";

vi.mock("../../provider-probe",()=>({probeForChat:vi.fn(async()=>"unknown")}));

const MARK="外に出さない文",device=(name:string)=>name.repeat(43),uuid="51000000-0000-4000-8000-111111111111";
const mine={scope:"s",device:device("A"),conn:"c",opened:1,control:true};
const view={active:true,control:true,askOnly:false,auto:false};

function setup(){
  const f=deskFixture([makeOffice("other",{name:MARK+"の会社"})]),{office,run,offices}=f;
  office.name=MARK+"の会社";
  run.log.push({id:"m1",kind:"boss",staffId:null,text:MARK+"を頼む",at:2},{id:"m2",kind:"lead",staffId:leadOf(office)!.id,text:MARK+"の返事",at:3});
  f.save(offices[1],{...run});
  f.past.push({id:"old",title:MARK+"の題",createdAt:1,updatedAt:2,messages:[{id:"p1",role:"user",content:MARK+"の昔の文",createdAt:1}]} as unknown as Thread);
  const access={...view},frames:{conn:string;device:string;msg:Record<string,unknown>}[]=[],approved:string[]=[];
  let ask:DeskAsk|undefined;
  const bridge=new DeskBridge(mine.scope,crypto.randomUUID(),async(cmd,args)=>{
    if(cmd==="remote_relay_desk_send")frames.push(args as never);
    if(cmd==="remote_relay_check")approved.push(String(args.ticket));
    return true;
  },()=>f.source,()=>access,next=>{ask=next});
  const from=(who:object)=>({...mine,...who});
  /** 見る物・読む物・する物の、全部の頼み方 */
  const everything=async(who:object)=>{
    const watches=[{sub:"1",ch:"desk"},{sub:"2",ch:"list",limit:25},{sub:"3",ch:"list",limit:25,sections:["past"]},{sub:"4",ch:"chat",id:office.id,limit:40}];
    const more=[{sub:"5",ch:"chat",id:"other",limit:40},{sub:"6",ch:"chat",id:"past-old",limit:40},{sub:"7",ch:"list",limit:25,sections:["stored","archived"]}];
    const reads:[string,object][]=[["list.find",{q:MARK,limit:10}],["chat.older",{id:office.id,before:"m2",limit:40}],["chat.text",{id:office.id,row:"m1"}],["chat.work",{id:office.id,row:"m2"}],
      ["chat.member",{id:office.id,staff:f.member.id,limit:20}],["chat.text",{id:"past-old",row:"p1"}],["chat.older",{id:"past-old",before:"p1",limit:40}],["usage.read",{}],["file.put",{id:uuid,name:"a.txt",size:1,at:0,d:"QQ=="}]];
    const acts=[{op:"chat.send",args:{id:office.id,text:"送る"}},{op:"chat.start",args:{project:null,text:"始める"}},{op:"chat.stop",args:{id:office.id}},
      {op:"chat.agent",args:{id:office.id,agent:{provider:"claude"}}},{op:"member.tell",args:{id:office.id,staff:f.member.id,text:"伝える"}},{op:"chat.send",args:{id:"past-old",text:"送る"}}];
    for(const on of [watches,more])await bridge.receive({...from(who),msg:{t:"watch",on}});
    for(const [op,args] of reads)await bridge.receive({...from(who),msg:{t:"read",id:crypto.randomUUID(),op,args}});
    for(const call of acts)await bridge.receive({...from(who),ticket:crypto.randomUUID(),request:{action:"do",id:crypto.randomUUID(),call}});
    await bridge.tick();
  };
  const calls=()=>[f.dispatch,f.answer,f.start,f.resume,f.assign].map(fn=>fn.mock.calls.length);
  return {...f,bridge,access,frames,approved,everything,ask:()=>ask,calls,before:JSON.stringify(run)};
}
type Setup=ReturnType<typeof setup>;
/** 送った物に、会話の文・題・件数が無く、会話も変わっていない */
function nothing({frames,approved,calls,run,before}:Setup,since=0){
  const sent=frames.slice(since);
  expect(JSON.stringify(sent)).not.toContain(MARK);
  expect(sent.filter(({msg})=>!["access","beat"].includes(String(msg.t))&&!(msg.t==="reply"&&msg.ok===false))).toEqual([]);
  expect(approved).toEqual([]);
  expect(calls()).toEqual([0,0,0,0,0]);
  expect(JSON.stringify(run)).toBe(before);
}
beforeEach(()=>{vi.spyOn(console,"warn").mockImplementation(()=>{})});

it("毒味：許可した端末には、同じ頼み方で会話が届き、送った文も入る",async()=>{
  const s=setup();
  s.bridge.enroll(mine.device,true);await s.everything({});
  expect(JSON.stringify(s.frames)).toContain(MARK);
  expect(s.frames.filter(({msg})=>msg.t==="reply"&&msg.ok).length).toBeGreaterThan(5);
  expect(s.calls().some(Boolean)).toBe(true);
});

const closed:[string,(s:Setup)=>unknown,object?][]=[
  ["許可を待っている端末",()=>{}],
  ["本人が断った端末",async s=>{await s.bridge.receive({...mine,msg:{t:"watch",on:[{sub:"0",ch:"desk"}]}});s.ask()!.answer(false)}],
  ["外した端末",s=>{s.bridge.enroll(mine.device,true);s.bridge.forget(mine.device)}],
  ["見ている途中で外した端末",async s=>{s.bridge.enroll(mine.device,true);await s.bridge.receive({...mine,msg:{t:"watch",on:[{sub:"0",ch:"list",limit:25}]}});s.bridge.forget(mine.device);s.frames.length=0}],
  ["全部の端末を外した後",async s=>{s.bridge.enroll(mine.device,true);await s.bridge.receive({...mine,msg:{t:"watch",on:[{sub:"0",ch:"desk"}]}});s.bridge.forget();s.frames.length=0}],
  ["ほかの端末だけを許可しているとき",s=>{s.bridge.enroll(device("B"),true)}],
  ["ほかの端末の許可を待っているとき、聞かずにつなぐ設定でも",async s=>{await s.bridge.receive({...mine,device:device("B"),conn:"b",msg:{t:"watch",on:[{sub:"0",ch:"desk"}]}});s.access.auto=true}],
  ["ほかの共有の名前を付けた端末",s=>{s.bridge.enroll(mine.device,true)},{scope:"t"}],
  ["番号の形が違う端末",s=>{s.access.auto=true},{device:"A"}],
  ["サインアウトの途中・組織が止めた・受付が止まったとき",s=>{s.bridge.enroll(mine.device,true);s.access.active=false}],
  ["共有を止めた後",async s=>{s.bridge.enroll(mine.device,true);await s.bridge.stop();s.access.auto=true}],
];
it.each(closed)("%sには、どの頼み方でも、会話の文・題・件数を渡さず、操作も入れない",async(_,prepare,who={})=>{
  const s=setup();
  await prepare(s);await s.everything(who);
  nothing(s);
});

it("別の端末が、許可した端末の接続の番号を名乗っても、何も返さない",async()=>{
  const s=setup();
  s.bridge.enroll(mine.device,true);
  await s.bridge.receive({...mine,msg:{t:"watch",on:[{sub:"0",ch:"desk"}]}});
  const since=s.frames.length;
  await s.everything({device:device("B")});
  nothing(s,since);
});

it("見るだけで許可した端末・組織が見るだけにした間は、どの操作も入れない",async()=>{
  for(const only of ["device","limit"]){
    const s=setup();
    s.bridge.enroll(mine.device,only!=="device");
    if(only==="limit")s.access.control=false;
    await s.everything({});
    expect(s.approved).toEqual([]);
    expect(s.calls()).toEqual([0,0,0,0,0]);
    expect(s.frames.filter(({msg})=>msg.t==="reply"&&msg.why==="view_only").length).toBeGreaterThanOrEqual(6);
  }
});

it("見るだけで申し込んだ端末は、聞かずにつないでも、PC で許しても、見るだけのまま",async()=>{
  for(const auto of [true,false]){
    const s=setup(),who={control:false};
    s.access.auto=auto;
    await s.bridge.receive({...mine,...who,msg:{t:"watch",on:[{sub:"0",ch:"desk"}]}});
    if(!auto)s.ask()!.answer(true);
    await s.everything(who);
    // 同じ端末が、あとから操作もできる線でつないでも、許した範囲は広がらない
    await s.everything({conn:"d",opened:2,control:true});
    expect(s.approved).toEqual([]);
    expect(s.calls()).toEqual([0,0,0,0,0]);
  }
});
