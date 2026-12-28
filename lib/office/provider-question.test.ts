// @vitest-environment node
import {it,expect} from "vitest";
import {emptyRun,step} from "./engine";
import {providerQuestions,canAnswerProvider} from "./provider-question";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import type { Office, OfficeInput } from "./types";

const q={header:"色",question:"好きな色は？",options:[{label:"白",description:"明るい"},{label:"青",preview:"見本"}],multiSelect:true};
const input={questions:[q]};
function session(autoLevel:Office["autoLevel"]="ask") {
  const office:Office={...buildOffice({template:OFFICE_TEMPLATES[0],name:"試験用",workspace:"D:/fixture",now:10}),autoLevel};
  const who=office.staff.find(s=>s.lead)!;
  who.provider="claude";
  let run=emptyRun(office);
  function act(event:OfficeInput) {
    const result=step(run,office,event,"ja");
    run=result.run;
    return result;
  }
  act({t:"boss",text:"意向を聞いて",at:20});
  function request(value:Record<string,unknown>=input) {
    return act({t:"agent",staffId:who.id,at:30,ev:{kind:"permission_request",request_id:"qr.01",tool_name:"AskUserQuestion",input:value}});
  }
  return {act,office,request,who};
}

it.each(["ask","tools","full"] as const)("質問は操作の許可や自動応答と混ぜない %s",level=>{
  const {act,office,request,who}=session(level);
  const {effects,run}=request();
  expect(effects).not.toContainEqual(expect.objectContaining({t:"permission"}));
  const notify=effects.find(e=>e.t==="attention");
  expect(notify?.ask?.actions.map(x=>x.id)).toEqual(["open"]);
  expect(JSON.stringify(notify)).not.toContain("好きな色");
  const askId=run.permissions[0].id;
  expect(act({t:"permission",askId,allow:true,at:40}).run.permissions).toHaveLength(1);
  office.autoLevel="full";
  expect(act({t:"auto",at:50}).run.staff[who.id].status).toBe("waiting");
  expect(act({t:"provider_answer",askId,picks:[{selected:[3]}],at:51}).run.permissions).toHaveLength(1);
  const picks=[{selected:[0,1]}];
  const sent=act({t:"provider_answer",askId,picks,at:60});
  expect(sent.run.permissions).toHaveLength(0);
  expect(sent.run.staff[who.id].status).toBe("working");
  expect(sent.effects).toContainEqual({t:"permission",staffId:who.id,requestId:"qr.01",allow:false,picks});
  expect(act({t:"provider_answer",askId,picks,at:61}).effects).toEqual([]);
});

it("見送るときは一度だけ断る",()=>{
  const {request,act,who}=session();
  const askId=request().run.permissions[0].id;
  expect(act({t:"provider_answer",askId,picks:null,at:50}).effects)
    .toContainEqual({t:"permission",staffId:who.id,requestId:"qr.01",allow:false});
});

it("秘密・重複・表示に収まらない質問を通さない",()=>{
  for(const item of [{...q,isSecret:true},{...q,question:"a".repeat(1201)},{...q,options:[q.options[0],q.options[0]]},
      {...q,header:"a\u200bb"},{...q,question:"password=demo"}]){
    expect(providerQuestions({questions:[item]},"claude")).toBeNull();
  }
  expect(providerQuestions({questions:[q,q]},"claude")).toBeNull();
  const {request}=session("full");
  const {effects,run}=request({questions:[{...q,isSecret:true}]});
  expect(run.permissions).toHaveLength(0);
  expect(effects).toContainEqual(expect.objectContaining({t:"permission",allow:false}));
});

it("Codex は質問ごとの自由回答の可否を守り、鍵らしい文字列を拒む",()=>{
  const choices=providerQuestions({questions:[{...q,id:"q"}]},"codex")!;
  expect(choices[0]).toMatchObject({write:false,multiple:false});
  for(const p of [{selected:[]},{selected:[0,1]},{selected:[0,0]},{selected:[],text:"緑"}])
    expect(canAnswerProvider(choices,[p])).toBe(false);
  const custom=providerQuestions({questions:[{...q,id:"q",isOther:true}]},"codex")!;
  expect(canAnswerProvider(custom,[{selected:[],text:"緑"}])).toBe(true);
  expect(canAnswerProvider(custom,[{selected:[],text:"token=demo"}])).toBe(false);
  expect(canAnswerProvider(custom,[{selected:[1],text:"緑"}])).toBe(false);
});

