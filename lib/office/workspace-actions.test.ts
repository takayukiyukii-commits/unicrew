import { beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { BOSS_PREFIX, emptyRun } from "./engine";
import { loadOffices, saveOffices, __resetStoreForTest } from "./store";
import { arrangement, revise } from "./conversation-list";
import { newScope, shareable, type WorkspaceTool } from "./workspace-scope";
import { workspaceAction, workspaceEnabled } from "./workspace-actions";
import { APP_SETTINGS_KEYS, SETTINGS } from "../settings-registry";
import type { AppSettings } from "../types";

vi.mock("../tauri", async (old) => ({ ...await old<typeof import("../tauri")>(),
  worktreePlaces: vi.fn(async () => [{ current: true, branch: "dev", path: "/hidden/root", head:"aabbccddeeff", locked: false }]),
  workspaceStatus: vi.fn(async () => ({ paths: [{file:"hidden", staged:true, working:false}], truncated:false,
    history:{ branch:"dev", commits:[{title:"hidden"}], comparison:{base:"main",ahead:2,behind:1} } })),
}));
beforeEach(() => { localStorage.clear(); __resetStoreForTest(); });
function fixture() {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "開いている会話", workspace: "C:/hidden/one", now: 1 });
  const staff = office.staff.find((s) => s.lead)!;
  staff.manual = "hidden 個別手順";
  const other = { ...office, id:"hidden-id", name:"前回の調査" };
  const outside = { ...office, id:"outside", name:"別の場所", workspace:"D:/hidden/elsewhere" };
  expect(saveOffices([office, other, outside])).toBe(true);
  const old = emptyRun(other);
  const messages = [
    { kind:"boss", instruction:true, text:"公開用の表を作って" }, { kind:"lead", text:"一覧表は完成です" },
    { kind:"boss", text:"hidden 特別な返事" }, { kind:"question", text:"hidden 未確認" },
    { kind:"system", text:"hidden 途中記録" }, { kind:"boss", manualAttachment:true, text:"hidden 添付あり" },
    { kind:"lead", text:"hidden 途中結果", publication:{form:"progress"} },
    { kind:"lead", text:"hidden secret: test" }, { kind:"lead", text:"hidden 中断", stopped:true },
  ].map((row, index) => ({...row, id:String(index), staffId:null, at:100+index}));
  const raw = JSON.stringify({ ...old, log:messages, threads:{ private:[{role:"direct",text:"hidden 個別相談"}] } });
  const oldKey = "unicrew.projects.run.v1." + other.id;
  localStorage.setItem(oldKey,raw);
  const settings = { conversationTools: true, workspaceTools: true } as AppSettings;
  let run = emptyRun(office);
  const review = vi.fn<WorkspaceTool["review"]>(async () => true);
  const tool: WorkspaceTool = { call:{kind:"conversation_tool",session_id:"s",request_id:"r",action:"",arguments:{}},
    office, staff, locale:"ja", current:()=>true, getRun:()=>run, settings:()=>settings, scope:newScope(), review,
    save:(before,next)=>{ if(run!==before)return false; run=next; return true; } };
  const call = (action:string, args:Record<string, unknown> = {}) => workspaceAction({ ...tool, call:{ ...tool.call, action, arguments:args } });
  const data = async (action:string, args:Record<string, unknown> = {}) => {
    const [ok, message] = await call(action,args);
    expect(message).not.toContain("hidden");
    expect(ok, message).toBe(true);
    return JSON.parse(message);
  };
  const handle = async () => (await data("thread_list")).conversations.find((o:{title:string})=>o.title===other.name).thread;
  return { call, data, handle, review, tool, other, outside, raw, oldKey, settings, run:()=>run };
}

it("個別設定は既定オフで、以前の会話名の許可だけでは呼べない", async () => {
  expect(workspaceEnabled({ conversationTools:true,projectTools:true } as AppSettings)).toBe(false);
  expect(APP_SETTINGS_KEYS).toContain("workspaceTools");
  expect(SETTINGS.find((s)=>s.id==="workspaceTools")?.section).toBe("permissions");
  const {settings,call,review}=fixture();
  settings.workspaceTools = false;
  expect((await call("thread_list"))[0]).toBe(false);
  expect(review).not.toHaveBeenCalled();
});

