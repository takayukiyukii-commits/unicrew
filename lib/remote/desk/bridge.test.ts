import {expect,it,vi} from "vitest";
import {leadOf} from "../../office/engine";
import {deskFixture,makeOffice} from "../../office/desk/desk.fixture";
import type {DeskSource} from "../../office/desk/source";
import {DeskBridge,deskCode,split,type DeskAsk} from "./bridge";

vi.mock("../../provider-probe",()=>({probeForChat:vi.fn(async()=>"unknown")}));
const rust=vi.hoisted(()=>({put:vi.fn(),place:vi.fn()}));
vi.mock("../../tauri",async original=>({...(await original<typeof import("../../tauri")>()),phoneFilePut:rust.put,phoneFilesPlace:rust.place}));

const id="51000000-0000-4000-8000-111111111111";
const peer={scope:"s",device:"A".repeat(43),conn:"c",opened:1,control:true};
const open=()=>({active:true,control:true,askOnly:true});
type Call=[cmd:string,data:Record<string,unknown>];
/** 中継へ渡した枠と、操作の成否。 */
function wire(source:()=>DeskSource|undefined,access=open) {
  const calls:Call[]=[];
  const invoke=vi.fn(async(...call:Call)=>{calls.push(call);return true});
  const prompts:[DeskAsk|undefined,string|undefined][]=[];
  const bridge=new DeskBridge(peer.scope,crypto.randomUUID(),invoke,source,access,(...prompt)=>{prompts.push([prompt[0],prompt[1]])});
  const frames=()=>calls.filter(([cmd])=>cmd==="remote_relay_desk_send").map(([,data])=>data.msg as {t:string;id?:string;ok?:boolean;why?:string;sub?:string;data?:unknown});
  return {bridge,invoke,calls,prompts,frames,ask:()=>prompts.at(-1)?.[0],
    watch:(on:object[],data={})=>bridge.receive({...peer,...data,msg:{t:"watch",on}}),
    act:(call:object,data={})=>bridge.receive({...peer,...data,ticket:"one",request:{action:"do",id,call}}),
    read:(op:string,args:object)=>bridge.receive({...peer,msg:{t:"read",id,op,args}}),
    results:()=>calls.filter(([cmd])=>cmd==="remote_relay_reply").map(([,data])=>(data.reply as {ok:boolean}).ok)};
}

it("PCでの許可以前、閲覧のみ、取消後、別端末の指示を受け付けない",async()=>{
  const {source,office,dispatch}=deskFixture();
  const line=wire(()=>source);
  const chat=[{sub:"1",ch:"chat",id:office.id,limit:50}];
  const call={op:"chat.send",args:{id:office.id,text:"別案も見せて"}};
  await line.bridge.tick();await line.watch(chat);await line.act(call);
  expect(deskCode(peer.device)).toBe("000 000");
  expect(line.ask()?.code).toBe("000 000");
  expect(line.frames().some(msg=>msg.t==="push")).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  line.ask()!.answer(true);await Promise.resolve();await line.bridge.tick();
  expect(line.prompts.at(-1)).toEqual([undefined,"allowed"]);
  expect(line.frames().some(msg=>msg.t==="push")).toBe(true);
  await line.act(call,{device:"B".repeat(43)});
  expect(dispatch).not.toHaveBeenCalled();
  await line.act(call);expect(dispatch).toHaveBeenCalledTimes(1);
  line.bridge.forget(peer.device);await line.act(call);
  await line.watch(chat,{control:false});line.ask()!.answer(true);
  await line.act(call);
  expect(line.frames().at(-1)).toMatchObject({t:"reply",id,ok:false,why:"view_only"});
  await line.bridge.stop();await line.act(call);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(line.results()).toEqual([false,false,true,false,false]);
});

