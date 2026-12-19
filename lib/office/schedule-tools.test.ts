import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { newScope, type AfterRequest, type WorkspaceTool } from "./workspace-scope";
import { workspaceAction } from "./workspace-actions";
import { registerBossReceiver } from "./boss-bus";
import { routinePlan } from "./schedule-tools";
import { saveOffices } from "./store";
import { reviewedTeam } from "../routine-review";
import { readWorkflows } from "../workflow";
import { loadRoutines, markFired, nextRunAt, onceAt, reschedule, saveRoutines, shouldFire, STORAGE_KEY_V2 } from "../routines";
import type { AppSettings } from "../types";

const windows = vi.hoisted(()=>["one"]);
vi.mock("../routine-delivery",async(original)=>({
  ...await original<typeof import("../routine-delivery")>(),
  withRoutineTurn: async (run:(ids:string[])=>unknown) => run(windows),
}));
const now = new Date(2026,11,20,8,30);
const request = { name:"集計", task:"集計を見せて", frequency:"once", date:"2026-12-20", hour:9, minute:0 };
const spec = JSON.stringify({version:1,title:"案内",steps:[
  {kind:"question",text:"どの町？"},{kind:"wait",until:"2026-01-01T10:00:00Z"},{kind:"task",text:"地図を作って"}]});
beforeEach(()=>{
  vi.useFakeTimers({toFake:["Date"], now});
  localStorage.clear();
  windows.splice(0,windows.length,"one");
});
afterEach(()=>{ vi.useRealTimers();localStorage.clear();vi.restoreAllMocks(); });

function setup() {
  const office = { ...buildOffice({template:OFFICE_TEMPLATES[0],name:"送付先",workspace:"D:/sample",now:1}),id:"one" };
  office.staff[0].manual="外に出さない";
  expect(saveOffices([office])).toBe(true);
  const prefs = { authMode:"subscription",conversationTools:true, workspaceTools:true, workflows:true } as AppSettings;
  const review = vi.fn<WorkspaceTool["review"]>(async()=>true);
  let after: AfterRequest | undefined;
  const tool:WorkspaceTool = { office, staff:office.staff.find((s)=>s.lead)!,locale:"ja",settings:()=>prefs,
    current:()=>true,getRun:()=>emptyRun(office),scope:newScope(),review,save:()=>false,
    call:{kind:"conversation_tool",action:"",session_id:"qa",request_id:"id",arguments:{}},
    afterRequest: (_,req)=>{ if(after)return false; after=req; return true; } };
  const call = (action:string,args:Record<string,unknown>={}) => workspaceAction({...tool,call:{...tool.call,action,arguments:args}});
  const ok = async (action:string,args:Record<string,unknown>={})=>{
    const [success,reply]=await call(action,args);
    expect(success,reply).toBe(true);
    expect(reply).not.toContain("外に出さない");
    return reply;
  };
  const handle=async()=>JSON.parse(await ok("list_scheduled_tasks")).tasks[0].schedule;
  return { call,ok,tool,prefs,office,review,handle,after:()=>after! };
}

it("端末の現地時刻を確かめ、同じ一回の予定は再開後にも二度実行しない",async()=>{
  const { ok,office,prefs,review }=setup();
  await ok("schedule_task",request);
  const [row]=loadRoutines();
  expect(row.reviewedTeam).toBe(reviewedTeam(office,prefs));
  expect(row.reviewedTeam).not.toBe("");
  expect(JSON.stringify(row)).not.toContain("外に出さない");
  expect(JSON.stringify(review.mock.calls)).not.toContain("外に出さない");
  expect(shouldFire(row,now)).toBe(false);
  const due = new Date(2026,11,20,9);
  expect(nextRunAt(row,now)).toEqual(due);
  expect(shouldFire(row,due)).toBe(true);
  expect(shouldFire(row,new Date(2026,11,21))).toBe(true);
  expect(saveRoutines(markFired([row],row.id,due))).toBe(true);
  const done=loadRoutines()[0];
  expect(done.enabled).toBe(false);
  expect(shouldFire({...done,enabled:true},due)).toBe(false);
  expect(nextRunAt({...done,enabled:true},due)).toBeNull();
  const moved=reschedule(done.schedule,{type:"once",date:"2026-12-25",hour:12,minute:45},due);
  expect(nextRunAt({...row,schedule:moved},due)).toEqual(new Date(2026,11,25,12,45));
  expect(reviewedTeam({...office,autoLevel:"full"},prefs)).not.toBe(row.reviewedTeam);
  office.staff[0].manual="別の指示";
  expect(reviewedTeam(office,prefs)).not.toBe(row.reviewedTeam);
  expect(reviewedTeam(office,{...prefs,authMode:"apikey"})).toBe("");
  expect(reviewedTeam(office,{...prefs,workspaceTools:false})).toBe("");
});