it("一覧を拒否すると番号は残らず、別のプロジェクト・保存用ID・新しい依頼からは読めない",async()=>{
  const {call,data,tool,review,handle,other,outside}=fixture();
  review.mockResolvedValueOnce(false);
  expect((await call("thread_list"))[0]).toBe(false);
  expect(tool.scope.threads.size).toBe(0);
  expect((await data("project_list")).projects).toHaveLength(2);
  const thread=await handle();
  for(const key of [other.id,outside.id,"current", "new"]) expect((await call("thread_read",{thread:key}))[0]).toBe(false);
  expect(thread).not.toBe(other.id);
  expect((await data("thread_read",{thread})).messages.map((m:{text:string})=>m.text)).toEqual(["一覧表は完成です","公開用の表を作って"]);
  expect((await data("thread_search",{query:"一覧表"})).matches[0].thread).toBe(thread);
  expect((await data("thread_search",{query:"hidden"})).matches).toHaveLength(0);
  tool.scope=newScope();
  expect((await call("thread_read",{thread}))[0]).toBe(false);
});

it("抜粋の確認中に元の会話が変わった場合は古い本文を返さない",async()=>{
  const {call,review,handle,oldKey}=fixture();
  const thread=await handle();
  review.mockImplementationOnce(async()=>{ localStorage.setItem(oldKey,"{}"); return true; });
  const [ok,text]=await call("thread_read",{thread});
  expect(ok).toBe(false);
  expect(text).not.toContain("一覧表");
});

it("文章の途中の秘密らしき行や不可視の文字は抜粋候補から除外する",()=>{
  for (const value of ["abc\nmy_token = test", "Authorization: test", "abc\u202ezzz", "D:/secrets/test", "https://name:pass@example.invalid"]) expect(shareable(value)).toBe(false);
  expect(shareable("a".repeat(200_000))).toBe(true);
});

it("会話の整理は本文を変えず、複数の話題をまとめて更新。確認中に入った変更を優先",async()=>{
  const {data,call,handle,tool,other,review,raw,oldKey}=fixture();
  const thread=await handle();
  await data("thread_organize",{thread,placement:"pinned"});
  expect(arrangement(other).value.position?.mode).toBe("pinned");
  await data("thread_group",{threads:["current",thread],topic:"開発"});
  expect(arrangement(tool.office).value.topic).toBe("開発");
  expect(arrangement(other).value.topic).toBe("開発");
  review.mockImplementationOnce(async()=>{ revise(arrangement(other),{topic:"別の修正"});return true; });
  expect((await call("thread_group",{threads:["current",thread],clear:true}))[0]).toBe(false);
  expect(arrangement(tool.office).value.topic).toBe("開発");
  expect(arrangement(other).value.topic).toBe("別の修正");
  expect(localStorage.getItem(oldKey)).toBe(raw);
  expect(loadOffices()).toHaveLength(3);
});

it("送信待ちの確認を1回の変更に限り、個別相談を動かさず元の列が変わったら止める",async()=>{
  const {call,run,data,review}=fixture();
  run().pending=[BOSS_PREFIX+"一件目", BOSS_PREFIX+"二件目", "hidden 相談"];
  const queue=(action:string,index?:number,text?:string)=>call("queue",{action,index,...(text&&{text})});
  expect((await queue("remove",1))[0]).toBe(false);
  const read=()=>data("queue",{action:"list"});
  expect((await read()).pending[2].editable).toBe(false);
  expect((await queue("up",2))[0]).toBe(true);
  expect(run().pending![0]).toBe(BOSS_PREFIX+"二件目");
  expect((await queue("edit",1,"書き直し"))[0]).toBe(false);
  await read();
  expect((await queue("edit",1,"書き直し"))[0]).toBe(true);
  expect(run().pending![0]).toBe(BOSS_PREFIX+"書き直し");
  await read();
  expect((await queue("remove",3))[0]).toBe(false);
  await read();
  review.mockImplementationOnce(async()=>{ run().pending=[BOSS_PREFIX+"新しい列"];return true; });
  expect((await queue("remove",1))[0]).toBe(false);
  expect(run().pending![0]).toBe(BOSS_PREFIX+"新しい列");
  await read();
  expect((await queue("remove",1))[0]).toBe(true);
  expect(run().pending).toEqual([]);
});