it("起動の途中などで会話を読めない間も購読を維持し、戻ると続きが届く",async()=>{
  const {source,office,run}=deskFixture();
  let view:DeskSource|undefined=source;
  const line=wire(()=>view);
  line.bridge.enroll(peer.device,true);
  await line.watch([{sub:"1",ch:"chat",id:office.id,limit:10}]);
  line.calls.length=0;view=undefined;await line.bridge.tick();
  expect(line.frames().filter(msg=>msg.t!=="beat")).toEqual([]);
  view=source;run.busy=true;await line.bridge.tick();
  expect(line.frames().some(msg=>msg.t==="push")).toBe(true);
});

it.each(["timeout","decline"])("許可待ち %s 後は新しい接続だけ再依頼できる",async mode=>{
  const {source}=deskFixture();
  const line=wire(()=>source),on=[{sub:"1",ch:"desk"}];
  await line.watch(on);
  const first=line.ask()!;
  if(mode==="timeout"){
    vi.useFakeTimers();
    try{vi.setSystemTime(first.until+1);await line.bridge.tick()}finally{vi.useRealTimers()}
  }else first.answer(false);
  expect(line.prompts.at(-1)).toEqual([undefined,"refused"]);
  await line.watch(on);expect(line.ask()).toBeUndefined();
  await line.watch(on,{opened:2,conn:"new"});
  expect(line.ask()).toBeDefined();expect(line.ask()).not.toBe(first);
  first.answer(true);expect(line.ask()).toBeDefined();
});

it("断るときは、理由を成否より先に送る",async()=>{
  const {source,office,dispatch}=deskFixture();
  const line=wire(()=>source);
  line.bridge.enroll(peer.device,true);
  await line.watch([{sub:"1",ch:"chat",id:office.id,limit:10}]);
  dispatch.mockImplementation(()=>{throw new Error("storage")});
  line.calls.length=0;
  await line.act({op:"chat.send",args:{id:office.id,text:"続き"}});
  await line.act({op:"chat.send",args:{id:"none",text:"続き"}});
  expect(line.calls.filter(([cmd,data])=>cmd!=="remote_relay_desk_send"||(data.msg as {t:string}).t==="reply").map(([cmd,data])=>[cmd,(data.msg as {why?:string}|undefined)?.why])).toEqual([
    ["remote_relay_check",undefined],["remote_relay_desk_send","failed"],["remote_relay_reply",undefined],
    ["remote_relay_check",undefined],["remote_relay_desk_send","gone"],["remote_relay_reply",undefined]]);
  expect(line.results()).toEqual([false,false]);
});

it("会話を切り替えている間に届いた指示は、終わるのを待ってから確かめて入れる",async()=>{
  vi.useFakeTimers();
  try{
    const {source,office,dispatch,state}=deskFixture();
    const line=wire(()=>source);
    line.bridge.enroll(peer.device,true);
    await line.watch([{sub:"1",ch:"chat",id:office.id,limit:10}]);
    const send=()=>line.act({op:"chat.send",args:{id:office.id,text:"続き"}});
    state.ready=false;
    const first=send();
    await vi.advanceTimersByTimeAsync(300);
    expect(line.calls.some(([cmd])=>cmd==="remote_relay_check")).toBe(false);
    state.ready=true;
    // 窓が隠れて時計が遅れていても、中継の合図で気づく
    vi.clearAllTimers();await line.bridge.tick();await first;
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(line.results()).toEqual([true]);
    // 終わらなければ、窓が受け取れる期限（8秒）より前に理由を返す
    state.ready=false;
    const second=send();
    await vi.advanceTimersByTimeAsync(4100);await second;
    expect(line.results()).toEqual([true,false]);
    expect(line.frames().at(-1)).toMatchObject({ok:false,why:"pc_only"});
    expect(dispatch).toHaveBeenCalledTimes(1);
  }finally{vi.useRealTimers()}
});

