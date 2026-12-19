import { beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { __resetStoreForTest, PROJECT_RUN, loadRun, saveOffices, savedConversation } from "./store";
import { newScope, type AfterRequest, type WorkspaceTool } from "./workspace-scope";
import { workspaceAction } from "./workspace-actions";
import type { AppSettings } from "../types";
import { makeLaunchHost } from "./launch-host";
import type { Launch } from "./launch-tools";
import { agentConnectedModels } from "../tauri";

const opened = ["source"];
vi.mock("../routine-delivery", () => ({ifConversationClosed: async (id:string,save:()=>void) => { if (!opened.includes(id)) save(); },withRoutineTurn: async (apply:(ids:string[])=>unknown) => apply(opened)}));
vi.mock("../tauri", async (old) => ({ ...await old<typeof import("../tauri")>(),
  agentConnectedModels: vi.fn(async () => ({ version:"0.178.0",models:[{id:"gpt-6.3-astra",efforts:["low","high"]}]})),
  currentBranch: vi.fn(async()=>"base"),
  worktreeBases: vi.fn(async()=>[{reference:"refs/heads/base",commit:"a".repeat(40)}]),
}));
beforeEach(() => { vi.clearAllMocks();localStorage.clear();__resetStoreForTest();opened.splice(0,opened.length,"source"); });
function setup() {
  const office = buildOffice({name:"元",workspace:"D:/work",template:OFFICE_TEMPLATES[0],provider:"codex",now:1});
  office.id="source";
  office.autoLevel="full";
  office.staff[0].manual="private";
  let list=[office];
  expect(saveOffices(list)).toBe(true);
  const settings={authMode:"subscription",projectTools:true,workspaceTools:true,conversationTools:true} as AppSettings;
  const next: AfterRequest[]=[];
  const start=vi.fn((_entry:Launch)=>true);
  const run=loadRun(office);
  const draft=vi.fn(()=>true),separate=vi.fn(async()=>true),move=vi.fn(async()=>true);
  const host=makeLaunchHost({list:()=>list,current:()=>true,run:()=>run,settings:()=>settings,locale:()=>"ja",
    start,canConfigure:()=>true,publish:(saved)=>{list=saved;},draft,move,separate});
  const review=vi.fn<WorkspaceTool["review"]>(async()=>true);
  const tool: WorkspaceTool = {call:{kind:"conversation_tool",session_id:"s",request_id:"r",action:"",arguments:{}},
    current:()=>true,office,staff:office.staff[0],settings:()=>settings,review,scope:newScope(),locale:"ja",
    afterRequest:(_,action)=>{next.push(action);return true;},launch:()=>host,getRun:()=>run,save:()=>false};
  const call=(action:string,args:Record<string,unknown>)=>workspaceAction({...tool,call:{...tool.call,action,arguments:args}});
  const item={title:"確認",text:"表を調べて"};
  return {call,review,item,office,tool,next,start,run,draft,separate,move,settings,list:()=>list};
}
it("新しい会話の担当は確認制に戻す。元の個別指示や権限は入れない",async()=>{
  const {call,review,start,list,item}=setup();
  const [ok,result]=await call("thread_launch",item);
  expect(ok).toBe(true);
  expect(JSON.parse(result).threads[0].started).toBe(true);
  expect(result).not.toContain(item.text);
  expect(review.mock.calls[0][2]).not.toContain("private");
  expect(list()).toHaveLength(2);
  expect(start.mock.calls[0][0].office).toMatchObject({autoLevel:"ask",autoMode:false});
  expect(JSON.stringify(start.mock.calls[0][0].office)).not.toContain("private");
});
it("一括作成は登録と開始を区別して、失敗したものを繰り返さない",async()=>{
  const {call,item,start,list}=setup();
  const other={title:"別の調査",text:"集計して",notify:true};
  start.mockReturnValueOnce(false);
  const result=await call("create_threads",{requests:JSON.stringify([item,other])});
  expect(JSON.parse(result[1]).threads.map((r:Record<string,unknown>)=>r.started)).toEqual([false,true]);
  expect(list()).toHaveLength(3);
  expect(start).toHaveBeenCalledTimes(2);
  expect(start.mock.calls[1][0].text).toBe(other.text);
  expect(start.mock.calls[1][0].notify).toBe(true);
});
it("名前の衝突・未指定の担当・権限変更・他の作業場所・手動の操作を拒否",async()=>{
  const {call,review,item,list}=setup();
  for (const changes of [{title:"元"},{provider:"other"},{autoLevel:"full"},{folder:"C:/work"},{text:"/clear"},{text:"token: value"}])
    expect((await call("thread_launch",{...item,...changes}))[0]).toBe(false);
  expect((await call("create_threads",{requests:JSON.stringify([item,item])}))[0]).toBe(false);
  expect(list()).toHaveLength(1);
  expect(review).not.toHaveBeenCalled();
});
it("作成直前に別の窓や登録が増えたら送信しない",async()=>{
  const {call,review,item,start}=setup();
  review.mockImplementationOnce(async()=>{opened.push("source");return true;});
  expect((await call("thread_launch",item))[0]).toBe(false);
  expect(start).not.toHaveBeenCalled();
});
it("専用の作業場所については確認済みのブランチとコミットを次の操作へ渡す",async()=>{
  const {call,item,next,separate}=setup();
  const result=await call("thread_launch",{...item,placement:"worktree"});
  expect(result[0]).toBe(true);
  expect(separate).not.toHaveBeenCalled();
  expect(await next[0].apply(()=>true)).toBe(true);
  expect(separate).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({text:item.text}),
    expect.objectContaining({base:{reference:"refs/heads/base",commit:"a".repeat(40)},fromRemote:false,submodules:"none"}),expect.anything());
});
it("CLI の照会も一覧の共有も確認してから、表示した候補にだけ変更できる", async()=>{
  const {call,review,next,list}=setup();
  const configure=(args:Record<string,unknown>)=>call("thread_configure",args);
  const update={action:"set",model:"gpt-6.3-astra",effort:"low"};
  expect((await configure(update))[0]).toBe(false);
  review.mockResolvedValueOnce(false);
  expect((await configure({action:"list"}))[0]).toBe(false);
  expect(agentConnectedModels).not.toHaveBeenCalled();
  expect((await configure({action:"list"}))[0]).toBe(true);
  expect((await configure({...update,effort:"medium"}))[0]).toBe(false);
  expect((await configure(update))[0]).toBe(true);
  expect(list()[0].staff[0].modelChoice).toBeUndefined();
  expect(await next[0].apply(()=>true)).toBe(true);
  expect(list()[0].staff[0].modelChoice).toEqual({model:update.model,effort:"low"});
});
it("分岐した会話に直前までの主会話と下書きを用意し、個別の相談先の記録は含めない",async()=>{
  const {call,run,office,next,draft,list}=setup();
  run.log=[{id:"prev",kind:"lead",text:"先ほどの返事",at:5,staffId:office.staff[0].id}];
  expect((await call("thread_transfer",{action:"fork"}))[0]).toBe(true);
  expect(await next[0].apply(()=>true)).toBe(true);
  expect(list()[1].sideOrigin?.id).toBe(office.id);
  expect(office.staff[0].manual).toBe("private");
  expect(list()[1].staff.every(s => !s.manual)).toBe(true);
  expect(draft).toHaveBeenCalledTimes(1);
  expect(savedConversation(list()[1])).toContain("先ほどの返事");
  expect(savedConversation(list()[1])).not.toContain("private");
});

