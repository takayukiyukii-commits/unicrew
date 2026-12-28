// @vitest-environment node
import { expect, it } from "vitest";
import { emptyRun, reconcileRun, step } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { repairRun } from "./store";
import { canSeparate, working } from "./projects";
import { isStaffIdle } from "./runner";
import { currentTasks, hasProviderWork, needsProviderResult, type ProviderTask } from "./provider-tasks";
import type { OfficeAgentEvent, OfficeInput } from "./types";

const command: ProviderTask = { id:"b101", run:"current", command:true, ambient:false };
function active(member=false) {
  const office = buildOffice({ template:OFFICE_TEMPLATES.find(t=>t.id==="site")!, name:"試験", workspace:"D:/work", now:1 });
  const staff = office.staff.find(s=>!!s.lead !== member)!;
  staff.provider = "claude";
  let run = emptyRun(office);
  const act = (input:OfficeInput)=>{
    const result=step(run,office,input,"ja");
    run=result.run;
    return result;
  };
  const event = (ev:OfficeAgentEvent,at=3)=>act({t:"agent",staffId:staff.id,ev,at});
  act(member ? {t:"direct",staffId:staff.id,text:"初回",at:1} : {t:"boss",text:"初回",at:1});
  act({t:"started",staffId:staff.id});
  event({kind:"provider_tasks",tasks:[command]});
  return {office,staff,act,event,get:()=>run};
}

const reply:OfficeAgentEvent={kind:"result",subtype:"success",usage:{input_tokens:5,output_tokens:2}};

it.each([true,false])("最初の返事で完了・待ち行列・取りまとめを進めず、二度の返事を数える（担当 %s）",member=>{
  const {staff,act,event,get}=active(member);
  expect(get().staff[staff.id].status).toBe("working");
  event({kind:"assistant_text",text:"途中です。[[完了]]"});
  if(!member)act({t:"boss",text:"次の指示",at:5});
  const first=event(reply,6);
  expect(first.effects).toEqual([]);
  expect(first.run.busy).toBe(true);
  expect(first.run.usage).toMatchObject({inputTokens:5,outputTokens:2});
  expect(isStaffIdle(first.run,staff.id)).toBe(false);
  expect(canSeparate(first.run)).toBe(false);
  expect(member ? first.run.awaiting : first.run.pending).toHaveLength(1);
  expect(member ? first.run.threads?.[staff.id].some(t=>t.text.includes("途中")) :
    first.run.log.some(t=>t.text.includes("途中"))).toBe(true);
  const empty=event({kind:"provider_tasks",tasks:[]},180000);
  expect(empty.effects).toEqual([]);
  expect(empty.run.busy).toBe(true);
  event({kind:"assistant_text",text:"終わりました。"},181000);
  const end=event(reply,182000);
  expect(end.effects.filter(e=>e.t==="send")).toHaveLength(1);
  expect(end.run.usage).toMatchObject({inputTokens:10,outputTokens:4});
  expect(end.run.staff[staff.id].providerTasks).toBeUndefined();
  expect(end.run.awaiting).toHaveLength(0);
  expect(end.run.pending ?? []).toHaveLength(0);
});

it("同じ処理の実行中だけ印が残る。見えない監視は手作業が必要と分かった時だけ数える",()=>{
  const background={...command,ambient:true};
  const {get,staff}=active();
  const rt=get().staff[staff.id];
  const state={...rt,providerTasks:[background]};
  expect(hasProviderWork(state)).toBe(false);
  const live=currentTasks([{...background,wait:"user"}],[background]);
  expect(needsProviderResult({...rt,providerTasks:live})).toBe(true);
  const restarted=currentTasks(live,[{...background,run:"different"}]);
  expect(hasProviderWork({...rt,providerTasks:restarted})).toBe(false);
  expect(currentTasks(live,[])).toBeUndefined();
  const released={...rt,status:"idle" as const,providerTasks:[{...command,wait:"released" as const}]};
  expect(needsProviderResult(released)).toBe(false);
  const run={...get(),busy:false,staff:{[staff.id]:released}};
  expect(working(run)).toBe(true);
  expect(canSeparate(run)).toBe(false);
  expect(isStaffIdle(run,staff.id)).toBe(false);
});

it("停止した後の通知を受け付けず、会話を開き直しても外の処理の番号を復元しない",()=>{
  const {act,office,get,event,staff}=active();
  expect(repairRun(get(),office)?.staff[staff.id].providerTasks).toBeUndefined();
  expect(reconcileRun(get(),office,{afterRestart:true}).staff[staff.id].providerTasks).toBeUndefined();
  const stop=act({t:"stop",at:30});
  expect(stop.effects).toContainEqual({t:"stop",staffId:staff.id});
  event({kind:"provider_tasks",tasks:[command]},35);
  expect(get().staff[staff.id].providerTasks).toBeUndefined();
  expect(get().busy).toBe(false);
});

it("接続が切れた後は完了や継続にせず、状況を残して待ちを解除する",()=>{
  const {get,event,staff}=active();
  event(reply);
  event({kind:"error",message:"BACKGROUND_DISCONNECTED"},70);
  expect(get().busy).toBe(false);
  expect(get().staff[staff.id].providerTasks).toBeUndefined();
  expect(get().log.some(m=>m.text.includes("接続が切れ"))).toBe(true);
  expect(get().log.some(m=>m.text.includes("BACKGROUND_DISCONNECTED"))).toBe(false);
});
