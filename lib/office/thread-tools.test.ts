import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { __resetStoreForTest, openReviewedRun, saveOffices } from "./store";
import { emptyRun } from "./engine";
import { newScope, type WorkspaceTool } from "./workspace-scope";
import { workspaceAction } from "./workspace-actions";
import type { AppSettings } from "../types";

const opened: string[] = [];
vi.mock("../routine-delivery", () => ({
  withRoutineTurn: async (apply: (list: string[]) => boolean) => apply(opened),
}));
beforeEach(() => { localStorage.clear(); __resetStoreForTest(); opened.length = 0; });
afterEach(() => { vi.useRealTimers(); });
function setup() {
  const source = buildOffice({ template:OFFICE_TEMPLATES[0], name:"確認元", workspace:"D:/work", now:1 });
  const target = { ...source, id:"second", name:"見積り", staff:source.staff.map((s) => ({ ...s, manual:"個別の指示" })) };
  expect(saveOffices([source,target])).toBe(true);
  const settings = { authMode:"subscription", conversationTools:true, workspaceTools:true } as AppSettings;
  const review = vi.fn<WorkspaceTool["review"]>(async () => true);
  const send = vi.fn<NonNullable<WorkspaceTool["send"]>>(() => true);
  const tool: WorkspaceTool = {
    call:{kind:"conversation_tool",session_id:"s",request_id:"r",action:"",arguments:{}},
    office:source, staff:source.staff.find((s) => s.lead)!, settings:() => settings, review, scope:newScope(), locale:"ja",
    current:() => true, getRun:() => emptyRun(source), send, save:() => false,
  };
  const thread = "reviewed";
  tool.scope.threads.set(thread,target);
  const call = (action:string,args:Record<string,unknown>) => workspaceAction({ ...tool, call:{ ...tool.call,action,arguments:args } });
  const msg = {thread,text:"数量を調べて"};
  return {source,target,review,send,settings,tool,thread,call,msg};
}

it("確認文は宛先と依頼だけ。個別の指示や保存先を依頼元のAIに返さない", async () => {
  const {call,msg,target,send,review} = setup();
  const [ok,answer] = await call("thread_send",msg);
  expect(ok).toBe(true);
  expect(answer).not.toMatch(/個別|work|見積り/);
  expect(review.mock.calls[0][2]).toContain(target.workspace!);
  expect(review.mock.calls[0][2]).not.toContain("個別の指示");
  expect(send).toHaveBeenCalledWith(target,null,msg.text,[]);
});

