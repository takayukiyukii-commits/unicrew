import { beforeEach,afterEach,expect,it,vi } from "vitest";
import { emptyRun } from "./engine";
import { buildOffice,OFFICE_TEMPLATES } from "./templates";
import { loadOffices,saveOffices } from "./store";
import { registerBossReceiver } from "./boss-bus";
import { assignSignal,bindingOf,disableSignal,listSignals,optionsFor,receiveSignal,signalStamp } from "./remote-signal";
import { saveRoutines,loadRoutines,type Routine } from "../routines";
import { targetOf } from "../routine-target";
import type { OwnerContext } from "./owner-view";

const mock=vi.hoisted(()=>({
  windows:["one"],action:vi.fn(),context:undefined as OwnerContext|undefined,
  status:{open:false,busy:"",share:false,profile:{phase:"paired",host:"pc",limits:{outside:true,remote:"control"},
    hooks:[{id:crypto.randomUUID(),waiting:1,bound:false,changed:false,expires:new Date(Date.now()+86400000).toISOString()}]}},
}));
vi.mock("./owner-link",()=>({ownerContext:()=>mock.context,ownerStatus:()=>mock.status,signalAction:mock.action}));
vi.mock("../routine-delivery",()=>({withRoutineTurn:async (fn:(ids:string[])=>unknown)=>fn(mock.windows)}));
const id=mock.status.profile.hooks[0].id;
beforeEach(()=>{
  localStorage.clear();
  mock.action.mockReset().mockResolvedValue(true);
  mock.windows=["one"];
  Object.assign(mock.status,{open:false,share:false,busy:""});
  mock.status.profile.host="pc";
  mock.status.profile.limits={outside:true,remote:"control"};
  Object.assign(mock.status.profile.hooks[0],{bound:false,changed:false,waiting:1});
});
let off:(()=>void)|undefined;
afterEach(()=>{off?.();localStorage.clear()});

async function ready(){
  const raw={...buildOffice({template:OFFICE_TEMPLATES[0],name:"担当",workspace:"D:/sample",now:10}),id:"one",autoLevel:"ask" as const};
  raw.staff[0].manual="役割の秘密";
  expect(saveOffices([raw])).toBe(true);
  const office=loadOffices()[0];
  const job:Routine={target:targetOf(office)!,enabled:true,id:"qa",prompt:"確認済みの集計だけ",label:"毎日の確認",
    schedule:{type:"daily",hour:12,minute:0,lastFiredDay:"2026-12-15"},createdAt:1};
  expect(saveRoutines([job])).toBe(true);
  const run=emptyRun(office);
  mock.context={office,run,available:true,dispatch:()=>false};
  const posts:string[]=[];
  off=registerBossReceiver((text,target,gate)=>{
    if(target?.id!=="one"||!gate||gate("one")!=="ready")return "differentTarget";
    posts.push(text);
    return "accepted";
  });
  const stamp=optionsFor(office)[0]?.stamp;
  expect(stamp).toMatch(/^[a-f0-9]{64}$/);
  await assignSignal(id,stamp);
  mock.status.profile.hooks[0].bound=true;
  return {office,job,run,posts,stamp};
}

it("同じ割り当ての合図だけ受け取る。通常の予定を消化せず、依頼・個別の指示は送らない",async()=>{
  const {posts,job}=await ready();
  const pending=Promise.all([receiveSignal(),receiveSignal()]);
  expect(await pending).toContain("sent");
  expect(mock.action.mock.calls.map(c=>c[0])).toEqual(["bind","take"]);
  expect(posts).toEqual([job.prompt]);
  expect(loadRoutines()[0].schedule.lastFiredDay).toBe("2026-12-15");
  const saved=JSON.stringify([bindingOf(id),mock.action.mock.calls]);
  for(const raw of [job.prompt,"役割の秘密","D:/sample",job.label])expect(saved).not.toContain(raw);
});
it.each(["時刻","指示","担当","保留","別窓","共有","見るだけ","外部禁止","版","確認中","停止","作業中","別の会話"])("%s の変更中は受け取らない",async kind=>{
  const {job,office,run,posts}=await ready();
  if(kind==="指示")saveRoutines([{...job,prompt:"ほかの依頼"}]);
  if(kind==="時刻")saveRoutines([{...job,schedule:{...job.schedule,hour:21}}]);
  if(kind==="担当")office.staff[0].manual="変更";
  if(kind==="保留")saveRoutines([{...job,enabled:false}]);
  if(kind==="別窓")mock.windows.push("one");
  if(kind==="共有")mock.status.share=true;
  if(kind==="見るだけ")mock.status.profile.limits.remote="view";
  if(kind==="外部禁止")mock.status.profile.limits.outside=false;
  if(kind==="版")mock.status.profile.hooks[0].changed=true;
  if(kind==="確認中")mock.status.open=true;
  if(kind==="停止")await disableSignal(id);
  if(kind==="作業中")run.busy=true;
  if(kind==="別の会話")office.id="another";
  await receiveSignal();
  expect(posts).toEqual([]);
  expect(mock.action.mock.calls.some(c=>c[0]==="take")).toBe(false);
});
it.each(["受領不明","二重窓","設定変更","接続変更","解除"])("合図の取得中に%s があれば止めて勝手には再送しない",async kind=>{
  const {posts,office}=await ready();
  mock.action.mockImplementationOnce(async()=>{
    if(kind==="受領不明")throw new Error("unknown");
    if(kind==="二重窓")mock.windows.push("one");
    if(kind==="設定変更")office.autoLevel="tools";
    if(kind==="接続変更")mock.status.profile.host="changed";
    if(kind==="解除")await disableSignal(id);
    return true
  });
  if(kind==="受領不明")await expect(receiveSignal()).rejects.toThrow("unknown");
  else expect(await receiveSignal()).toBe("paused");
  expect(bindingOf(id)?.active).not.toBe(true);
  await receiveSignal();
  expect(posts).toEqual([]);
});
it("未着なら合図は次回まで有効。期限切れ、不正な件数・番号は使わない",async()=>{
  const {office,job,posts,stamp}=await ready();
  mock.action.mockResolvedValueOnce(false);
  await receiveSignal();
  expect(posts.length).toBe(0);
  expect(bindingOf(id)?.active).toBe(true);
  expect(signalStamp(office,{...job,schedule:{...job.schedule,lastFiredDay:"2026-12-17"}})).toBe(stamp);
  const h=mock.status.profile.hooks[0];
  expect(listSignals([{...h,waiting:9},{...h,id:"??"},{...h,expires:"2021-10-01"}])).toEqual([]);
  await receiveSignal();
  expect(posts.length).toBe(1);
});