it("1つの会話の表を作れなくても、ほかの表とつながりは続ける",async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try{
    const {source,office,run}=deskFixture();
    const line=wire(()=>source);
    line.bridge.enroll(peer.device,true);
    Object.defineProperty(run,"log",{get(){throw new TypeError("broken")}});
    await line.watch([{sub:"1",ch:"chat",id:office.id,limit:10},{sub:"2",ch:"desk"}]);
    expect(line.frames().filter(msg=>msg.t==="push").map(msg=>msg.sub)).toEqual(["2"]);
    expect(line.frames().some(msg=>msg.t==="end")).toBe(false);
    vi.setSystemTime(Date.now()+5000);await line.bridge.tick();
    expect(line.frames().find(msg=>msg.t==="end")).toMatchObject({sub:"1",why:"failed"});
    expect(warn).toHaveBeenCalledTimes(1);
  }finally{warn.mockRestore();vi.useRealTimers()}
});

it("読む物は、終わるまで待って答え、線が切れた後には送らない",async()=>{
  const {source,office,run}=deskFixture();
  const line=wire(()=>source);
  line.bridge.enroll(peer.device,true);
  run.log.push({id:"m",kind:"lead",staffId:leadOf(office)!.id,text:"東京の会場を調べました",at:3});
  localStorage.setItem("unicrew.projects.run.v1."+office.id,JSON.stringify(run));
  await line.watch([{sub:"1",ch:"desk"}]);
  await line.read("list.find",{q:"会場",limit:25});
  expect(line.frames().at(-1)).toMatchObject({t:"reply",id,ok:true,data:{rows:[{id:office.id,row:"m"}]}});
  await line.read("chat.text",{id:office.id,row:"none"});
  expect(line.frames().at(-1)).toMatchObject({t:"reply",id,ok:false,why:"gone"});
  const before=line.frames().length,late=line.read("list.find",{q:"会場",limit:25});
  line.bridge.forget(peer.device);await late;
  expect(line.frames()).toHaveLength(before);
});

it("資料は、ほかに断る理由が無いと分かってから会話の置き場へ移し、そのあと許可を確かめて入れる",async()=>{
  const {source,office,dispatch}=deskFixture();
  const line=wire(()=>source),steps:string[]=[];
  line.bridge.enroll(peer.device,true);
  await line.watch([{sub:"1",ch:"chat",id:office.id,limit:10}]);
  rust.place.mockReset().mockImplementation(async(chat:string,ids:string[])=>{steps.push("place");return {folder:"D:/papers/"+chat,names:ids.map(n=>n+".pdf")}});
  line.invoke.mockImplementation(async(cmd,data)=>{line.calls.push([cmd,data]);if(cmd==="remote_relay_check")steps.push("check");return true});
  dispatch.mockImplementation(()=>{steps.push("send");return true});
  const send=(args:object)=>line.act({op:"chat.send",args:{id:office.id,text:"比べて",files:["a","b"],...args}});
  await send({});
  expect(steps).toEqual(["place","check","send"]);
  expect(rust.place).toHaveBeenCalledWith(office.id,["a","b"]);
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({text:"比べて\n\n（添付：a.pdf、b.pdf）"}));
  // 断る依頼の資料は、会話の置き場へ移さない
  steps.length=0;
  await send({text:"/clear"});
  expect(line.frames().at(-1)).toMatchObject({ok:false,why:"bad"});
  // PC を開き直して、送りかけの資料が無くなっていた
  rust.place.mockRejectedValueOnce("files");
  await send({});
  expect(line.frames().at(-1)).toMatchObject({ok:false,why:"files"});
  expect(steps).toEqual([]);
  // 移している間に許可を取り消した端末の依頼は、入れない
  rust.place.mockImplementationOnce(async()=>{line.bridge.forget(peer.device);return {folder:"D:/papers/x",names:["a","b"]}});
  await send({});
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(line.results()).toEqual([true,false,false,false]);
});