it("作業場所の状態にはパスやファイル名、履歴本文を出さない",async()=>{
  const {data,call,review}=fixture();
  expect((await data("worktree_list")).worktrees[0].current).toBe(true);
  expect(await data("worktree_status")).toMatchObject({branch:"dev",staged:1,working:0,comparison:{ahead:2}});
  expect((await call("worktree_status",{workspace:"D:/other"}))[0]).toBe(false);
  expect(JSON.stringify(review.mock.calls)).not.toContain("hidden");
});
it("全プロジェクトの整理用の番号では本文を読めず、組み入れた後も本文と未読を保持する",async()=>{
  const {data,call,outside,tool,review,other,oldKey,raw}=fixture();
  revise(arrangement(outside),{tags:["調査"],unread:true});
  const {conversations,groupOnly}=await data("thread_list",{allProjects:true});
  expect(groupOnly).toBe(true);
  const row=conversations.find((c:{title:string})=>c.title===outside.name);
  expect(row).toMatchObject({inProject:false});
  const thread=row.thread;
  expect(thread).toMatch(/^g-/);
  for(const action of ["thread_read","thread_organize","thread_send"]){
    expect((await call(action,action==="thread_organize"?{thread,placement:"pinned"}:action==="thread_send"?{thread,text:"本文"}:{thread}))[0]).toBe(false);
  }
  expect(review).toHaveBeenCalledTimes(1);
  const {groupId}=await data("thread_group",{threads:[thread,"current"],topic:"計画"});
  expect(groupId).toMatch(/^[a-f0-9-]{36}$/);
  expect(arrangement(outside).value).toEqual({tags:["調査"],unread:true,topic:"計画",group:{id:groupId}});
  expect(arrangement(tool.office).value.group?.id).toBe(groupId);
  expect((await call("thread_group",{threads:[thread],clear:true}))[0]).toBe(false);
  const thread2=conversations.find((c:{title:string})=>c.title===other.name).thread;
  expect((await call("thread_group",{threads:[thread2],topic:"別の話題",groupId}))[0]).toBe(false);
  await data("thread_group",{threads:[thread2],topic:"計画",groupId});
  expect(arrangement(other).value.group?.id).toBe(groupId);
  expect(localStorage.getItem(oldKey)).toBe(raw);
  expect((await call("thread_group",{threads:["current"],topic:"別の名前"}))[0]).toBe(false);
  await data("thread_group",{threads:["current"],clear:true});
  expect(arrangement(tool.office).value.group).toBeUndefined();
  expect(arrangement(tool.office).value.topic).toBeUndefined();
});

it("別の場所の一覧を拒否、確認中に変更、または会話の保存後に番号を流用したら変更しない",async()=>{
  const {data,call,outside,tool,review}=fixture();
  review.mockResolvedValueOnce(false);
  expect((await call("thread_list",{allProjects:true}))[0]).toBe(false);
  expect(tool.scope.groups?.size??0).toBe(0);
  const pick=async()=>(await data("thread_list",{allProjects:true})).conversations.find((c:{title:string})=>c.title===outside.name).thread;
  const first=await pick();
  revise(arrangement(outside),{tags:["優先"]});
  expect((await call("thread_group",{threads:[first],topic:"保留"}))[0]).toBe(false);
  const second=await pick();
  review.mockImplementationOnce(async()=>{revise(arrangement(outside),{topic:"保存済み"});return true});
  expect((await call("thread_group",{threads:["current",second],topic:"保留"}))[0]).toBe(false);
  expect(arrangement(tool.office).value).toEqual({});
  expect(arrangement(outside).value).toEqual({topic:"保存済み"});
  expect((await call("thread_group",{threads:["current"],topic:"保存済み",groupId:crypto.randomUUID()}))[0]).toBe(false);
});