it("不正日、曜日の重複、不明な設定、過去時刻を拒否。登録時刻より古い分は回収しない",async()=>{
  const { call,ok }=setup();
  expect(onceAt("2027-02-29",9,0)).toBeNull();
  expect(onceAt("2028-02-29",9,0)).toBeInstanceOf(Date);
  expect(onceAt("2028-01-01",24,0)).toBeNull();
  expect(routinePlan({frequency:"weekly",days:"1,1",hour:1,minute:5},now)).toBeNull();
  expect(routinePlan({frequency:"weekly",days:"5,1,3",hour:1,minute:5},now)?.days).toEqual([1,3,5]);
  expect(routinePlan({frequency:"interval",everyHours:8},now)?.everyHours).toBe(8);
  expect(routinePlan({frequency:"interval",everyHours:0},now)).toBeNull();
  for(const patch of [{hour:8},{date:"2026-02-29"},{remote:true},{name:"bad\nname"},{task:"private token: example"}])
    expect((await call("schedule_task",{...request,...patch}))[0]).toBe(false);
  await ok("schedule_task",{name:"朝",task:"確認",frequency:"daily",hour:7,minute:20});
  expect(shouldFire(loadRoutines()[0],now)).toBe(false);
});

it("同じ予定の名前と時刻だけを確認し、内容が変わったら削除しない",async()=>{
  const {ok,call,handle,review}=setup();
  await ok("schedule_task",request);
  const schedule=await handle();
  expect(JSON.stringify(review.mock.calls.at(-1))).not.toContain(request.task);
  const changed = {...loadRoutines()[0],prompt:"別の依頼"};
  saveRoutines([changed]);
  expect((await call("delete_scheduled_task",{schedule}))[0]).toBe(false);
  expect(loadRoutines()[0].prompt).toBe(changed.prompt);
  const key=await handle();
  review.mockResolvedValueOnce(false);
  expect((await call("delete_scheduled_task",{schedule:key}))[0]).toBe(false);
  expect(loadRoutines()).toHaveLength(1);
  await ok("delete_scheduled_task",{schedule:await handle()});
  expect(loadRoutines()).toHaveLength(0);
});

it("別窓・保存内容の変化・壊れた記録をそのまま保護する",async()=>{
  const {call,review}=setup();
  windows.push("one");
  expect((await call("schedule_task",request))[0]).toBe(false);
  windows.pop();
  review.mockImplementationOnce(async()=>{localStorage.setItem(STORAGE_KEY_V2,"[{}]");return true;});
  expect((await call("schedule_task",request))[0]).toBe(false);
  expect((await call("schedule_task",request))[0]).toBe(false);
  expect(localStorage.getItem(STORAGE_KEY_V2)).toBe("[{}]");
});

it.each(["実行","設定変更","場所変更","取消","重複窓"])("手動開始は確認した1件だけを終了後に渡す（%s）",async(mode)=>{
  const {ok,handle,after,office,prefs}=setup();
  await ok("schedule_task",request);
  const sent:string[]=[];
  const unregister=registerBossReceiver((text,target,gate)=>{
    if(!target||!gate||gate(target.id)!=="ready")return "recordFailed";
    sent.push(text);
    return "accepted";
  });
  try {
    await ok("run_scheduled_task_now",{schedule:await handle()});
    expect(sent).toEqual([]);
    if(mode==="設定変更")prefs.workspaceTools=false;
    if(mode==="場所変更")saveOffices([{...office,workspace:"D:/other"}]);
    if(mode==="重複窓")windows.push("one");
    expect(await after().apply(()=>mode!=="取消")).toBe(mode==="実行");
    expect(sent).toEqual(mode==="実行"?[request.task]:[]);
    expect(loadRoutines()[0].enabled).toBe(mode!=="実行");
    if(mode==="実行")expect(await after().apply(()=>true)).toBe(false);
  } finally { unregister(); }
});

it("質問、待機、作業を確認してから渡し、旧回答や手順の内容を自動で読み上げない",async()=>{
  const {ok,call,after}=setup();
  await ok("workflow",{action:"start",spec});
  expect((await call("workflow",{action:"answer",answer:"駅前"}))[0]).toBe(false);
  await ok("workflow",{action:"read"});
  await ok("workflow",{action:"answer",answer:"駅前"});
  expect(await ok("workflow",{action:"read"})).not.toContain("駅前");
  await ok("workflow",{action:"continue"});
  await ok("workflow",{action:"read"});
  const sent:string[]=[];
  const unregister=registerBossReceiver((text,target,gate)=>{
    if(!target||!gate||gate(target.id)!=="ready")return "recordFailed";
    sent.push(text);return "accepted";
  });
  try {
    await ok("workflow",{action:"run"});
    expect(sent).toEqual([]);
    expect(await after().apply(()=>true)).toBe(true);
    expect(sent).toEqual(["地図を作って\n\nどの町？\n駅前"]);
    expect(readWorkflows()[0].attempts).toHaveLength(1);
    await ok("workflow",{action:"read"});
    expect((await call("workflow_stop"))[0]).toBe(false);
  } finally { unregister(); }
});
it("手順の設定と読み取りが必要。取り消した後も進捗は残す",async()=>{
  const {ok,call,prefs}=setup();
  prefs.workflows=false;
  expect((await call("workflow",{action:"start",spec}))[0]).toBe(false);
  prefs.workflows=true;
  await ok("workflow",{action:"start",spec});
  expect((await call("workflow_stop"))[0]).toBe(false);
  await ok("workflow",{action:"read"});
  await ok("workflow_stop");
  expect(readWorkflows()[0].stopped).toBe(true);
});
