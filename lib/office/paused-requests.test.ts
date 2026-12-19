import { expect,it } from "vitest";
import { buildOffice,OFFICE_TEMPLATES } from "./templates";
import { BOSS_PREFIX,canTakeInstruction,emptyRun,reconcileRun,step } from "./engine";
import { __resetStoreForTest, loadRun, repairRun, savedConversation, saveRun } from "./store";
import { mayResumeRequest,queueLimit,readPaused } from "./paused-requests";

const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"試験",workspace:"D:/work",now:1});
const boss=(run:ReturnType<typeof emptyRun>,text:string,at=2)=>step(run,office,{t:"boss",text,at});
function working() {
  const first=boss(emptyRun(office),"今の仕事");
  const next=boss(first.run,"次の文",3);
  return boss(next.run,"先に渡す文",4).run;
}
it("0.10.0で別の会話文を書いても保留した文を再表示する。破棄と書き換えを尊重する",()=>{
  __resetStoreForTest();
  localStorage.clear();
  loadRun(office);
  const stopped=step(working(),office,{t:"stop",at:5}).run;
  expect(saveRun(stopped)).toBe(true);
  const old=JSON.parse(savedConversation(office)!);
  // 0.10.0は会話自体の未知の項目を残さず、発言ごとの項目を受け継ぐ。
  delete old.pausedRequests;
  old.log.push({kind:"boss",staffId:null,id:"reply",text:"古い版での指示",at:7});
  const again=repairRun(old,office)!;
  expect(again.pausedRequests).toEqual(stopped.pausedRequests);
  expect(again.log.slice(0,-1)).toEqual(stopped.log);
  expect(JSON.stringify(old).split("先に渡す文")).toHaveLength(3);
  const edited=structuredClone(old);
  edited.log.find((v:{text:string})=>v.text==="先に渡す文").text="変更後の指示";
  expect(repairRun(edited,office)?.pausedRequests).toEqual(stopped.pausedRequests!.slice(0,1));
  const removed=step(again,office,{t:"discard_request",item:again.pausedRequests![1],at:8}).run;
  expect(saveRun(removed)).toBe(true);
  const older=JSON.parse(savedConversation(office)!);
  delete older.pausedRequests;
  expect(repairRun(older,office)?.pausedRequests).toEqual(removed.pausedRequests);
  expect(repairRun({...old,pausedRequests:[]},office)?.pausedRequests).toBeUndefined();
});
it("待っている間に直した・並べ替えた・同じ文が並ぶ依頼も、0.10.0で開いた後に順番どおり戻す",()=>{
  __resetStoreForTest();
  localStorage.clear();
  loadRun(office);
  let run=boss(working(),"同じ文",5).run;
  run=boss(run,"同じ文",6).run;
  const revise=(index:number,change:"edit"|"up"|"remove",text?:string)=>{
    run=step(run,office,{t:"revise_queue",queue:run.pending!,index,change,text,at:7}).run;
  };
  revise(1,"up");
  revise(1,"edit","直した後の文");
  revise(3,"up");
  revise(2,"edit","もう1件の直した文");
  const stopped=step(run,office,{t:"stop",at:8}).run;
  expect(stopped.pausedRequests?.map(r=>r.text)).toEqual(["先に渡す文","直した後の文","もう1件の直した文","同じ文"]);
  const through=(value:typeof run)=>{
    expect(saveRun(value)).toBe(true);
    const old=JSON.parse(savedConversation(office)!);
    delete old.pausedRequests;
    old.log.push({kind:"boss",staffId:null,id:"later",text:"古い版での指示",at:9});
    return repairRun(old,office)!;
  };
  const again=through(stopped);
  expect(again.pausedRequests).toEqual(stopped.pausedRequests);
  expect(again.log.slice(0,-1)).toEqual(stopped.log);
  const removed=step(again,office,{t:"discard_request",item:again.pausedRequests![1],at:10}).run;
  expect(through(removed).pausedRequests?.map(r=>r.text)).toEqual(["先に渡す文","もう1件の直した文","同じ文"]);
  expect(JSON.stringify(through(removed).log)).not.toContain("heldRequests");
});
it("手で停止後も文を残す。別の指示や同期には混ぜず、本人が指定した1件だけを1回渡す",()=>{
  const stopped=step(working(),office,{t:"stop",at:5}).run;
  expect(stopped.pending).toEqual([]);
  expect(stopped.pausedRequests?.map(r=>r.text)).toEqual(["次の文","先に渡す文"]);
  const one=stopped.pausedRequests![1];
  const first=boss(stopped,"別の依頼");
  expect(first.effects.find(e=>e.t==="send")?.text).toBe(BOSS_PREFIX+"別の依頼");
  expect(step(stopped,office,{t:"sync",at:5}).effects.filter(e=>e.t==="send")).toHaveLength(0);
  const input={t:"boss" as const,text:one.text,resume:one,at:6};
  const next=step(stopped,office,input);
  expect(next.effects.filter(e=>e.t==="send").map(e=>e.text)).toEqual([BOSS_PREFIX+one.text]);
  expect(next.run.pausedRequests?.map(v=>v.text)).toEqual(["次の文"]);
  expect(step(next.run,office,input).effects).toEqual([]);
  const discard=step(stopped,office,{t:"discard_request",item:one,at:6});
  expect(discard.effects).toEqual([]);
  expect(discard.run.pausedRequests?.map(v=>v.text)).toEqual(["次の文"]);
  expect(step(discard.run,office,input).effects).toEqual([]);
});
it("再読込や使用量で止まっても勝手に再開しない。宛先、指示、権限の変更を検出する",()=>{
  const ready=reconcileRun(working(),office,{afterRestart:true});
  const restored=repairRun(JSON.parse(JSON.stringify(ready)),office)!;
  const item=restored.pausedRequests![0];
  expect(mayResumeRequest(office,restored,item)).toBe(true);
  const stale=ready.pausedRequests![0];
  expect(mayResumeRequest(office,restored,stale)).toBe(false);
  for(const changed of [{...office,workspace:"D:/other"},{...office,autoLevel:"full" as const},
    {...office,staff:office.staff.map(s=>({...s,manual:"個別の変更"}))}]) {
    expect(mayResumeRequest(changed,restored,item)).toBe(false);
    expect(step(restored,changed,{t:"boss",text:item.text,resume:item,at:20}).effects).toEqual([]);
  }
  expect(JSON.stringify(item)).not.toContain("D:/");
  const budget=step(working(),office,{t:"stop",budget:true,at:5});
  expect(budget.run.pausedRequests).toHaveLength(2);
  expect(budget.effects.some(e=>e.t==="send")).toBe(false);
});
it("自動送信の列と保留を合わせて上限を守り、質問や鍵付きの文を通常の指示として再送しない",()=>{
  let run=boss(emptyRun(office),"作業").run;
  for(let n=0;n<queueLimit;n++)run=boss(run,"依頼"+n,n+3).run;
  const paused=step(run,office,{t:"stop",at:50}).run;
  expect(paused.pausedRequests).toHaveLength(queueLimit);
  expect(canTakeInstruction(boss(paused,"もう一度").run,office)).toBe(false);
  const sample=paused.pausedRequests![0];
  expect(readPaused([{...sample,text:"secret: QA_TEST"},{...sample,text:"\u200b不可"},null,{...sample,target:"bad"}])).toBeUndefined();
  const old=step({...emptyRun(office),pending:["相談箱の問い合わせ",BOSS_PREFIX+"パスワード: QA_TEST"]},office,{t:"stop",at:9});
  expect(old.run.pausedRequests).toBeUndefined();
});
