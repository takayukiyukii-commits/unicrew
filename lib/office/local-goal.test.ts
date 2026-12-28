// @vitest-environment node
import { describe,expect,it } from "vitest";
import { emptyRun, step } from "./engine";
import { goalCommand, goalSignal, readGoal, startGoal, type GoalAction } from "./local-goal";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { totalTokens } from "./token-budget";
import type { OfficeInput,OfficeRun } from "./types";

const change:GoalAction={action:"set",objective:"見積りを計算。元の数字と照らす。",budget:25000};
function setup() {
  const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"試験",workspace:"D:/fixture",now:1});
  office.autoLevel="ask";
  const lead=office.staff.find(s=>s.lead)!;
  lead.provider="codex";
  office.staff=[lead];
  let run:OfficeRun=emptyRun(office),at=10;
  const input=(value:OfficeInput)=>{
    const r=step(run,office,value);
    run=r.run;
    return r;
  };
  const action=(value:GoalAction=change)=>input({t:"goal",change:value,at:at++});
  const end=(text:string,used=117)=>{
    input({t:"agent",staffId:lead.id,at:at++,ev:{kind:"assistant_text",text}});
    return input({t:"agent",staffId:lead.id,at:at++,ev:{kind:"result",subtype:"success",
      ...(used>0 && {usage:{input_tokens:used-5,output_tokens:5}})}});
  };
  return {office,lead,input,action,end,get:()=>run};
}
const done="31 + 11 = 42。表の42と一致。\n[[完了]]";
const more="二つの金額を照合した。次に消費税を確認する。\n[[目標続行]]";