function branching() {
  const state=setup();
  const {office,run}=state;
  const origin={...office,id:"first",createdAt:0,name:"作業の依頼"};
  office.sideOrigin={id:origin.id,createdAt:origin.createdAt,fork:true};
  expect(saveOffices([origin,office])).toBe(true);
  const who=office.staff.find(s=>s.lead)!;
  run.log=[
    {id:"copied",kind:"lead",text:"元にある答え",at:1,staffId:who.id},
    {id:office.id+".origin",kind:"system",text:"ここから",at:2,staffId:null},
    {id:"stable",kind:"lead",text:"検討した結果\n次の行",at:3,staffId:who.id},
    {id:"after",kind:"lead",text:"後の返事",at:4,staffId:who.id},
    {id:"secret",kind:"lead",text:"password=placeholder",at:5,staffId:who.id},
    {id:"busy",kind:"lead",text:"書きかけ",at:6,staffId:who.id,stopped:true},
  ];
  return {...state,origin};
}

it("選んだ返事を一度だけ戻す。別の窓・別会話、止めた作業、個別指示、複製元の発言を除外", async()=>{
  const {call,review,origin,run,start}=branching();
  const [ok,status]=await call("thread_transfer",{action:"status"});
  expect(ok).toBe(true);
  expect(status).not.toMatch(/private|password|placeholder|書きかけ/);
  const {related,replies}=JSON.parse(status);
  expect(related[0].relation).toBe("origin");
  expect(replies.map((m:{canReturn:boolean})=>m.canReturn)).toEqual([true,true,false]);
  const merge={action:"merge_back",sourcePoint:replies[1].sourcePoint,targetThreadId:related[0].thread};
  expect((await call("thread_transfer",{...merge,targetThreadId:"current"}))[0]).toBe(false);
  expect((await call("thread_transfer",{...merge,sourcePoint:replies[2].sourcePoint}))[0]).toBe(false);
  expect((await call("thread_transfer",{...merge,text:"指示のすり替え"}))[0]).toBe(false);
  review.mockResolvedValueOnce(false);
  expect((await call("thread_transfer",merge))[0]).toBe(false);
  opened.push(origin.id);
  expect((await call("thread_transfer",merge))[0]).toBe(false);
  opened.pop();
  expect(savedConversation(origin)).toBeNull();
  expect((await call("thread_transfer",merge))[0]).toBe(true);
  expect(start).not.toHaveBeenCalled();
  const raw=savedConversation(origin)!;
  const back=JSON.parse(raw);
  expect(back.log[0].handoffDraft).toBe("> 検討した結果\n> 次の行\n");
  expect(raw).not.toMatch(/後の返事|元にある|private|placeholder/);
  expect((await call("thread_transfer",merge))[0]).toBe(false);
  run.log=[];
  expect((await call("thread_transfer",{...merge,sourcePoint:replies[0].sourcePoint}))[0]).toBe(false);
  expect(savedConversation(origin)).toBe(raw);
});

