import { beforeEach, expect, it } from "vitest";
import { chatPreferenceKey, projectTarget, readProjectRaw, sectionPreferenceKey } from "./project-preferences";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { clearRecords } from "./office/store";
import { saveSkills, skillList, skillSnapshot, skillPreferences } from "./agent-skills";
import { mcpCommonKey, mcpKey, mcpList, mcpSnapshot, saveMcpRules, mcpSession } from "./agent-mcp";
import { extraCommonKey } from "./agent-servers";
import { mcpView, mcpPage, mcpProposal, saveMcpProposal } from "./office/mcp-tools";

const main=buildOffice({template:OFFICE_TEMPLATES[0],name:"会話",workspace:"D:/main",now:1});
const next={...main,id:"next"};
const target=projectTarget(main)!;
const all=[main,next];
const skill=chatPreferenceKey(main,"skills")!;
const codex=chatPreferenceKey(main,"mcp-codex")!;
const rules=()=>({...mcpSnapshot("codex",target.root),chat:readProjectRaw(codex)});
const skills=()=>({...skillSnapshot(target.root),chat:readProjectRaw(skill)});
beforeEach(()=>localStorage.clear());

it("スキルは大文字の違いを吸収し、会話ごとの指定を優先する",()=>{
  localStorage.setItem(skillPreferences,JSON.stringify({NOTES:true,beta:true}));
  localStorage.setItem(sectionPreferenceKey(target.root,"skills")!,JSON.stringify({Beta:false,test:true}));
  const before=skills();
  expect(saveSkills("chat",target,all,before,{notes:false,BETA:true})).toBe("saved");
  expect(skillList(main,"claude")).toEqual(["BETA","test"]);
  expect(skillList(next,"codex")).toEqual(["NOTES","test"]);
  expect(skillList(main,"kiro")).toEqual([]);
  expect(saveSkills("chat",target,all,before,{})).toBe("conflict");
  expect(saveSkills("chat",target,[next],skills(),{})).toBe("missing");
  expect(saveSkills("chat",target,all,skills(),{})).toBe("saved");
  expect(skillList(main,"codex")).toEqual(["NOTES","test"]);
});

it("会話に限った MCP の指定と再開時の照合印を AI 別に変える",()=>{
  localStorage.setItem(mcpCommonKey("codex"),JSON.stringify({alpha:true,beta:true}));
  localStorage.setItem(sectionPreferenceKey(target.root,"mcp-codex")!,JSON.stringify({beta:false}));
  const before=rules();
  expect(saveMcpRules("codex","chat",target,all,before,{alpha:false,beta:true})).toBe("saved");
  expect(mcpList(main,"codex")).toEqual(["beta"]);
  expect(mcpList(main,"claude")).toEqual([]);
  expect(mcpKey(main,"codex")).not.toBe(mcpKey(next,"codex"));
  expect(mcpList(next,"codex")).toEqual(["alpha"]);
  expect(mcpList({...main,createdAt:99},"codex")).toEqual(["alpha"]);
  expect(saveMcpRules("codex","chat",target,all,before,{})).toBe("conflict");
  expect(saveMcpRules("codex","chat",target,all,rules(),{})).toBe("saved");
  expect(mcpList(main,"codex")).toEqual(["alpha"]);
});

it("提案に明示した会話だけに適用し、別窓で変更した提案は拒む",()=>{
  const offer=mcpProposal(main,mcpView(main,"codex",["alpha"])!,{name:"alpha",scope:"chat",use:"off"});
  if(typeof offer==="string") throw new Error(offer);
  expect(mcpList(main,"codex")).toEqual([]);
  expect(saveMcpProposal(offer,[next])).toBe("missing");
  expect(saveMcpProposal(offer,all)).toBe("saved");
  expect(saveMcpProposal(offer,all)).toBe("conflict");
  expect(JSON.parse(mcpPage(mcpView(main,"codex",[])!,{})!).servers[0]).toMatchObject({chat:"off",effective:"off"});
  expect(mcpList(next,"codex")).toEqual([]);
});

it("追加した接続先を会話ごとに一時停止する。ほかの会話と追加設定は変えない",()=>{
  const added={"uc-all-main":{id:"01234567-89ab-4def-8012-3456789abcde",enabled:true,kind:"stdio",value:"D:/tools/test.exe"}};
  localStorage.setItem(extraCommonKey("codex"),JSON.stringify(added));
  expect(mcpSession(main,"codex")?.extra).toHaveLength(1);
  expect(saveMcpRules("codex","chat",target,all,rules(),{"uc-all-main":true})).toBe("saved");
  expect(mcpSession(main,"codex")?.extra).toEqual([]);
  expect(mcpSession(main,"codex")?.disabled).toEqual(["uc-all-main"]);
  expect(mcpSession(next,"codex")?.extra).toHaveLength(1);
  expect(readProjectRaw(extraCommonKey("codex"))).toBe(JSON.stringify(added));
});

it("壊れた指定で起動せず、会話を消すときには対象の指定を退避して戻せる",()=>{
  const unrelated=chatPreferenceKey(next,"mcp-codex")!;
  for(const key of [skill,codex,unrelated]) localStorage.setItem(key,"{");
  expect(mcpSession(main,"codex")).toBeNull();
  expect(skillList(main,"claude")).toBeNull();
  const undo=clearRecords(main.id);
  expect(readProjectRaw(skill)).toBeNull();
  expect(readProjectRaw(codex)).toBeNull();
  expect(readProjectRaw(unrelated)).toBe("{");
  undo();
  expect(readProjectRaw(skill)).toBe("{");
  expect(readProjectRaw(codex)).toBe("{");
});