describe("会話の中の目標",()=>{
  it("操作を本文と区別する",()=>{
    expect(["","edit"," pause","resume ","clear","数字を照合"].map(goalCommand))
      .toEqual(["show","show","pause","resume","clear","set"]);
    for(const text of ["[[完了]]","> [[完了]]","例\n~~~\n[[完了]]","例\n[[完了]]\n別の文",more+"\n[[完了]]"])
      expect(goalSignal(text)).toBeUndefined();
  });
  it("確かめた内容を残し、次に進む合図だけで続行。RUNnerへは送らない",()=>{
    const s=setup(), first=s.action();
    expect(first.effects[0]).toMatchObject({t:"send",text:expect.stringContaining(change.objective)});
    const r=s.end(more);
    expect(r.effects.filter(e=>e.t==="send")).toHaveLength(1);
    expect(r.run.localGoal).toMatchObject({status:"active",checks:1});
    expect(r.run.log.at(-1)?.text).not.toContain("[[目標続行]]");
    const end=s.end(done);
    expect(end.run.localGoal).toMatchObject({status:"complete",checks:2});
    expect(end.run.log.find(m=>m.id===end.run.localGoal!.lastCheck)?.text).toContain("42");
    expect(totalTokens(end.run.localGoal!)).toBe(234);
    expect(end.effects.some(e=>e.t==="runner_done" || e.t==="send")).toBe(false);
    expect(end.run.busy).toBe(false);
    expect(s.action({action:"resume",goal:end.run.localGoal!}).effects).toEqual([]);
    const later=s.input({t:"boss",text:"別の依頼",at:100});
    expect(later.run.usage.forGoal).toBeUndefined();
    expect(s.end(done).effects.some(e=>e.t==="runner_done")).toBe(true);
  });
  it("同じ目標の再開では、届いたか分からない答えを閉じない。新しい目標では閉じる",()=>{
    const s=setup();
    s.action();s.end(more);
    const paused=s.input({t:"stop",at:40}).run;
    const goal=paused.localGoal!;
    expect(goal.status).toBe("paused");
    const ask={id:"q-1",route:"job" as const,rev:paused.jobRev ?? 0,kind:"question" as const,staffId:s.lead.id,text:"期限は？",at:41,state:"unknown" as const};
    const withAsk:OfficeRun={...paused,asks:[ask]};
    const resumed=step(withAsk,s.office,{t:"goal",change:{action:"resume",goal},at:42}).run;
    expect(resumed.asks?.find(a=>a.id==="q-1")?.ended).toBeUndefined();
    const fresh=step({...withAsk,localGoal:undefined},s.office,{t:"goal",change,at:42}).run;
    expect(fresh.asks?.find(a=>a.id==="q-1")?.ended).toBe(true);
  });
  it("一時停止と再開で残量を引き継ぎ、越えた返事では続行も完了もしない",()=>{
    const s=setup();
    s.action();s.end(more,19000);
    const paused=s.input({t:"stop",at:40}).run.localGoal!;
    expect(paused.status).toBe("paused");
    expect(totalTokens(paused)).toBe(19000);
    expect(s.action({action:"resume",goal:{...paused}}).effects).toEqual([]);
    expect(s.action({action:"resume",goal:paused}).effects[0]?.t).toBe("send");
    const result=s.end(more,6000);
    expect(result.effects.some(e=>e.t==="send"||e.t==="runner_done")).toBe(false);
    expect(result.run.usage.budgetStopped).toBe(true);
    expect(result.run.localGoal?.status).toBe("budget_limited");
    expect(s.action({action:"resume",goal:result.run.localGoal!}).effects).toEqual([]);
    const cleared=s.action({action:"clear",goal:result.run.localGoal!});
    expect(cleared.run.localGoal).toBeUndefined();
    expect(cleared.run.log[0]).toEqual(result.run.log[0]);
  });
  it("別の仕事と競合する、許可が変わる、または目標の途中からは始めない",()=>{
    const s=setup();
    expect(startGoal(s.office,s.get(),change,10000)).toBeUndefined();
    for (const objective of [" ","/goal next","A".repeat(4001),"password: sample"])
      expect(s.action({...change,objective}).effects).toEqual([]);
    s.action();
    expect(s.action().effects).toEqual([]);
    expect(s.action({action:"clear",goal:s.get().localGoal!}).run.busy).toBe(true);
    s.office.workspace="D:/different";
    expect(s.end(more).effects.some(e=>e.t==="send")).toBe(false);
    expect(s.action({action:"resume",goal:s.get().localGoal!}).effects).toEqual([]);
  });
  it("使用量不明、根拠なし、質問、失敗や上限到達では続けない",()=>{
    for(const [text,n] of [[more,0],["[[完了]]",200],["[[質問]]どれですか[[/質問]]",500],[done,26000]] as const) {
      const s=setup();
      s.action();
      const r=s.end(text,n);
      expect(r.effects.some(e=>e.t==="send"||e.t==="runner_done")).toBe(false);
      expect(r.run.localGoal?.status).not.toBe("complete");
    }
    const s=setup();
    s.action();
    s.input({t:"start_failed",staffId:s.lead.id,message:"bad",at:300});
    expect(s.get().localGoal?.status).toBe("blocked");
  });
  it("途中で終了した場合は自動送信せず、読めない残量を使わない",()=>{
    const s=setup();s.action();
    const g=s.get().localGoal;
    expect(readGoal(g)?.status).toBe("paused");
    for(const v of [{inputTokens:-1},{checks:0.5},{target:"bad"},{status:"wrong"},{activeMs:NaN},{budget:0}])
      expect(readGoal({...g,...v})).toBeUndefined();
    expect(readGoal({...g,inputTokens:26000})?.status).toBe("budget_limited");
  });
  it("操作を断った後に届いた使用量も残し、再開で残量が増えない",()=>{
    const s=setup();
    s.action();
    const ask=s.input({t:"agent",staffId:s.lead.id,at:11,ev:{kind:"permission_request",
      request_id:"r1",tool_name:"Bash",input:{command:"node --version"}}}).run.permissions[0];
    s.input({t:"permission",askId:ask.id,allow:false,at:12});
    const result=s.end(more,9000);
    expect(result.effects.some(e=>e.t==="send" || e.t==="runner_done")).toBe(false);
    expect(result.run.localGoal?.status).toBe("blocked");
    expect(totalTokens(result.run.localGoal!)).toBe(9000);
    expect(totalTokens(s.action({action:"resume",goal:result.run.localGoal!}).run.usage)).toBe(9000);
  });
  it("送信途中の使用量で上限に達したら、その時点で停止する",()=>{
    const s=setup();s.action();
    const r=s.input({t:"agent",staffId:s.lead.id,at:19,ev:{kind:"usage_delta",input_tokens:24000,output_tokens:1000}});
    expect(r.effects.some(e=>e.t==="stop")).toBe(true);
    expect(r.run.localGoal?.status).toBe("budget_limited");
    expect(s.end(done).effects).toHaveLength(0);
    expect(s.get().localGoal?.status).toBe("budget_limited");
  });
  it("利用者からの追加の依頼を、目標の自動続行より優先する",()=>{
    const s=setup();s.action();
    s.input({t:"boss",text:"ここで止まって報告だけ",at:14});
    const r=s.end(more);
    expect(r.run.localGoal?.status).toBe("blocked");
    expect(r.effects.filter(e=>e.t==="send").map(e=>e.text)).toEqual(["【利用者から】\nここで止まって報告だけ"]);
    expect(s.end(done).effects.some(e=>e.t==="runner_done")).toBe(false);
  });
  it("続行だけを繰り返しても8回で止まる",()=>{
    const s=setup();s.action();
    for(let index=1;index<=8;index++) {
      const r=s.end(more);
      expect(r.run.busy).toBe(index<8);
      expect(r.run.localGoal?.checks).toBe(index);
    }
    expect(s.get().localGoal?.status).toBe("blocked");
  });
});