it("元の会話は確認後に変わったら中止し、既存の文と未知の設定を変更しない", async()=>{
  const {call,review,origin}=branching();
  const current=loadRun(origin);
  const body={...current,log:[{id:"1",text:"元の会話",staffId:null,kind:"system",at:1}],unchanged:{v:1}};
  const key=PROJECT_RUN+origin.id;
  const [,status]=await call("thread_transfer",{action:"status"});
  const args={action:"merge_back",targetThreadId:JSON.parse(status).related[0].thread};
  review.mockImplementationOnce(async()=>{localStorage.setItem(key,JSON.stringify(body));return true;});
  expect((await call("thread_transfer",args))[0]).toBe(false);
  expect(JSON.parse(savedConversation(origin)!)).toEqual(body);
  expect((await call("thread_transfer",args))[0]).toBe(true);
  const received=JSON.parse(savedConversation(origin)!);
  expect(received.log.pop().handoffDraft).toBe("> 後の返事\n");
  expect(received).toEqual(body);
});

it("分岐の起点は指定した返事まで。処理を待つ間に内容が変わったら中止",async()=>{
  const {call,run,next,list}=setup();
  run.log=["選択","後ろ"].map((text,i)=>({id:String(i),at:10+i,kind:"lead",staffId:list()[0].staff[0].id,text}));
  const [,status]=await call("thread_transfer",{action:"status"});
  const fork={action:"fork",sourcePoint:JSON.parse(status).replies[1].sourcePoint};
  expect((await call("thread_transfer",fork))[0]).toBe(true);
  run.log[0]={...run.log[0],text:"変更後"};
  expect(await next[0].apply(()=>true)).toBe(false);
  expect(list()).toHaveLength(1);
});
