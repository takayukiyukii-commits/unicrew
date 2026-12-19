import { expect, it, vi } from "vitest";
import { emptyRun, leadOf } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { ownerTarget, publicText, RemoteView, safePath, type OwnerContext } from "./owner-view";
import { conversationTerminal } from "../staff-terminal";
import { offerTerminal, rememberManuals } from "../terminal-history";
import type { OfficeInput } from "./types";

function setup() {
  const office=buildOffice({ template:OFFICE_TEMPLATES[0],name:"PC",workspace:"D:/sample",now:20 });
  const run=emptyRun(office), sent:OfficeInput[]=[];
  const context:OwnerContext={office,run,available:true,dispatch:input=>{sent.push(input);return true}};
  const lead=leadOf(office)!;
  const view=new RemoteView()
  const scope={id:"test",target:ownerTarget(office),terminal:false};
  return {scope,context,run,sent,lead,view,office};
}
it("発言だけを表示し、個別指示、システムの文、鍵、無関係な会話の本文を含めない",async()=>{
  const {office,run,context,view,scope,lead}=setup()
  lead.manual="外に出さない指示"
  scope.target=ownerTarget(office)
  for(const [index,text] of ["資料の確認","password: do-not-relay","管理用","https://sample.invalid/?q=private","引用 外に出さない指示"].entries()){
    run.log.push({kind:index===2?"system":"boss",staffId:null,id:String(index),at:index,text})
  }
  const data=JSON.stringify(await view.snapshot(context,scope))
  expect(data).toContain("資料の確認")
  for(const word of ["do-not-relay","管理用","q=private","外に出さない指示","D:/sample"]) expect(data).not.toContain(word)
  run.officeId="changed"
  expect((await view.snapshot(context,scope)).ok).toBe(false)
})
it("道具の履歴の引数と書きかけの最終行を出さず、違う役割に操作を渡さない",async()=>{
  const {office,run,context,view,scope,lead}=setup()
  run.busy=true
  run.staff[lead.id].draft="一行目の返事\n書きかけの鍵"
  run.staff[lead.id].tools.a={name:"Search hidden-argument",input:{},done:false,error:false}
  run.log.push({kind:"lead",staffId:lead.id,id:"1",at:10,text:"返事",work:{
    ms:500,total:1,failures:0,tools:[{text:"検索語 hidden-argument",error:false}]}})
  const shown=await view.snapshot(context,scope)
  const encoded=JSON.stringify(shown)
  expect(encoded).toContain("一行目の返事")
  expect(encoded).toContain("Search")
  expect(encoded).not.toContain("hidden-argument")
  expect(encoded).not.toContain("書きかけの鍵")
  lead.deptId="another"
  expect(ownerTarget(office)).not.toBe(scope.target)
})
it("AIの起動失敗を利用者に知らせ、ローカルのエラーの本文は送らない",async()=>{
  const {context,run,view,scope}=setup()
  run.log.push({kind:"system",id:"problem",staffId:null,at:11,text:"private detail",failure:"model"})
  const shown=await view.snapshot(context,scope)
  expect(shown.ok&&shown.problem).toBe("model")
  expect(JSON.stringify(shown)).not.toContain("private detail")
  run.log.push({kind:"system",id:"other",staffId:null,at:13,text:"unknown",agentStopped:true})
  const other=await view.snapshot(context,scope)
  expect(other.ok&&other.problem).toBe("stopped")
})
it("実際のPCと同じ会話と同じ担当の表示だけを、選ばれたときに渡す",async()=>{
  const {office,context,view,scope,lead}=setup()
  const owner=conversationTerminal(office,lead)!
  const read=vi.fn(()=>({length:1,getLine:()=>({isWrapped:false,translateToString:()=>"QA sample"})}))
  const drop=offerTerminal(owner,read)
  try {
    expect(JSON.stringify(await view.snapshot(context,scope))).not.toContain("QA sample")
    expect(read).not.toHaveBeenCalled()
    expect(JSON.stringify(await view.snapshot(context,{...scope,terminal:true}))).toContain("QA sample")
    office.createdAt+=1
    expect((await view.snapshot(context,scope)).ok).toBe(false)
  } finally {drop()}
})
it("手順を変える前に端末へ出た文を、変えた後の共有でも出さない",async()=>{
  const {office,context,view,scope,lead}=setup()
  let text="試作名は桜"
  const drop=offerTerminal(conversationTerminal(office,lead)!,()=>({length:1,getLine:()=>({isWrapped:false,translateToString:()=>text})}))
  const change=(manual:string)=>{
    const next={...context.office,staff:context.office.staff.map(s=>s.id===lead.id?{...s,manual}:s)}
    rememberManuals(context.office,next)
    context.office=next
  }
  const shown=async()=>JSON.stringify(await view.snapshot(context,{...scope,terminal:true,target:ownerTarget(context.office)}))
  try {
    change("試作名は桜\n期日は金曜")
    expect(await shown()).not.toContain("桜")
    change("提出は月曜")
    expect(await shown()).not.toContain("桜")
    change("提出は火曜")
    expect(await shown()).not.toContain("桜")
    text="ビルドが終わりました"
    expect(await shown()).toContain(text)
  } finally {drop()}
})
it("長い端末の表示は行の途中から出さず、以前の手順の切れ端を残さない",async()=>{
  const {office,context,view,scope,lead}=setup()
  const rows=["試作名は桜","あ".repeat(15_995)]
  const drop=offerTerminal(conversationTerminal(office,lead)!,()=>({length:rows.length,getLine:(n:number)=>({isWrapped:false,translateToString:()=>rows[n]})}))
  const before={...office,staff:office.staff.map(s=>s.id===lead.id?{...s,manual:"試作名は桜\n期日は金曜"}:s)}
  rememberManuals(before,context.office)
  try {
    const shown=JSON.stringify(await view.snapshot(context,{...scope,terminal:true}))
    expect(shown).toContain("あああ")
    expect(shown).not.toContain("名は桜")
  } finally {drop()}
})
it("同じ送信や古い確認を再利用せず、許可範囲が替われば読み直す",async()=>{
  const {context,view,scope,office,sent}=setup()
  const snap=await view.snapshot(context,scope)
  if(!snap.ok)throw new Error('表示できない')
  const msg={action:"send" as const,text:"続き",stamp:snap.stamp!}
  expect(view.act(context,msg)).toBe(true)
  expect(view.act(context,msg)).toBe(false)
  expect(sent).toHaveLength(1)
  const other=await view.snapshot(context,scope)
  if(!other.ok)throw new Error('再表示できない')
  office.autoLevel=office.autoLevel==="full"?"ask":"full"
  expect(view.act(context,{...msg,stamp:other.stamp!})).toBe(false)
  expect((await view.snapshot(context,scope)).ok).toBe(false)
})
it("省略や秘密が混じっていれば承認できず、内容が変わっても前の許可は効かない",async()=>{
  const {context,run,view,scope,lead,sent}=setup()
  const ask={staffId:lead.id,toolName:"Read",requestId:"a",id:"Q1",text:"資料",at:70}
  run.permissions=[ask]
  const read=async()=>{const result=await view.snapshot(context,scope);if(!result.ok)throw new Error('表示できない');return result}
  const attempt=await read()
  expect(attempt.question?.canAnswer).toBe(false)
  run.permissions=[{...ask,complete:true,text:"パスワードの読み取り"}]
  expect((await read()).question?.canAnswer).toBe(false)
  run.permissions=[{...ask,complete:true,toolName:"mcp__unicrew-chat__tool_call",text:"転送する本文"}]
  const localOnly=await read()
  expect(localOnly.question?.canAnswer).toBe(false)
  expect(localOnly.question?.text).not.toContain("転送する本文")
  run.permissions=[{...ask,complete:true}]
  const enabled=await read()
  expect(enabled.question?.canAnswer).toBe(true)
  expect(enabled.question?.text).toContain("Read")
  run.permissions[0].toolName="Write"
  expect(view.act(context,{action:"answer",allow:true,prompt:enabled.question!.id})).toBe(false)
  run.permissions[0].text="別の資料"
  expect(view.act(context,{action:"answer",allow:true,prompt:enabled.question!.id})).toBe(false)
  const newer=await read()
  expect(view.act(context,{action:"answer",allow:false,prompt:newer.question!.id})).toBe(true)
  expect(sent).toEqual([expect.objectContaining({t:"permission",askId:"Q1",allow:false})])
})
it("端末情報や秘密の保管場所は候補にしない",()=>{
  for(const path of [".env","path/.env.test","dir/.git/config","id_ed25519","secrets/account","keys/server.pem","../private"])expect(safePath(path),path).toBe(false)
  expect(safePath("src/section.ts")).toBe(true)
  expect(publicText("確認コード 123456")).toBe(false)
  expect(publicText("AQ."+"x".repeat(32))).toBe(false)
  expect(publicText("FAQ.md")).toBe(true)
})