it("裏で動かせる数がいっぱいなどで断る依頼の資料は、会話の置き場へ移さない",async()=>{
  const other=makeOffice("closed"),{source,state,office,start,resume,dispatch}=deskFixture([other]);
  const line=wire(()=>source);
  line.bridge.enroll(peer.device,true);
  await line.watch([office.id,other.id].map((chat,i)=>({sub:String(i),ch:"chat",id:chat,limit:10})));
  rust.place.mockReset().mockImplementation(async(_chat:string,ids:string[])=>({folder:"D:/papers",names:ids}));
  const send=(chat:string)=>line.act({op:"chat.send",args:{id:chat,text:"比べて",files:["a"]}});
  const begin=()=>line.act({op:"chat.start",args:{project:null,text:"比べて",files:["a"]}});
  for(const why of ["full","pc_only"] as const){
    state.blocked=why;
    for(const go of [()=>send(other.id),begin]){await go();expect(line.frames().at(-1)).toMatchObject({ok:false,why})}
  }
  expect(rust.place).not.toHaveBeenCalled();
  // 画面で開いている会話は、裏の数に関係なく受け取る
  await send(office.id);expect(dispatch).toHaveBeenCalledTimes(1);
  state.blocked=undefined;
  await send(other.id);await begin();
  expect(rust.place).toHaveBeenCalledTimes(3);
  expect([resume,start].map(fn=>fn.mock.calls.length)).toEqual([1,1]);
});

it("届いた資料の片を、操作を許した端末からだけ受け取り、続きの頭を返す",async()=>{
  const {source}=deskFixture();
  const line=wire(()=>source),args={id,name:"a.pdf",size:8,at:0,d:"MTIzNA=="};
  rust.put.mockReset().mockResolvedValue(4);
  await line.read("file.put",args);
  expect(rust.put).not.toHaveBeenCalled();
  line.bridge.enroll(peer.device,true);
  await line.watch([{sub:"1",ch:"desk"}]);
  await line.read("file.put",args);
  expect(line.frames().at(-1)).toEqual({t:"reply",id,ok:true,data:{got:4}});
  await line.watch([{sub:"1",ch:"desk"}],{control:false});
  await line.bridge.receive({...peer,control:false,msg:{t:"read",id,op:"file.put",args}});
  expect(line.frames().at(-1)).toMatchObject({ok:false,why:"view_only"});
  expect(rust.put).toHaveBeenCalledTimes(1);
});

it("大きい日本語の会話は枠ごとに分割する",()=>{
  const parts=split({text:"作業中".repeat(12000)});
  expect(parts.length).toBeGreaterThan(1);
  for(const part of parts)expect(JSON.stringify(part).length).toBeLessThan(16000);
});

it("名簿を書き換える操作は、ほかの窓・定期実行と順番を取ってから、許可を確かめて入れる",async()=>{
  const {source,office,assign}=deskFixture();
  const line=wire(()=>source),steps:string[]=[];
  let turn=()=>{};
  const waiting=new Promise<void>(done=>{turn=done});
  vi.stubGlobal("navigator",{locks:{query:async()=>({held:[{name:"unicrew.open-conversation."+office.id},{name:"unicrew.routines"}]}),
    request:async(name:string,run:()=>unknown)=>{steps.push(name);await waiting;return run()}}});
  try{
    line.bridge.enroll(peer.device,true);
    await line.watch([{sub:"1",ch:"chat",id:office.id,limit:10}]);
    line.calls.length=0;
    const call={op:"chat.agent",args:{id:office.id,agent:{provider:"claude",model:"opus"}}};
    const sent=line.act(call);
    await vi.waitFor(()=>expect(steps).toEqual(["unicrew.routines"]));
    // 順番を待っている間は、まだ確かめない
    expect(line.calls.some(([cmd])=>cmd==="remote_relay_check")).toBe(false);
    turn();await sent;
    expect(assign).toHaveBeenCalledWith(office,null,{provider:"claude",choice:{model:"opus"}},[office.id]);
    // 待っている間に許可を取り消した端末の操作は、入れない
    const late=line.act(call);line.bridge.forget(peer.device);await late;
    expect(assign).toHaveBeenCalledTimes(1);
    expect(line.results()).toEqual([true,false]);
  }finally{vi.unstubAllGlobals()}
});