it.each(["otherWindow","permission","history","key","reject","roster"])("送信直前の変更は拒否 %s", async (kind) => {
  const {source,target,review,settings,call,msg,send} = setup();
  review.mockImplementation(async () => {
    if (kind === "otherWindow") opened.push(target.id);
    if (kind === "history") localStorage.setItem("unicrew.projects.run.v1.second", JSON.stringify(emptyRun(target)));
    if (kind === "permission") saveOffices([source,{ ...target, autoLevel:"full" }]);
    if (kind === "roster") saveOffices([source,{ ...target, staff:target.staff.map(s=>({...s,manual:"変更後"})) }]);
    if (kind === "key") settings.authMode="apikey";
    return kind !== "reject";
  });
  expect((await call("thread_send",msg))[0]).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it("自分自身、番号の取り違え、コマンド、鍵の可能性がある指示は確認前に拒否", async () => {
  const {review,call,msg}=setup();
  for (const change of [{thread:"current"},{thread:"second"},{text:"/clear"},{text:"secret: fixture"},{provider:"other"}]) {
    expect((await call("thread_send",{...msg,...change}))[0]).toBe(false);
  }
  expect(review).not.toHaveBeenCalled();
});

it("選択した資料は確認後にだけ1回送れ、名前も内容も元のAIへ渡らない", async () => {
  const {review,call,msg,send} = setup();
  const bytes = new TextEncoder().encode("private column");
  review.mockImplementation(async (_purpose,_title,_detail,pick) => {
    pick?.choose?.({name:"private.txt",size:bytes.length,arrayBuffer:async()=>bytes.buffer} as File);
    return true;
  });
  const stage = async () => {
    const [ok,body] = await call("attachment_prepare_upload",{});
    expect(ok).toBe(true);
    expect(body).not.toContain("private");
    return JSON.parse(body).upload;
  };
  const upload = await stage();
  const args = {...msg,uploads:[upload]};
  expect((await call("thread_send_attachments",{...msg,uploads:[upload,upload]}))[0]).toBe(false);
  expect((await call("thread_send_attachments",args))[0]).toBe(true);
  expect(send.mock.calls[0][3][0]).toMatchObject({name:"private.txt",body:"private column"});
  expect((await call("thread_send_attachments",args))[0]).toBe(false);
  const other = await stage();
  expect((await call("attachment_discard",{upload:other}))[0]).toBe(true);
  expect((await call("thread_send_attachments",{...msg,uploads:[other]}))[0]).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});

it("待ち時間の上限と、待つ間の完了を区別。履歴を返さない", async () => {
  vi.useFakeTimers();
  const {target,call,thread,tool} = setup();
  const run = {...emptyRun(target),busy:true};
  tool.observe=()=>({run,interrupt:()=>true});
  const check = async (seconds:number) => JSON.parse((await call("thread_wait",{thread,seconds}))[1]);
  expect(await check(0)).toEqual({thread,status:"working",timedOut:true});
  const later = check(15);
  run.busy=false;
  await vi.advanceTimersByTimeAsync(1020);
  expect(await later).toEqual({thread,status:"idle",timedOut:false});
  expect((await call("thread_wait",{thread,seconds:31}))[0]).toBe(false);
});

it("取り残された実行記録や復旧待ちを新しい会話扱いしない", () => {
  const {target}=setup();
  expect(openReviewedRun(target,null,"ja")?.run.officeId).toBe(target.id);
  const raw = JSON.stringify({...emptyRun(target),busy:true});
  localStorage.setItem("unicrew.projects.run.v1.second",raw);
  expect(openReviewedRun(target,raw,"ja")).toBeNull();
  expect(openReviewedRun(target,null,"ja")).toBeNull();
});
it("裏の処理は自分の接続のコマンドだけを待つ。担当への依頼や再実行と混ぜない",async()=>{
  const {call,source,tool,review}=setup();
  const lead=tool.staff;
  lead.provider="claude";
  expect(saveOffices([source])).toBe(true);
  let run=emptyRun(source);
  const id=lead.id;
  Object.assign(run.staff[id],{status:"working",started:true,providerTasks:[
    {id:"cmd",run:"1",command:true,ambient:false},
    {id:"agent",run:null,command:false,ambient:false},
  ]});
  tool.getRun=()=>run;
  tool.save=(before,after)=>{
    if(before!==run)return false;
    run=after;
    return true;
  };
  const checked=await call("background_wait",{taskIds:["cmd","agent","other"],needsUserAction:true});
  expect(checked[0]).toBe(true);
  expect(JSON.parse(checked[1])).toMatchObject({matched:["cmd"],unmatched:["agent","other"]});
  const observed=()=>run.staff[id].providerTasks?.map(t=>t.wait);
  expect(observed()).toEqual(["user",undefined]);
  for(const bad of [{taskIds:[]},{taskIds:["cmd","cmd"]},{taskIds:["cmd"],seconds:2},
    {taskIds:["cmd"],waiting:false,needsUserAction:true},{taskIds:["cmd"],taskId:"cmd"},{taskIds:["cmd"],waiting:1}]){
    expect((await call("background_wait",bad))[0]).toBe(false);
    expect(observed()).toEqual(["user",undefined]);
  }
  expect((await call("background_wait",{taskIds:["cmd"],waiting:false}))[0]).toBe(true);
  expect(observed()).toEqual(["released",undefined]);
  tool.current=()=>false;
  expect((await call("background_wait",{taskIds:["cmd"]}))[0]).toBe(false);
  expect(observed()).toEqual(["released",undefined]);
  expect(review).not.toHaveBeenCalled();
});
