// @vitest-environment node
import { describe, expect, it } from "vitest";
import { agentSessionKey, sameSession } from "./agents";
import { availableCliEntries, chosenProfile, validGoogleProject, validProfile } from "./cli-profile";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { isRoutineTarget, sameTarget, targetOf } from "../routine-target";

const a="a".repeat(64), b="b".repeat(64);
const first={id:a,provider:"codex" as const,name:"仕事（東）",custom:true};
const source=buildOffice({name:"試験",template:OFFICE_TEMPLATES[0],provider:"codex",workspace:"D:/sample"});
const one={...source.staff[0],provider:"codex" as const,cliProfile:a};
const two={...one,lead:false,id:"second",cliProfile:b};
const other={...one,lead:false,id:"third",provider:"claude" as const,cliProfile:undefined};
const office={...source,staff:[one,two,other]};

describe("公式 CLI の接続先",()=>{
  it("本人が選んだ起動の指定を、許されている CLI だけに結び付ける",()=>{
    const selected={...first,startup:["noSearch","noAnalytics","noGitLocks"]};
    const entries=availableCliEntries([selected]);
    expect(entries).toEqual([selected]);
    selected.startup.length=0;
    expect(entries[0].startup).toHaveLength(3);
    for(const startup of [["noChrome"],["noSearch","noSearch"],["noTelemetry"],null,"HOME",["-c"],[false]]){
      expect(()=>availableCliEntries([{...first,startup}])).toThrow("CLI_PROFILE_UNAVAILABLE");
    }
    expect(()=>availableCliEntries([{...first,provider:"antigravity",custom:false,billing:"gemini",startup:["noGitLocks"]}])).toThrow();
  });
  it("一覧の表示に場所や余分な属性を持ち込まない",()=>{
    expect(availableCliEntries([{...first,folder:"D:/private",login:"hidden"}])).toEqual([first]);
    for(const input of [null,{},[first,first],[null],[{...first,name:"a/b"}],[{...first,name:" b"}],
      [{...first,name:"a\u202eb"}],[{...first,provider:"pi"}],[{...first,id:""}],[{...first,custom:"yes"}]])
      expect(()=>availableCliEntries(input)).toThrow("CLI_PROFILE_UNAVAILABLE");
    for(const value of [null,undefined,123,"",a+"0","A".repeat(64)])expect(validProfile(value)).toBe(false);
  });

  it("同じ AI でも別の担当には別の接続先を使い、選べない場合は代用しない",()=>{
    expect(chosenProfile(office,one,"codex")).toEqual({id:a});
    expect(chosenProfile(office,two,"codex")).toEqual({id:b});
    expect(chosenProfile(office,other,"codex")).toBeUndefined();
    expect(chosenProfile(office,one,"claude")).toEqual({});
    expect(chosenProfile(office,{...one,cliProfile:""},"codex")).toBeUndefined();
    expect(chosenProfile(office,one,"pi")).toBeUndefined();
    expect(chosenProfile({...office,staff:[one,other]},other,"codex")).toEqual({id:a});
  });

  it("設定を入れ替えた時に以前の履歴や予定を自動で再開しない",()=>{
    const key=agentSessionKey(office,one);
    const target=targetOf(office)!;
    expect(isRoutineTarget(target)).toBe(true);
    expect(JSON.stringify(target)).not.toContain(a);
    expect(isRoutineTarget({...target,connections:""})).toBe(false);
    expect(sameTarget(target,targetOf({...office,name:"変更"}))).toBe(true);
    for (const cliProfile of [undefined,b]) {
      const staff={...one,cliProfile};
      const next={...office,staff:[staff,two,other]};
      expect(sameSession(key,agentSessionKey(next,staff))).toBe(false);
      expect(sameSession(agentSessionKey(office,two),agentSessionKey(next,two))).toBe(true);
      expect(sameTarget(target,targetOf(next))).toBe(false);
    }
  });
});

it("Googleの料金が生じる経路を個人ログインや他の会社と区別し、AIから自動で選べない",()=>{
  const billed={provider:"antigravity" as const,name:"QA Billing",id:b,custom:false,billing:"platform"};
  expect(availableCliEntries([{...billed,project:"private-id"}])).toEqual([billed]);
  for(const wrong of [{...billed,provider:"claude"},{...billed,custom:true},{...billed,billing:undefined},
    {...billed,billing:"oauth-personal"}])expect(()=>availableCliEntries([wrong])).toThrow();
  const member={...one,provider:billed.provider,cliProfile:b};
  expect(chosenProfile({...office,staff:[member]},member,"antigravity")).toBeUndefined();
  expect(validGoogleProject("team-07","asia-northeast1")).toBe(true);
  expect(validGoogleProject("team-1","global")).toBe(true);
  for(const bad of ["x","team-","123456","ORG-123","two words","single/path","_abcdef","line\nx"]) {
    expect(validGoogleProject(bad,"global")).toBe(false);
    expect(validGoogleProject("my-team",bad)).toBe(false);
  }
});
