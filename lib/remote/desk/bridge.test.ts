import {expect,it,vi} from "vitest";
import {emptyRun,leadOf} from "../../office/engine";
import {buildOffice,OFFICE_TEMPLATES} from "../../office/templates";
import {type OwnerContext} from "../../office/owner-view";
import {chatIdOf,type Tables} from "./contract";
import {DeskBridge,deskCode,patch,split,type DeskAsk} from "./bridge";
import {OfficeDesk} from "../../office/desk/office";
import {PROJECT_RUN} from "../../office/store";

const id="51000000-0000-4000-8000-111111111111";
const peer={scope:"s",device:"A".repeat(43),conn:"c",opened:1,control:true};
function fixture(){
  const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"企画",workspace:"D:/sample",now:1});
  const run=emptyRun(office);
  const create=vi.fn(()=>true),dispatch=vi.fn(()=>true);
  const current:OwnerContext={office,run,available:true,dispatch,desk:{
    list:()=>[office],observe:()=>undefined,running:()=>0,resume:()=>false,create}};
  const desk=new OfficeDesk(()=>current,()=>true,()=>false);
  return {office,run,current,create,dispatch,desk};
}
it("停止中の会話だけ一覧を再利用し、別窓の保存・再開・破損で古い表示を残さない",()=>{
  const {office,desk,current}=fixture();
  const other={...office,id:"another"};
  const key=PROJECT_RUN+other.id;
  const saved=emptyRun(other);
  current.desk!.list=()=>[office,other];
  const row=()=>(desk.table({ch:"list",limit:20}) as Tables["list"]).rows[other.id];
  try {
    localStorage.setItem(key,JSON.stringify(saved));
    const first=row();
    expect(first.state).toBe("idle");
    expect(row()).toBe(first);
    saved.log.push({id:"msg",kind:"boss",staffId:null,text:"確認したい",at:45});
    localStorage.setItem(key,JSON.stringify(saved));
    expect(row().at).toBe(45);
    current.desk!.observe=()=>({...current,office:other,run:{...saved,busy:true}});
    expect(row().state).toBe("working");
    current.desk!.observe=()=>undefined;
    expect(row().state).toBe("idle");
    localStorage.setItem(key,"{");
    expect(row()).toBeUndefined();
  }finally{localStorage.removeItem(key)}
});
it("PCで選んだ作業場所に取りまとめ役と担当を作り、通常の仕事に渡す",()=>{
  const {office,desk,create}=fixture();
  const deskTable=desk.table({ch:"desk"}) as Tables["desk"];
  const args={...deskTable.head.start,text:"資料と根拠を集めて"};
  expect(desk.act(id,{op:"chat.start",args:{...args,project:"unknown"}})).toBe("pc_only");
  expect(desk.act(id,{op:"chat.start",args:{...args,level:"full"}})).toBe("bad");
  expect(create).not.toHaveBeenCalled();
  expect(desk.act(id,{op:"chat.start",args})).toBeUndefined();
  expect(create).toHaveBeenCalledWith(office,expect.objectContaining({id:chatIdOf(id),workspace:"D:/sample",autoLevel:"ask",
    staff:[expect.objectContaining({lead:true}),expect.anything(),expect.anything()]}),args.text);
});
it("PC発の追加を行差分で同期し、個別指示・内部専用・別の会話の内容は出さない",()=>{
  const {office,desk,run,dispatch}=fixture();
  const w={ch:"chat" as const,id:office.id,limit:25};
  const lead=leadOf(office)!;lead.manual="内々の依頼";
  run.log.push({kind:"boss",staffId:null,id:"x",text:"引用 内々の依頼",at:10});
  const first=desk.table(w)!;
  expect(JSON.stringify(first)).not.toContain("内々の依頼");
  run.log.push({kind:"lead",staffId:lead.id,id:"y",text:"集計しました",at:11});
  const next=desk.table(w)!;
  expect(patch(first,next)?.set).toEqual({y:expect.objectContaining({text:"集計しました"})});
  expect(patch(next,desk.table(w)!)).toBeUndefined();
  expect(desk.read("chat.text",{id:office.id,row:"x"})).toBeUndefined();
  const call={op:"chat.send" as const,args:{id:office.id,text:"続きをお願い"}};
  expect(desk.act(id,call)).toBeUndefined();
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({t:"boss",text:call.args.text}));
  lead.manual="作業変更";
  expect(desk.act(id,call)).toBe("changed");
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it("担当との受け渡しを時刻順で追加し、子の進捗には道具の入力や結果を含めない",()=>{
  const {office,desk,run}=fixture();
  const staff=office.staff.find(s=>!s.lead)!;
  const w={ch:"chat" as const,id:office.id,limit:25};
  run.log.push({kind:"boss",staffId:null,id:"x",text:"集計をお願いします",at:10});
  run.log.push({kind:"lead",staffId:leadOf(office)!.id,id:"y",text:"集計しました",at:30});
  run.threads={[staff.id]:[
    {id:"t-1",at:12,role:"in",text:"会場を調査"},
    {id:"t-2",at:19,role:"tool",text:"内部出力"},
    {id:"t-3",at:20,role:"out",text:"個別の内容",privateQuote:true},
  ]};
  run.staff[staff.id].status="working";
  run.staff[staff.id].tools={a:{name:"Agent",input:{prompt:"子の内部指示"},result:"内部出力",done:false,error:false}};
  const first=desk.table(w) as Tables["chat"];
  expect(first.order).toEqual(["x","job:t-1","job:t-3","y"]);
  expect(first.rows["job:t-1"]).toMatchObject({kind:"job",phase:"given",staff:staff.id});
  expect(first.rows["job:t-3"]).toMatchObject({kind:"job",phase:"reported"});
  expect(first.head.team[0].kids).toMatchObject([{state:"working"}]);
  expect(JSON.stringify(first)).not.toMatch(/内部出力|内部指示|個別の内容/);
  run.staff[staff.id].tools.a.done=true;
  expect((desk.table(w) as Tables["chat"]).head.team[0].kids).toMatchObject([{state:"done"}]);
});
it("PCでの許可以前、閲覧のみ、取消後、別端末の指示を受け付けない",async()=>{
  const {current,office,dispatch}=fixture();
  let ask:DeskAsk|undefined;
  const invoke=vi.fn(async(_cmd:string,_data:Record<string,unknown>)=>true);
  const bridge=new DeskBridge(peer.scope,crypto.randomUUID(),invoke,()=>current,()=>({active:true,control:true,askOnly:true}),v=>{ask=v});
  const watch={...peer,msg:{t:"watch",on:[{sub:"1",ch:"chat",id:office.id,limit:50}]}};
  const act={...peer,ticket:"one",request:{action:"do",id,call:{op:"chat.send",args:{id:office.id,text:"別案も見せて"}}}};
  await bridge.tick();await bridge.receive(watch);await bridge.receive(act);
  expect(deskCode(peer.device)).toBe("000 000");
  expect(ask?.code).toBe("000 000");
  expect(JSON.stringify(invoke.mock.calls)).not.toContain('"push"');
  expect(dispatch).not.toHaveBeenCalled();
  ask!.answer(true);await Promise.resolve();await bridge.tick();
  expect(JSON.stringify(invoke.mock.calls)).toContain('"push"');
  await bridge.receive({...act,device:"B".repeat(43)});
  expect(dispatch).not.toHaveBeenCalled();
  await bridge.receive(act);expect(dispatch).toHaveBeenCalledTimes(1);
  bridge.forget(peer.device);await bridge.receive(act);
  await bridge.receive({...watch,control:false});ask!.answer(true);
  await bridge.receive(act);await bridge.stop();await bridge.receive(act);
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it("会話以外へ切り替えても購読を維持し、戻ると続きが届く",async()=>{
  const {current,office,run}=fixture();
  let view:OwnerContext|undefined=current;
  const invoke=vi.fn(async(_cmd:string,_data:Record<string,unknown>)=>true);
  const bridge=new DeskBridge(peer.scope,crypto.randomUUID(),invoke,()=>view,()=>({active:true,control:true,askOnly:true}),()=>{});
  bridge.enroll(peer.device,true);
  await bridge.receive({...peer,msg:{t:"watch",on:[{sub:"1",ch:"chat",id:office.id,limit:10}]}});
  invoke.mockClear();view=undefined;await bridge.tick();
  expect(JSON.stringify(invoke.mock.calls)).not.toContain('"gone"');
  view=current;run.busy=true;await bridge.tick();
  expect(JSON.stringify(invoke.mock.calls)).toContain('"push"');
});
it.each(["timeout","decline"])("許可待ち %s 後は新しい接続だけ再依頼できる",async mode=>{
  const {current}=fixture();
  let ask:DeskAsk|undefined;
  const bridge=new DeskBridge(peer.scope,crypto.randomUUID(),async()=>true,()=>current,()=>({active:true,control:true,askOnly:true}),v=>{ask=v});
  const watch={...peer,msg:{t:"watch",on:[{sub:"1",ch:"desk"}]}};
  await bridge.receive(watch);
  const first=ask!;
  if(mode==="timeout"){
    vi.useFakeTimers();
    try{vi.setSystemTime(first.until+1);await bridge.tick()}finally{vi.useRealTimers()}
  }else first.answer(false);
  await bridge.receive(watch);expect(ask).toBeUndefined();
  await bridge.receive({...watch,opened:2,conn:"new"});
  expect(ask).toBeDefined();expect(ask).not.toBe(first);
  first.answer(true);expect(ask).toBeDefined();
});
it("成果物への回答は、表示したPCの確認番号を付けて一度だけ渡す",()=>{
  const {office,desk,dispatch,run}=fixture();
  run.approval={id:"answer1",staffId:leadOf(office)!.id,title:"確認",body:"確認してください",file:null,at:1};
  const {head}=desk.table({ch:"chat",id:office.id,limit:25}) as Tables["chat"];
  const call={op:"chat.answer" as const,args:{id:office.id,ask:head.asks[0].id,answer:{kind:"allow" as const}}};
  expect(desk.act(id,call)).toBeUndefined();
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({t:"approve",approvalId:"answer1"}));
  run.approval.id="answer2";expect(desk.act(id,call)).toBe("changed");
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it("専用の作業場所でも、元のプロジェクトを一覧と新規依頼で共有する",()=>{
  const {office,desk,current,create}=fixture();
  const base={...office,id:"parent"};
  office.worktree={root:"D:/wt",source:base.workspace!,branch:"feature"};
  office.workspace="D:/wt";
  current.desk!.list=()=>[office,base];
  const {head}=desk.table({ch:"desk"}) as Tables["desk"];
  expect(head.projects).toHaveLength(1);
  expect(head.start.project).toBe(head.projects[0].id);
  expect(desk.act(id,{op:"chat.start",args:{...head.start,text:"資料を作って"}})).toBeUndefined();
  expect(create).toHaveBeenCalledWith(office,expect.objectContaining({workspace:"D:/sample"}),"資料を作って");
});
it("大きい日本語の会話は枠ごとに分割する",()=>{
  const parts=split({text:"作業中".repeat(12000)});
  expect(parts.length).toBeGreaterThan(1);
  for(const part of parts)expect(JSON.stringify(part).length).toBeLessThan(16000);
});
