import { beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { __resetStoreForTest, saveOffices } from "./store";
import { preferenceKey } from "../project-preferences";
import { prepareProjectChange } from "./project-tools";
import { projectCommand, projectOptions, type ProjectRead } from "./project-commands";
import type { AttendedTool } from "./tool-review";
import type { AppSettings } from "../types";

beforeEach(() => { localStorage.clear(); __resetStoreForTest(); });

function fixture() {
  const office = buildOffice({name:"現在",workspace:"C:/data",template:OFFICE_TEMPLATES[0],now:1});
  office.staff[0].manual="private";
  const members = [office];
  expect(saveOffices(members)).toBe(true);
  const state: ProjectRead = {};
  const key = preferenceKey(office.workspace)!;
  const review = vi.fn<AttendedTool["review"]>(async()=>true);
  const call = (args?:Record<string,unknown>) => projectOptions({office,staff:office.staff[0],locale:"ja",getRun:()=>null,
    current:()=>true,settings:()=>({} as AppSettings),review,
    call:{kind:"conversation_tool",session_id:"s",request_id:"r",action:args ? "project_update" : "project_read",arguments:args ?? {preferences:true}}},members,state);
  return {key,call,review,office,members,command:(name:string,args:Record<string,unknown>)=>projectCommand(office,members,name,args)};
}

it("登録や取り込みを本人の確認へつなぎ、AIからのローカルパス指定を拒む",()=>{
  const {command}=fixture();
  for (const [name,action] of [["project_create","register"],["thread_import","import"],["thread_update","rename"],["project_update","label"]]) {
    expect(command(name,{title:"変更案"})?.action).toBe(action);
    expect(command(name,{title:"変更案",folder:"C:/data"})).toBeNull();
  }
  expect(command("project_delete",{})?.action).toBe("close");
  expect(command("project_delete",{title:"別名"})).toBeNull();
});
it("複製の取得元と保存先を区別して、元の指示と権限を移さない",()=>{
  const {command,office,members}=fixture();
  const propose = (url:string)=>command("project_clone",{title:"新しい会話",url});
  for (const url of ["http://example.org/a/b","https://user@example.org/a/b","https://example.org/a/b?ref=x","file:///tmp","../file"]) expect(propose(url)).toBeNull();
  const proposal = propose("owner/repository")!;
  expect(proposal.cloneUrl).toBe("https://github.com/owner/repository");
  expect(prepareProjectChange(proposal,office,members,null,2)).toBeNull();
  const next=prepareProjectChange(proposal,office,members,"C:/copy",2)!;
  expect(next.workspace).toBe("C:/copy");
  expect(next.autoLevel).toBe("ask");
  expect(JSON.stringify(next)).not.toContain("private");
});
it("設定は確認した項目だけを変え、既存の書き込み権限を見せずに保つ",async()=>{
  const {key,call}=fixture();
  localStorage.setItem(key,'{"prWriting":true}');
  const change={changes:'{"reviewColors":"mono"}'};
  expect((await call(change))[0]).toBe(false);
  const read=await call();
  expect(read[0]).toBe(true);
  expect(read[1]).not.toMatch(/prWriting|reviewAuto|private|data\//);
  expect((await call(change))[0]).toBe(true);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({prWriting:true,reviewColors:"mono"});
  await call();
  expect((await call({changes:'{"reviewColors":null}'}))[0]).toBe(true);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({prWriting:true});
});
it("未知の項目や権限変更と、確認中に変わった設定を拒否", async()=>{
  const {key,call,review}=fixture();
  for (const changes of ['{"prWriting":true}','{"reviewAuto":true}','{"__proto__":true}','{"reviewColors":"red"}','[]']) {
    await call();
    expect((await call({changes}))[0]).toBe(false);
    expect(localStorage.getItem(key)).toBeNull();
  }
  await call();
  review.mockImplementationOnce(async()=>{localStorage.setItem(key,'{"reviewExpand":true}');return true;});
  expect((await call({changes:'{"reviewColors":"mono"}'}))[0]).toBe(false);
  expect(localStorage.getItem(key)).toBe('{"reviewExpand":true}');
});
