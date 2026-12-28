// @vitest-environment node
import { it, expect } from "vitest";
import { agentSessionKey } from "./agents";
import { continuationFor, mayContinue, readContinuation } from "./continue-after-close";
import { BOSS_PREFIX, emptyRun, reconcileRun, step } from "./engine";
import { officeT } from "./i18n";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

const office={...buildOffice({template:OFFICE_TEMPLATES[0],name:"試験",workspace:"D:/work",now:1}),autoLevel:"ask" as const};
const lead=office.staff.find(s=>s.lead)!;
const receipt=continuationFor(office,{rules:"応答の決まり",model:"m"});
const original="完了内容がまだわからない依頼";
const text=officeT("restart.request","ja");

function working(){
  let run=step(emptyRun(office),office,{t:"boss",text:original,at:5}).run;
  run=step(run,office,{t:"started",staffId:lead.id,sessionKey:agentSessionKey(office,lead)}).run;
  run=step(run,office,{t:"remember_send",staffId:lead.id,value:receipt}).run;
  return step(run,office,{t:"agent",staffId:lead.id,at:9,ev:{kind:"cli_session_id",cli_session_id:"qa-session"}}).run;
}

it("同じ相手への状況確認だけを1度送る。過去の依頼をそのまま再送しない",()=>{
  const recovered=reconcileRun(repairRun(working(),office)!,office,{afterRestart:true});
  expect(mayContinue(office,recovered)).toBe(true);
  const action={t:"boss" as const,continueWork:recovered.continuation,text,at:10};
  const next=step(recovered,office,action);
  expect(next.effects.filter(e=>e.t==="send").map(e=>e.text)).toEqual([BOSS_PREFIX+text]);
  expect(next.run.continuation).toBeUndefined();
  expect(step(next.run,office,action).effects).toEqual([]);
  expect(step(recovered,office,{...action,text:original}).effects).toEqual([]);
  expect(step(recovered,office,{...action,continueWork:{...receipt}}).effects).toEqual([]);
  expect(step(recovered,office,{t:"boss",text:"新しい仕事",at:11}).run.continuation).toBeUndefined();
});
it("会話番号、本人の手動送信、単独作業、設定のどれが欠けても継続しない",()=>{
  const previous=working();
  const run=reconcileRun(previous,office,{afterRestart:true});
  const person=run.staff[lead.id];
  const conditions=[{usage:{...run.usage,budgetStopped:true}}, {staff:{[lead.id]:{...person,cliSessionId:null}}},
    {staff:{[lead.id]:{...person,sessionKey:"other"}}},{continuation:undefined},{busy:true},
    {interruption:{...run.interruption!,held:1}}, {interruption:{...run.interruption!,workers:2}},
    {interruption:{...run.interruption!,approvals:1}},{pending:["次"]}];
  for (const patch of conditions) expect(mayContinue(office,{...run,...patch})).toBe(false);
  for (const change of [{autoLevel:"tools" as const},{id:"new"},{workspace:"D:/other"},
    {staff:office.staff.map(s=>({...s,manual:"別の指示"}))}])
    expect(mayContinue({...office,...change},run)).toBe(false);
  expect(reconcileRun({...previous,pending:["予定"]},office,{afterRestart:true}).continuation).toBeUndefined();
  expect(readContinuation({...receipt,config:"短い"})).toBeUndefined();
  expect(JSON.stringify(receipt)).not.toContain("応答の決まり");
  expect(continuationFor(office,{rules:"変更",model:"m"})).not.toEqual(receipt);
});
