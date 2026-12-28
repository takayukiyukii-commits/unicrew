// @vitest-environment node
import { describe, it, expect } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { sampleTarget, suggestionText, acceptSuggestion, offeredSuggestion, dismissSuggestion } from "./prompt-suggestion";
import { translate } from "../../sidecar/claude-sdk/args";

function fixture(provider:"codex"|"claude"="codex"){
  const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"試験",workspace:"D:/world",now:1});
  const staff=office.staff.find(s=>s.lead)!;
  staff.provider=provider;
  staff.manual="未公開の個別指示";
  const run=emptyRun(office);
  run.log.push({id:"b",kind:"boss",staffId:null,text:"続きは？",instruction:true,at:2},
    {id:"a",kind:"lead",staffId:staff.id,text:"まだ準備中です",at:3});
  const turn=staff.provider==="codex"?"turn-x":undefined;
  const target=sampleTarget(office,run,staff,turn)!;
  const ev={kind:"prompt_suggestion" as const,session_id:"s",turn:turn??null,text:"最初の例を見せてください",
    usage:{input_tokens:16169,cached_input_tokens:16114,output_tokens:7}};
  return {office,staff,run,turn,target,ev};
}

describe("次の一言",()=>{
  it("Codexでは候補の数字を1回足し、再利用分は内数にする。本文は保存しない",()=>{
    const {office,staff,run,target,ev}=fixture();
    const next=acceptSuggestion(office,run,target,ev,true,4)!;
    expect(next.usage).toMatchObject({inputTokens:16169,outputTokens:7,leadTurns:0});
    expect(next.staff[staff.id].inputTokens).toBe(16169);
    expect(next.history).toEqual([{at:4,provider:"codex",input:16169,output:7,usd:null,cache:{read:16114,write:0}}]);
    expect(offeredSuggestion(office,next)?.value).toBe(ev.text);
    expect(JSON.stringify(next)).not.toContain(ev.text);
    expect(offeredSuggestion(office,JSON.parse(JSON.stringify(next)))).toBeUndefined();
    dismissSuggestion(target.reply);
    expect(offeredSuggestion(office,next)).toBeUndefined();
  });
  it("選ばなくても計上する。Claudeの累積記録は足さない",()=>{
    for(const provider of ["codex","claude"] as const){
      const {office,run,target,ev}=fixture(provider);
      const next=acceptSuggestion(office,run,target,ev,false,4);
      if(provider==="codex")expect(next?.history).toHaveLength(1);
      else expect(next).toBeUndefined();
      expect(offeredSuggestion(office,next??run)).toBeUndefined();
    }
    const {office,run,target,ev}=fixture();
    expect(acceptSuggestion(office,run,target,{...ev,text:null},true,4)?.history).toHaveLength(1);
  });
  it("他の依頼、割り込み、添付、上限、確認中は候補にしない",()=>{
    const {office,run,staff,target,turn,ev}=fixture();
    expect(acceptSuggestion(office,run,target,{...ev,turn:"unrelated"},true,4)).toBeUndefined();
    expect(acceptSuggestion(office,{...run,log:run.log.map(m=>({...m}))},target,ev,true,4)).toBeUndefined();
    expect(sampleTarget(office,run,staff)).toBeUndefined();
    expect(sampleTarget(office,{...run,busy:true},staff,turn)).toBeUndefined();
    expect(sampleTarget(office,{...run,usage:{...run.usage,tokenBudget:10_000}},staff,turn)).toBeUndefined();
    for(const ask of [{steering:"sent" as const},{manualAttachment:true as const},{instruction:undefined}])
      expect(sampleTarget(office,{...run, log:[{...target.request,...ask},target.reply]},staff,turn)).toBeUndefined();
  });
  it("命令、見えない文字、認証情報、同じ文、仕事のやり方を出さない",()=>{
    const {office,target,ev}=fixture();
    for(const v of ["/goal テスト","／compact","$skill","[[依頼:mate]]","【担当から】a","Delegated task: help",
        "続きは ？","まだ準備中です","x".repeat(241),"a\nb","次\u200bへ","password: dummy","未公開の 個別指示","D:/world"]){
      expect(suggestionText(office,target,v)).toBeUndefined();
    }
    expect(suggestionText(office,target,ev.text)).toBe(ev.text);
  });
  it("CLIと既存のつなぎ役に同じ設定を一度だけ渡す",()=>{
    expect(translate(["--prompt-suggestions","true"])).toEqual({ask:false,promptSuggestions:true,extraArgs:{}});
    expect(translate([]).promptSuggestions).toBeUndefined();
    expect(()=>translate(["--prompt-suggestions","false"])).toThrow();
    expect(()=>translate(["--prompt-suggestions","true","--prompt-suggestions"])).toThrow();
  });
});
