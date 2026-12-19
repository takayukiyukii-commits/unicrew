import {afterEach,expect,it,vi} from "vitest";
import {extraSnapshot,saveExtra,type SavedExtra} from "../agent-servers";
import {mcpSession} from "../agent-mcp";
import {projectTarget} from "../project-preferences";
import {buildOffice, OFFICE_TEMPLATES} from "./templates";
import {prepareServer,serverPage,type ServerSnapshot} from "./server-tools";
import {mcpView} from "./mcp-tools";

const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"見本",workspace:"D:/qa",now:1});
const target=projectTarget(office)!;
const extra=()=>extraSnapshot("codex",target.root);
const name="uc-all-local";
const record:SavedExtra={kind:"stdio",value:"C:/App/private.exe",id:crypto.randomUUID(),enabled:true};
function snapshot(): ServerSnapshot{
  const view=mcpView(office,"codex",["docs"])!;
  return {view,names:{entries:{docs:{user:true,project:false,disabledInCli:false}},canAdd:true,partial:false},
    extra:extra(),shown:[name,"docs"]};
}
afterEach(()=>{localStorage.clear();vi.restoreAllMocks();});

it("AIにはプログラムのパス・URL・登録IDを伝えず、名前と使える範囲を返す",()=>{
  expect(saveExtra("codex","shared",target,[office],extra(),{[name]:record})).toBe("saved");
  const page=serverPage(snapshot(),0)!;
  expect(page.shown).toEqual(["docs",name]);
  const text=JSON.stringify(page.data);
  expect(text).toContain("stdio");
  expect(text).not.toContain("private.exe");
  expect(text).not.toContain(record.id);
  expect(text).not.toContain("D:/qa");
  expect(serverPage(snapshot(),99)).toBeUndefined();
});

it("共通登録の差し替えはオフに戻し、同じ名前の古い許可を使わない",()=>{
  saveExtra("codex","shared",target,[office],extra(),{[name]:record});
  saveExtra("codex","project",target,[office],extra(),{[name]:{ref:record.id,enabled:true}});
  const plan=prepareServer(snapshot(),{name,scope:"shared",operation:"replace",transport:{kind:"http",value:"https://example.test/mcp"}})!;
  expect(plan.enabledHere).toBe(false);
  expect(plan.next[name]).not.toEqual(record);
  expect(saveExtra("codex","shared",target,[office],extra(),plan.next)).toBe("saved");
  expect(mcpSession(office,"codex")?.extra).toHaveLength(0);
  expect(prepareServer(snapshot(),{name,scope:"project",operation:"inherit"})).toBeUndefined();
});

it("認証付きURL、コマンド引数、権限不足、一覧が不完全な場合を受け付けない",()=>{
  const add={operation:"add",name:"local",scope:"shared"} as const;
  for(const value of ["https://example.test/?key=sample","https://user@example.test/","http://example.test/tool","https://example.test/private#fragment"]){
    expect(prepareServer(snapshot(),{...add,transport:{kind:"http",value}})).toBeUndefined();
  }
  expect(prepareServer(snapshot(),{...add,transport:{kind:"stdio",value:"C:/Program/tool.exe --args"}})).toBeUndefined();
  const s=snapshot();
  const request={...add,transport:{kind:"http",value:"https://example.test"}} as const;
  expect(prepareServer(s,request)?.enabledHere).toBe(false);
  s.names.partial=true;
  expect(prepareServer(s,request)).toBeUndefined();
  s.names.partial=false;s.names.canAdd=false;
  expect(prepareServer(s,request)).toBeUndefined();
});