it("Pi では提示された選択肢を一つだけ選び、自由記述や秘密を求められても返さない", () => {
  const prompt = { ...q, id:"choice", multiSelect:false };
  const list = providerQuestions({questions:[prompt]},"pi")!;
  expect(list[0]).toMatchObject({multiple:false,write:false});
  expect(canAnswerProvider(list,[{selected:[0]}])).toBe(true);
  expect(canAnswerProvider(list,[{selected:[0,1]}])).toBe(false);
  for (const other of [{isSecret:true},{isOther:true},{options:[]}]) {
    expect(providerQuestions({questions:[{...prompt,...other}]},"pi")).toBeNull();
  }
});

it.each(["ask","tools","full"] as const)("Pi の書き込みの確認には本人が回答する %s", level => {
  const { who, act } = session(level);
  who.provider="pi";
  const { run,effects }=act({t:"agent",staffId:who.id,at:31,ev:{kind:"permission_request",
    request_id:"pi-test",tool_name:"Write",input:{file_path:"note.txt",content:"QA"}}});
  expect(run.permissions).toHaveLength(1);
  expect(effects.some(e=>e.t==="permission")).toBe(false);
});

it("Muse から届いた選択数の下限・上限を守り、余分な自由記述は送らない",()=>{
  const prompt={...q,id:"q1",min:2,max:2};
  const questions=providerQuestions({questions:[prompt]},"muse")!;
  expect(questions[0]).toMatchObject({min:2,max:2,write:false,multiple:true});
  for(const answer of [{selected:[1]},{selected:[1,1]},{selected:[0],text:"a"}]){
    expect(canAnswerProvider(questions,[answer])).toBe(false);
  }
  expect(canAnswerProvider(questions,[{selected:[0,1]}])).toBe(true);
  expect(providerQuestions({questions:[{...prompt,max:3}]},"muse")).toBeNull();
});

it("MCPのその場の操作確認に自由入力や常時許可を加えない",()=>{
  const form={mcpForm:true,questions:[{id:"approval_choice",header:"MCP · docs",question:"確認した文を追加しますか？",
    isOther:false,options:[{label:"許可しない"},{label:"今回だけ許可"}]}]};
  for(const provider of ["claude","codex"]){
    const questions=providerQuestions(form,provider)!;
    expect(questions[0].write).toBe(false);
    expect(canAnswerProvider(questions,[{selected:[]}])).toBe(false);
    expect(canAnswerProvider(questions,[{selected:[0]}])).toBe(true);
    expect(canAnswerProvider(questions,[{selected:[1]}])).toBe(true);
    expect(canAnswerProvider(questions,[{selected:[2]}])).toBe(false);
    expect(canAnswerProvider(questions,[{selected:[],text:"ALLOW_TOOL_ALWAYS"}])).toBe(false);
  }
});

it.each(["ask","tools","full"] as const)("Kimi の選択式の質問は一件ずつ本人が回答する %s",level=>{
  const item={...q,id:"q1",multiSelect:false,isOther:false};
  const body={acpQuestion:true,questions:[item]};
  const {who,request,act}=session(level);
  who.provider="kimi";
  const {run,effects}=request(body);
  expect(effects.some(e=>e.t==="permission")).toBe(false);
  const ask=run.permissions[0];
  expect(ask.questions?.[0]).toMatchObject({write:false,multiple:false});
  const askId=ask.id;
  expect(act({t:"permission",askId,allow:true,at:40}).run.permissions).toHaveLength(1);
  for(const invalid of [{selected:[0,1]},{selected:[],text:"緑"},{selected:[2]}]){
    expect(act({t:"provider_answer",askId,picks:[invalid],at:43}).run.permissions).toHaveLength(1);
  }
  const picks=[{selected:[1]}];
  const result=act({t:"provider_answer",askId,picks,at:45});
  expect(result.effects).toContainEqual({t:"permission",staffId:who.id,requestId:"qr.01",allow:false,picks});
  expect(act({t:"provider_answer",askId,picks,at:46}).effects).toEqual([]);
  for(const other of [{isOther:true},{multiSelect:true},{options:[]},{id:"q99"},{isSecret:true}]){
    expect(providerQuestions({...body,questions:[{...item,...other}]},"kimi")).toBeNull();
  }
  expect(providerQuestions({questions:[item]},"kimi")).toBeNull();
  expect(providerQuestions(body,"qwen")).toBeNull();
});

it("Qwen の計画は自動設定に変えても承認を待つ",()=>{
  const {who,act,office}=session("full");
  who.provider="qwen";
  const result=act({t:"agent",staffId:who.id,at:31,ev:{kind:"permission_request",
    request_id:"acp-plan-perm-1",tool_name:"Plan:",input:{plan:"作業の案"}}});
  expect(result.effects.some(e=>e.t==="permission")).toBe(false);
  expect(result.run.permissions).toHaveLength(1);
  office.autoLevel="tools";
  expect(act({t:"auto",at:32}).run.permissions).toHaveLength(1);
});
