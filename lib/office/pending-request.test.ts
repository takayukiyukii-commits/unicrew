import { beforeEach, expect, it, vi } from "vitest";
import { __resetStoreForTest, openReviewedRun, saveOffices } from "./store";
import { emptyRun } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { newScope, type WorkspaceTool } from "./workspace-scope";
import { workspaceAction } from "./workspace-actions";
import type { AppSettings } from "../types";

const opened:string[]=[];
vi.mock("../routine-delivery",()=>({withRoutineTurn:async (fn:(list:string[])=>unknown)=>fn(opened)}));
beforeEach(()=>{ localStorage.clear(); __resetStoreForTest(); opened.length=0; });

function setup() {
  const office=buildOffice({name:"送る側",workspace:"D:/test",template:OFFICE_TEMPLATES[0]});
  const target={...office,id:"to",name:"質問側"};
  expect(saveOffices([office,target])).toBe(true);
  const question={id:"q",staffId:target.staff[0].id,kind:"question" as const,text:"行き先は？",at:10};
  const state=emptyRun(target);
  state.log=[{id:"past",kind:"boss",staffId:null,text:"private",at:1},question];
  state.staff[question.staffId].status="waiting";
  const key="unicrew.projects.run.v1."+target.id;
  const raw=JSON.stringify(state);
  localStorage.setItem(key,raw);
  const send=vi.fn(()=>true);
  const review=vi.fn<WorkspaceTool["review"]>(async()=>true);
  const settings={conversationTools:true,workspaceTools:true,questionTools:true,authMode:"subscription"} as AppSettings;
  const tool:WorkspaceTool={office,staff:office.staff[0],scope:newScope(),settings:()=>settings,current:()=>true,locale:"ja",send,review,
    call:{action:"pending_request",arguments:{},kind:"conversation_tool",request_id:"r",session_id:"s"},getRun:()=>null,save:()=>false};
  tool.scope.threads.set("handle",target);
  const call=(args:Record<string,unknown>)=>workspaceAction({...tool,call:{...tool.call,arguments:{thread:"handle",...args}}});
  const read=()=>call({action:"read"});
  const answer=(requestId:string)=>call({action:"answer",requestId,answer:"京都"});
  return {tool,send,review,question,raw,key,state,settings,target,call,read,answer};
}

it("元の会話本文や権限を渡さずに、読み取った質問への回答を1回だけ受け付ける",async()=>{
  const {read,answer,target,raw,send}=setup();
  const [ok,body]=await read();
  expect(ok).toBe(true);
  expect(body).not.toContain("private");
  const {requestId}=JSON.parse(body);
  expect((await answer(requestId))[0]).toBe(true);
  expect((await answer(requestId))[0]).toBe(false);
  expect(send).toHaveBeenCalledWith(target,raw,"京都",[],"q");
  expect(openReviewedRun(target,raw,"ja")).toBeNull();
  expect(openReviewedRun(target,raw,"ja","q")?.run.log.at(-1)?.text).toBe("行き先は？");
});

it.each(["permission","approval","pending","changed","window","decline","disabled","hidden"])("回答を送れない状態 %s",async(kind)=>{
  const {read,answer,key,state,settings,review,send}=setup();
  const {requestId}=JSON.parse((await read())[1]);
  if (kind==="window") opened.push("to");
  if (kind==="disabled") settings.questionTools=false;
  if (kind==="decline") review.mockResolvedValueOnce(false);
  if (kind==="changed") state.log[1].text="変更後";
  if (kind==="hidden") state.log[1].text="password: test";
  if (kind==="pending") state.pending=["追加依頼"];
  if (kind==="permission") state.permissions=[{id:"p",staffId:state.log[1].staffId}] as typeof state.permissions;
  if (kind==="approval") state.approval={id:"a",title:"許可",staffId:state.log[1].staffId} as typeof state.approval;
  localStorage.setItem(key,JSON.stringify(state));
  expect((await answer(requestId))[0]).toBe(false);
  expect(send).not.toHaveBeenCalled();
});
