import {describe,expect,it,vi} from "vitest";
import {leadOf} from "../../office/engine";
import {deskFixture,makeOffice} from "../../office/desk/desk.fixture";
import type {DeskSource} from "../../office/desk/source";
import type {Office,OfficeRun} from "../../office/types";
import {DeskBridge,deskCode,split,type DeskAsk} from "./bridge";

vi.mock("../../provider-probe",()=>({probeForChat:vi.fn(async()=>"unknown")}));
const rust=vi.hoisted(()=>({put:vi.fn(),place:vi.fn()}));
vi.mock("../../tauri",async original=>({...(await original<typeof import("../../tauri")>()),phoneFilePut:rust.put,phoneFilesPlace:rust.place}));

const id="51000000-0000-4000-8000-111111111111";
const peer={scope:"s",device:"A".repeat(43),conn:"c",opened:1,control:true};
const open=()=>({active:true,control:true,askOnly:true});
type Call=[cmd:string,data:Record<string,unknown>];
/** 中継へ渡した枠と、操作の成否。 */
function wire(source:()=>DeskSource|undefined,access=open,host:string=crypto.randomUUID()) {
  const calls:Call[]=[];
  const invoke=vi.fn(async(...call:Call)=>{calls.push(call);return true});
  const prompts:[DeskAsk|undefined,string|undefined][]=[];
  const bridge=new DeskBridge(peer.scope,host,invoke,source,access,(...prompt)=>{prompts.push([prompt[0],prompt[1]])});
  const sent=()=>calls.filter(([cmd])=>cmd==="remote_relay_desk_send").map(([,data])=>data as {conn:string;msg:{t:string;id?:string;ok?:boolean;why?:string;state?:unknown;sub?:string;data?:unknown}});
  const frames=()=>sent().map(({msg})=>msg);
  return {bridge,invoke,calls,prompts,frames,ask:()=>prompts.at(-1)?.[0],
    /** その種類の枠が届いた接続 */
    got:(t:string)=>sent().filter(({msg})=>msg.t===t).map(({conn})=>conn),
    watch:(on:object[],data={})=>bridge.receive({...peer,...data,msg:{t:"watch",on}}),
    act:(call:object,data={})=>bridge.receive({...peer,...data,ticket:"one",request:{action:"do",id,call}}),
    read:(op:string,args:object,data={})=>bridge.receive({...peer,...data,msg:{t:"read",id,op,args}}),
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

it("許可した端末が増えても、UNICREWを開き直した後に、新しい端末へもう一度は聞かない",async()=>{
  const {source}=deskFixture(),host=crypto.randomUUID(),desk=[{sub:"1",ch:"desk"}];
  const device=(n:number)=>String(n).padStart(43,"A"),last=device(64);
  const before=wire(()=>source,open,host);
  for(let n=1;n<=64;n++)before.bridge.enroll(device(n),true);
  const again=wire(()=>source,open,host);
  for(const n of [64,13,1])await again.watch(desk,{device:device(n),conn:"c"+n});
  expect(again.prompts).toEqual([]);
  expect(again.got("push").sort()).toEqual(["c1","c13","c64"]);
  again.bridge.forget(last);
  const end=wire(()=>source,open,host);
  await end.watch(desk,{device:last});
  expect(end.ask()?.device).toBe(last);
});

// 1つのブラウザーで RUNner を2つのタブに開くと、同じ端末の接続が2本になる
describe("同じ端末の2つの画面",()=>{
  const other={conn:"d",opened:2},on=(id:string)=>[{sub:"1",ch:"chat",id,limit:50}];
  const say=({log}:OfficeRun,office:Office)=>{log.push({id:"m"+log.length,kind:"lead",staffId:leadOf(office)!.id,text:"届きました",at:3})};
  async function both(){
    const fixture=deskFixture(),line=wire(()=>fixture.source);
    line.bridge.enroll(peer.device,true);
    await line.watch(on(fixture.office.id));await line.watch(on(fixture.office.id),other);
    line.calls.length=0;
    return {...fixture,line};
  }

  it("どちらにも、続けて届く。片方を閉じても、もう片方は続く",async()=>{
    const {line,office,run}=await both();
    for(let i=0;i<2;i++){say(run,office);await line.bridge.tick()}
    expect(line.got("push")).toEqual(["c","d","c","d"]);
    await line.watch([]);line.calls.length=0;
    say(run,office);await line.bridge.tick();
    expect(line.got("push")).toEqual(["d"]);
    // 端末の許可を外すと、両方とも止まる
    await line.watch(on(office.id));line.bridge.forget(peer.device);line.calls.length=0;
    say(run,office);await line.bridge.tick();
    expect(line.calls).toEqual([]);
  });

  it("続きの読み込みは、両方で何度でもできる。答えは、読んだ画面だけに1件ずつ返る",async()=>{
    const {line,office,run}=await both();
    say(run,office);
    const args={id:office.id,before:run.log[0].id,limit:40};
    for(let i=0;i<2;i++){await line.read("chat.older",args);await line.read("chat.older",args,other)}
    expect(line.got("reply")).toEqual(["c","d","c","d"]);
    expect(line.frames().every(msg=>msg.t!=="reply"||msg.ok)).toBe(true);
  });

  it("操作は、押した画面の物として確かめ、断った理由もその画面だけに返す。知らない接続の操作は入れない",async()=>{
    const {line,office,dispatch}=await both(),send=(id:string,data={})=>line.act({op:"chat.send",args:{id,text:"続き"}},data);
    await send("none",other);
    expect(line.got("reply")).toEqual(["d"]);
    await send(office.id);await send(office.id,other);
    expect(dispatch).toHaveBeenCalledTimes(2);
    for(const data of [{conn:"x"},{opened:9},{...other,device:"B".repeat(43)}])await send(office.id,data);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(line.results()).toEqual([false,true,true,false,false,false]);
  });

  it.each(["切れた","送れない"])("片方の線が%sときも、もう片方には同じ回に届く",async how=>{
    const {line,office,run}=await both();
    line.invoke.mockImplementation(async(...call)=>{
      if(call[0]==="remote_relay_desk_send"&&call[1].conn==="c"){if(how==="切れた")return false;throw new Error("closed")}
      line.calls.push(call);return true;
    });
    say(run,office);await line.bridge.tick().catch(()=>{});
    expect(line.got("push")).toEqual(["d"]);
  });

  it("許可は1回だけ求める。断ると両方に伝わり、つなぎ直すまで聞かない",async()=>{
    const {source}=deskFixture(),line=wire(()=>source),desk=[{sub:"1",ch:"desk"}];
    await line.watch(desk);await line.watch(desk,other);
    await line.watch(desk);await line.watch(desk,other);
    const ask=line.ask()!;
    ask.answer(false);
    expect(line.got("access").slice(-2).sort()).toEqual(["c","d"]);
    await line.watch(desk);await line.watch(desk,other);
    expect(line.ask()).toBeUndefined();
    await line.watch(desk,{conn:"e",opened:3});
    line.ask()!.answer(true);await vi.waitFor(()=>expect(line.got("push").sort()).toEqual(["c","d","e"]));
  });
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
