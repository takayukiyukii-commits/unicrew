import { expect, it, vi } from "vitest";
import { emptyRun, leadOf } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { ownerTarget, publicText, RemoteView, safePath, type OwnerContext } from "./owner-view";
import { shareable } from "./shareable";
import { getLocale, setLocale, t } from "../i18n";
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
it("ひとつの会話を共有した端末でも、成果物の確認番号をPCに戻す",async()=>{
  const {context,run,view,scope,lead,sent}=setup()
  run.approval={id:"revision",staffId:lead.id,title:"確認",body:"仕上がりを確認",file:null,at:72}
  const snap=await view.snapshot(context,scope)
  if(!snap.ok||!snap.question?.canAnswer)throw new Error("確認が表示されない")
  expect(view.act(context,{action:"answer",allow:true,prompt:snap.question.id})).toBe(true)
  expect(sent[0]).toMatchObject({t:"approve",approvalId:"revision",ok:true})
})
it("端末情報や秘密の保管場所は候補にしない",()=>{
  for(const path of [".env","path/.env.test","dir/.git/config","id_ed25519","secrets/account","keys/server.pem","../private"])expect(safePath(path),path).toBe(false)
  expect(safePath("src/section.ts")).toBe(true)
  expect(publicText("確認コード 123456")).toBe(false)
  expect(publicText("AQ."+"x".repeat(32))).toBe(false)
  expect(publicText("FAQ.md")).toBe(true)
})
it("PC で窓を開いているだけなら許可したスマホの指示を受け、会話を作り替えている途中は理由を付けて受けない",async()=>{
  const {context,view,scope,sent,run,lead}=setup()
  const read=async()=>{const v=await view.snapshot(context,scope);if(!v.ok)throw new Error("表示できない");return v}
  // QR や設定の窓を開いている（手元の操作は止まるが、スマホの指示は受ける）
  context.available=false
  context.reachable=true
  const open=await read()
  expect(open.canSend).toBe(true)
  expect(open.hold).toBeUndefined()
  expect(view.act(context,{action:"send",text:"続き",stamp:open.stamp})).toBe(true)
  expect(sent).toEqual([expect.objectContaining({t:"boss",text:"続き"})])
  // 会話の設定を直している途中
  context.reachable=false
  run.busy=true
  const editing=await read()
  expect([editing.canSend,editing.running,editing.hold]).toEqual([false,false,"pc"])
  expect(view.act(context,{action:"stop",stamp:editing.stamp})).toBe(false)
  // 受けられるが、いまは新しい依頼を預かれない
  context.reachable=true
  run.busy=false
  run.staff[lead.id].compaction={} as never
  const full=await read()
  expect([full.canSend,full.hold]).toEqual([false,"later"])
  // 確認を待っているときは、確認そのものが理由になる
  run.permissions=[{staffId:lead.id,toolName:"Read",requestId:"a",id:"Q1",text:"資料",at:70,complete:true}]
  const asking=await read()
  expect(asking.question?.canAnswer).toBe(true)
  expect(asking.hold).toBeUndefined()
  context.reachable=undefined
  expect((await read()).question?.canAnswer).toBe(false)
  expect(sent).toHaveLength(1)
})
it("題と担当は PC の画面に出ているものと同じで、内部の名前を出さない",async()=>{
  const {context,view,scope,office,run}=setup()
  const read=async()=>{const v=await view.snapshot(context,scope);if(!v.ok)throw new Error("表示できない");return v}
  expect((await read()).title).toBe("PC")
  run.usage={...run.usage,title:"見積もりの表を直す"} as typeof run.usage
  const shown=await read()
  expect(shown.title).toBe("見積もりの表を直す")
  // 言葉そのもので比べる（同じ関数で引いた値どうしだと、見つからない名前がそのまま出ても通る）
  const before=getLocale()
  setLocale("ja")
  expect((await read()).agent).toMatch(/^[^:]+ · 毎回聞く$/)
  // 名前がまだ無い会話は、PC の一覧と同じ言葉
  const {title:_,...usage}=run.usage as {title?:string}
  Object.assign(run,{usage});office.name=" ";scope.target=ownerTarget(office)
  expect((await read()).title).toBe("新しい会話")
  setLocale("en")
  expect((await read()).agent).toMatch(/ · Ask every time$/)
  setLocale(before)
  office.userTitle="自分で付けた題"
  expect((await read()).title).toBe("自分で付けた題")
})
it("中継では鍵の話をしている文は見せ、値に見えるものだけを理由つきで伏せる",async()=>{
  const {context,run,scope,sent,lead}=setup()
  const talk="パスワードの入力欄を直し、token の数を減らしました"
  const rows=[talk,"password: do-not-relay","担当だけの合言葉は桜"]
  lead.manual="担当だけの合言葉は桜"
  scope.target=ownerTarget(context.office)
  for(const [n,text] of rows.entries())run.log.push({kind:"lead",staffId:lead.id,id:"L"+n,at:n,text})
  const relay=new RemoteView(shareable), outside=new RemoteView()
  const a=await relay.snapshot(context,scope), b=await outside.snapshot(context,scope)
  if(!a.ok||!b.ok)throw new Error("表示できない")
  expect(a.lines.map(l=>l.text)).toEqual([talk,t("devices.hiddenLine"),t("devices.hiddenManual")])
  // 外を通る渡し方は、これまでどおり話だけの文も伏せる
  expect(b.lines.map(l=>l.text)).toEqual([t("devices.hiddenLine"),t("devices.hiddenLine"),t("devices.hiddenManual")])
  expect(outside.act(context,{action:"send",text:talk,stamp:b.stamp})).toBe(false)
  expect(relay.act(context,{action:"send",text:"password: abc",stamp:a.stamp})).toBe(false)
  expect(relay.act(context,{action:"send",text:talk,stamp:a.stamp})).toBe(true)
  expect(sent).toEqual([expect.objectContaining({t:"boss",text:talk})])
})
