// @vitest-environment node
import { expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { agentSessionKey, agentStamp, numberAgents } from "./agents";
import { emptyRun, reconcileRun, step } from "./engine";
import { historyDraft, providerQuote } from "./provider-quote";
import { forkConversation } from "./conversation-fork";
import { memories } from "./provider-memory";
import type { Office, OfficeRun } from "./types";
import type { Provider } from "../types";

function fixture() {
  const source = numberAgents(buildOffice({ template: OFFICE_TEMPLATES[0], name:"試験", workspace:"D:/sample", now:1 }));
  const lead = source.staff.find(s=>s.lead)!;
  const run = emptyRun(source);
  const rt = run.staff[lead.id];
  rt.cliSessionId = "first-session";
  rt.sessionKey = agentSessionKey(source,lead);
  rt.onThisPc = true;
  rt.started = true;
  run.log.push(
    { id:"a", kind:"boss", text:"最初の依頼", instruction:true, staffId:null, at:1 },
    { id:"b", kind:"lead", text:"最初の返事", staffId:lead.id, at:2 },
  );
  const other = lead.provider === "codex" ? "claude" : "codex";
  return { source, lead, run, other } as const;
}

function change(office:Office, run:OfficeRun, provider:Provider) {
  const next = numberAgents({ ...office, staff:office.staff.map(s=>s.lead ? { ...s,provider } : s) });
  return { office:next, state:reconcileRun(run,next,{ previous:office }) };
}

it("同じ会話で元の AI に戻るとき、同じ実行場所と本人の確認を維持し、抜粋は切替後だけ", () => {
  const { source,lead,run,other } = fixture();
  const { office,state } = change(source,run,other);
  const next = office.staff.find(s=>s.lead)!;
  expect(state.staff[next.id].cliSessionId).toBeNull();
  expect(state.staff[next.id].started).toBe(false);
  expect(memories(office,next,state.staff[next.id])).toHaveLength(1);
  expect(JSON.stringify(state.staff[next.id].memories)).not.toContain("最初の依頼");
  expect(historyDraft(office,state,next,lead.provider,"ja")).toBeUndefined();
  state.staff[next.id] = { ...state.staff[next.id],cliSessionId:"second",sessionKey:agentSessionKey(office,next),forgot:undefined };
  state.log.push({ id:"c",kind:"boss",text:"続きのお願い",instruction:true,at:3,staffId:null });
  const text = historyDraft(office,state,next,lead.provider,"ja");
  expect(text).toContain("続きのお願い");
  expect(text).not.toContain("最初の依頼");
  const back = change(office,JSON.parse(JSON.stringify(state)),lead.provider);
  expect(back.state.staff[lead.id]).toMatchObject({cliSessionId:"first-session",started:false,onThisPc:true});
  expect(change(back.office,back.state,other).state.staff[lead.id].cliSessionId).toBe("second");
  expect(run.staff[lead.id].started).toBe(true);
});

it("作業フォルダ、会話、担当、権限確認の印が欠けた控えを使い回さない", () => {
  const { source,lead,run,other } = fixture();
  const { office,state } = change(source,run,other);
  const active = office.staff.find(s=>s.lead)!;
  const rt = state.staff[lead.id];
  for (const candidate of [{...office,id:"another"},{...office,workspace:"D:/another"}])
    expect(memories(candidate,active,rt)).toHaveLength(0);
  expect(memories(office,{...active,id:"other"},rt)).toHaveLength(0);
  expect(memories(office,{...active,lead:false},rt)).toHaveLength(0);
  for (const data of [null,{},[null],[{...rt.memories![0],onThisPc:"false"}],[{...rt.memories![0],cliSessionId:""}]])
    expect(memories(office,active,{...rt,memories:data as typeof rt.memories})).toHaveLength(0);
});

it("枝分かれの下書きと引用から承認、添付、道具、停止した回答、秘密を外し、元のログは保つ", () => {
  const { source,lead,run,other } = fixture();
  const no = "候補に含めない";
  run.log.push(
    { id:"c", kind:"boss", staffId:null, text:no, at:3, instruction:false },
    { id:"d", kind:"boss", staffId:null, text:no, at:4, instruction:true, manualAttachment:true },
    { id:"e", kind:"lead", staffId:lead.id, text:no, at:5, workOnly:true },
    { id:"f", kind:"lead", staffId:lead.id, text:no, at:6, stopped:true },
    { id:"g", kind:"lead", staffId:lead.id, text:"パスワード="+no, at:7, agent:agentStamp(source,lead) }
  );
  const before = JSON.stringify(run);
  expect(providerQuote(source,run,lead)).toBeUndefined();
  expect(historyDraft(source,run,lead,other,"ja")).toContain("最初の依頼");
  expect(historyDraft(source,run,lead,other,"ja")).not.toContain(no);
  const fork = forkConversation(source,run,"g","next",9,"ja");
  expect(fork?.draft).toBe("");
  expect(fork?.state.log.at(-1)?.forkHistory).toBe(true);
  expect(fork?.state.staff[lead.id].memories).toBeUndefined();
  expect(JSON.stringify(run)).toBe(before);
});

it("長い会話で最初の依頼と直近を優先し、引用の区切りと上限を守る", () => {
  const { source,lead,run,other } = fixture();
  for (let i=0;i<30;i++) run.log.push({ id:"r"+i,kind:"lead",staffId:lead.id,text:"turn"+i+"\n"+"あ".repeat(1000),at:i+3 });
  const sample = historyDraft(source,run,lead,other,"en")!;
  const size = new TextEncoder().encode(JSON.stringify(sample)).length;
  expect(size).toBeLessThanOrEqual(64000);
  expect(size).toBeGreaterThan(60000);
  expect(sample).toContain("最初の依頼");
  expect(sample).toContain("turn29\n> ");
  expect(sample).toContain("turn15\n");
  expect(sample).not.toContain("turn5\n");
  expect(historyDraft(source,run,lead,null,"ja",2)).not.toContain("turn");
  expect(historyDraft(source,{...run,busy:true},lead,other,"en")).toBeUndefined();
});

it("長い引用でも最新の依頼と返事を優先し、対象外の個別指示や中断した文を出さない",()=>{
  const {source,run,lead,other}=fixture();
  lead.manual="これは試験用の担当の個別指示です";
  run.log[0].text="大きい依頼"+"あ".repeat(16000);
  run.log.push(
    {id:"c",kind:"boss",staffId:null,text:"直近の依頼"+"え".repeat(6000),instruction:true,at:3},
    {id:"d",kind:"lead",staffId:lead.id,text:"直近の結果"+"\\\"".repeat(8000),at:4},
    {id:"e",kind:"lead",staffId:lead.id,text:"途中で停止",at:5,stopped:true},
    {id:"f",kind:"lead",staffId:lead.id,text:lead.manual,at:6},
  );
  const sample=historyDraft(source,run,lead,other,"ja")!;
  expect(sample).toContain("直近の依頼");
  expect(sample).toContain(run.log[3].text);
  expect(sample).not.toContain("大きい依頼");
  expect(sample).not.toContain("途中で停止");
  expect(sample).not.toContain(lead.manual);
  expect(new TextEncoder().encode(JSON.stringify(sample)).length).toBeLessThanOrEqual(64000);
});

it("分担先でも同じ範囲を確認でき、ほかの担当の会話や委任の詳細を混ぜない",()=>{
  const {source,run}=fixture();
  const member=source.staff.find(s=>!s.lead)!;
  const other=member.provider==="codex"?"claude":"codex";
  run.threads={[member.id]:Array.from({length:16},(_,i)=>({
    id:"m"+i,role:i%2?"out" as const:"direct" as const,text:"本人の文"+i+"\n"+"あ".repeat(1000),at:i+3,
  }))};
  const sample=historyDraft(source,run,member,other,"ja")!;
  expect(sample).toContain("本人の文0\n");
  expect(sample).toContain("本人の文15\n");
  expect(sample).not.toContain("最初の依頼");
  expect(sample.length).toBeGreaterThan(16_000);
});

it("同じCodexに戻すときは最後の入力と返答の使用量で選ぶ。累計や別の接続の数字を使わない",()=>{
  const {source,lead,run}=fixture();
  lead.provider="codex";
  const rt=run.staff[lead.id];
  rt.sessionKey=agentSessionKey(source,lead);
  rt.status="working";
  rt.draft="結果";
  run.busy=true;
  const usage={input_tokens:450000,output_tokens:2000,context_tokens:108500,context_limit:128000};
  const complete=step(run,source,{t:"agent",staffId:lead.id,at:6,ev:{kind:"result",subtype:"success",usage}}).run;
  expect(complete.usage.inputTokens).toBe(450000);
  const {office,state}=change(source,complete,"claude");
  const next=office.staff.find(s=>s.lead)!;
  for(let i=0;i<14;i++) state.log.push({id:"reply"+i,kind:"lead",staffId:lead.id,text:"やり取り"+i+"\n"+"あ".repeat(800),at:i+10});
  const short=historyDraft(office,state,next,"codex","ja")!;
  expect(short).toContain("やり取り13");
  expect(new TextEncoder().encode(JSON.stringify(short)).length).toBeLessThanOrEqual(3500);
  const alternate=historyDraft(office,state,next,"pi","ja")!;
  expect(alternate).toContain("やり取り0");
  expect(alternate).not.toContain("108500");
});

it("同じ AI の接続先を往復しても各設定の会話番号だけを復元する",()=>{
  const { source, lead, run }=fixture();
  const profiles=["a".repeat(64),"b".repeat(64)];
  let office=source, state=run;
  const pick=(cliProfile?:string)=>{
    const next={...office,staff:office.staff.map(s=>s.id===lead.id ? {...s,cliProfile} : s)};
    state=reconcileRun(JSON.parse(JSON.stringify(state)),next,{previous:office});
    office=next;
    return state.staff[lead.id];
  };
  for (const [i,id] of profiles.entries()){
    const rt=pick(id);
    expect(rt.cliSessionId).toBeNull();
    expect(rt.started).toBe(false);
    rt.cliSessionId="own-"+i;
    rt.sessionKey=agentSessionKey(office,office.staff.find(s=>s.id===lead.id)!);
    rt.forgot=undefined;
  }
  expect(pick(profiles[0]).cliSessionId).toBe("own-0");
  expect(pick().cliSessionId).toBe("first-session");
  expect(pick(profiles[1]).cliSessionId).toBe("own-1");
  expect(state.log).toEqual(run.log);
});
