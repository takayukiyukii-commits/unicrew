// @vitest-environment node
import {it,expect} from "vitest";
import { idleReply, dueForIdleCompact } from "./idle-compact";
import {canCompact,canTakeInstruction,emptyRun,step} from "./engine";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import type { Office,OfficeAgentEvent,OfficeInput } from "./types";

function open(provider:"claude"|"codex"|"goose"="codex") {
  const office:Office={...buildOffice({template:OFFICE_TEMPLATES[0],workspace:"D:/fixture",name:"QA",now:1}),autoLevel:"ask"};
  const lead=office.staff.find(s=>s.lead)!;
  lead.provider=provider;
  let run=emptyRun(office);
  Object.assign(run.staff[lead.id],{cliSessionId:"abc",sessionKey:"bound",started:true,status:"done"});
  const act=(input:OfficeInput)=>{
    const result=step(run,office,input,"ja");
    run=result.run;
    return result;
  };
  const event=(ev:OfficeAgentEvent)=>act({t:"agent",staffId:lead.id,ev,at:25});
  return {act,event,office,run,lead};
}

it.each(["claude","codex"] as const)("同じ %s の接続を保ち、履歴にある命令や操作を再び実行しない",provider=>{
  const {act,event,office,run,lead}=open(provider);
  expect(canCompact(run,office)).toBe(true);
  const compact=act({t:"compact",at:20});
  expect(compact.effects).toEqual([{t:"compact",staffId:lead.id,expected:"abc"}]);
  expect(compact.run.busy).toBe(true);
  expect(canTakeInstruction(compact.run,office)).toBe(false);
  expect(act({t:"compact",at:22}).effects).toEqual([]);
  expect(act({t:"boss",at:23,text:"入れない"}).effects).toEqual([]);
  expect(event({kind:"assistant_text",text:"再実行しない [[完了]]"}).run.staff[lead.id].draft).toBe("");
  expect(event({kind:"permission_request",request_id:"q",tool_name:"Read",input:{file_path:"a"}}).effects)
    .toEqual([{t:"permission",staffId:lead.id,requestId:"q",allow:false}]);
  expect(event({kind:"context_compacted"}).run.busy).toBe(true);
  const finished=event({kind:"result",subtype:"success",usage:{input_tokens:55,output_tokens:11}});
  expect(finished.run.busy).toBe(false);
  expect(finished.run.staff[lead.id]).toMatchObject({started:true,status:"done",cliSessionId:"abc",sessionKey:"bound"});
  expect(finished.run.log.at(-1)?.text).toContain("短くしました");
  expect(JSON.stringify(finished.run.log)).not.toContain("再実行");
  expect(finished.run.usage.leadTurns).toBe(0);
  expect(finished.run.usage.outputTokens).toBe(11);
  expect(canTakeInstruction(finished.run,office)).toBe(true);
});
it("完了した記録を受け取れなければ成功と言わない",()=>{
  const {act,event}=open();
  act({t:"compact",at:20});
  const end=event({kind:"result",subtype:"success"});
  expect(end.run.busy).toBe(false);
  expect(end.run.log.at(-1)?.text).toContain("確認できません");
});
it("未対応・自動・接続なし・回答待ちの会話へ送らない",()=>{
  const other=open("goose");
  expect(other.act({t:"compact",at:20}).effects).toEqual([]);
  const {run,office,lead}=open();
  expect(canCompact(run,{...office,autoLevel:"full"})).toBe(false);
  expect(canCompact({...run,busy:true},office)).toBe(false);
  expect(canCompact({...run,pending:["あとで"]},office)).toBe(false);
  run.staff[lead.id].cliSessionId=null;
  expect(canCompact(run,office)).toBe(false);
});

it("Claude の同じ依頼で、最後の入力が20万以上かつ期限の2分前からだけ短縮する",()=>{
  const {office,run,lead}=open("claude");
  const rt=run.staff[lead.id];
  run.log=[{id:"q",at:1000,kind:"boss",instruction:true,staffId:null,text:"表を確認"},
    {id:"a",at:9000,kind:"lead",staffId:lead.id,text:"確認結果"}];
  const ctx={tokens:200000,turns:[{question:"q",reply:"a"}],cacheMinutes:5 as const};
  rt.context=ctx;
  expect(idleReply(office,run)?.id).toBe("a");
  expect(dueForIdleCompact(office,run,180999,301000)).toBe(false);
  expect(dueForIdleCompact(office,run,181000,301000)).toBe(true);
  expect(dueForIdleCompact(office,run,301000,301000)).toBe(false);
  expect(dueForIdleCompact(office,run,181000,310000)).toBe(false);
  rt.context={...ctx,cacheMinutes:undefined};
  expect(idleReply(office,run)?.window).toBeUndefined();
  for (const bad of [{...ctx,tokens:199999},{...ctx,turns:[{question:"q",reply:"other"}]}]){
    rt.context=bad;
    expect(idleReply(office,run)).toBeUndefined();
  }
  rt.context=ctx;
  for (const changes of [{busy:true},{importedChat:{key:"external",messages:[]}},{reviewRoster:"pending"},{pending:["次"]},
    {log:[...run.log,{kind:"system" as const,staffId:null,id:"wait",at:9999,text:"引用"}]}]) {
    expect(idleReply(office,{...run,...changes})).toBeUndefined();
  }
  rt.providerTasks=[{id:"child",run:null,command:true,ambient:true}];
  expect(idleReply(office,run)).toBeUndefined();
  rt.providerTasks=undefined;
  lead.provider="codex";
  expect(idleReply(office,run)).toBeUndefined();
});
