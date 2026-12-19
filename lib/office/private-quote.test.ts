import { beforeEach, expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun, leadOf, reconcileRun, step } from "./engine";
import { publicHistory } from "./device-move";
import { agentStamp } from "./agents";
import { __resetStoreForTest, loadRun, saveOffices, saveRun, savedConversation } from "./store";
import { providerQuote, historyDraft } from "./provider-quote";
import { forkConversation } from "./conversation-fork";
import { transferReplies } from "./thread-merge";
import { canQuote, canReviewArguments } from "./shareable";
import { mayRelay } from "./delegated-task";
import { conversationExcerpt } from "./owner-view";
import type { Office, OfficeRun } from "./types";

beforeEach(() => {
  __resetStoreForTest();
  localStorage.clear();
});

const privateLine = "資料の照合には専用の青い台帳を使う";
function fixture() {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/sample", provider:"codex", now:1 });
  const lead = leadOf(office)!;
  lead.manual = "確認用ＡＢＣ\n" + privateLine;
  return { office, lead };
}

it("短い個別指示の1行だけの引用は、端末や別の担当にも渡さない", () => {
  const { office, lead } = fixture();
  lead.manual = "試作名は桜\r\n  \n- 期日は金曜\n２． 略称はＡＢ\n・仮称は海";
  for (const line of ["試作名は桜","期日は金曜","略称はab","仮称は海"]) {
    const text = "以下の通りです。\n> " + line;
    const run = emptyRun(office);
    run.log = [{id:"reply",kind:"lead",agent:agentStamp(office,lead),text,staffId:lead.id,at:11}];
    expect(mayRelay(office,text)).toBe(false);
    expect(JSON.stringify(conversationExcerpt(office,run))).not.toContain(line);
    expect(transferReplies(office,run)).toEqual([]);
    expect(run.log[0].text).toBe(text);
  }
  expect(mayRelay(office,"完了したのでお知らせします。")).toBe(true);
});

it("一般語を含む普通の報告や表と、個別指示そのものの引用を分ける", () => {
  const { office, lead }=fixture();
  lead.manual="使うもの\n- HTML\n---\n必ずやること\n- テスト\n```\n・桜\n試作名は桜";
  for(const line of ["画面を直し、テストが通りました。変更は index.html だけです。","表です\n|---|---|","例です\n```ts\nconst n=1\n```",
    "結果\n- テスト\n20件が成功しました。","## テスト\n20件が成功しました。\n## HTML\n1件を直しました。"]) {
    expect(mayRelay(office,line)).toBe(true);
  }
  expect(canReviewArguments(office,{title:"テスト結果",body:"HTMLを更新"})).toBe(true);
  for(const line of ["使うもの\n- HTML","引用です。\n> テスト","仮の試作名は桜です。","担当の呼び名は桜です。",lead.manual]) {
    expect(mayRelay(office,line)).toBe(false);
  }
  lead.manual="検証用の個別指示\n試作名は桜";
  expect(mayRelay(office,"試作名は桜です。")).toBe(false);
});

it("指示と報告が同じ見出しを使うだけでは止めない。見出しの下まで同じなら止める", () => {
  const { office, lead }=fixture();
  lead.manual="## テスト\n- 集計表を確認する\n## やったこと\n- 1行で書く\n**注意：**\n呼び名は桜";
  for (const text of ["## テスト\n20件が成功しました。","テスト：\n20件が成功しました。","## やったこと\n画面を直しました。\n## テスト\n- 3件","**注意**\nまだ公開していません。"])
    expect(mayRelay(office,text)).toBe(true);
  for (const text of ["## テスト\n- 集計表を確認する","### やったこと\n1行で書く","> ## やったこと","担当の呼び名は桜です。"])
    expect(mayRelay(office,text)).toBe(false);
});

it("案件名などを含む見出しは、見出しの形でも外へ渡さない。一般語だけの見出しは渡せる", () => {
  const { office, lead }=fixture();
  lead.manual="## 試作名は桜\n- 集計表を確認する\n## テスト結果\n- 3行で書く\n## 目的と背景\n- 社内向け";
  for (const text of ["## 試作名は桜\n順調です。","試作名は桜","> ### 試作名は桜","**試作名は桜**","## 試作名は **桜**\n20件が成功しました。","試作名は`桜`です","~~試作名~~は_桜_"])
    expect(mayRelay(office,text)).toBe(false);
  for (const text of ["## テスト結果\n20件が成功しました。","## 目的と背景\n利用者が迷わないようにします。"])
    expect(mayRelay(office,text)).toBe(true);
  // 報告の書式だけを決めた指示では、同じ見出しの報告を止めない。
  lead.manual="## 調査結果\n- 3行で書く\n## 影響範囲とリスク\n- あれば書く";
  for (const text of ["## 調査結果\n20件が成功しました。","**調査結果**\n原因は設定でした。\n## 影響範囲とリスク\nありません。","snake_case の名前と `code` と *強調* を含む報告です。"])
    expect(mayRelay(office,text)).toBe(true);
  expect(mayRelay(office,"## 調査結果\n- 3行で書く")).toBe(false);
});

it("_ の有無だけが違う名前は同じ物と数える。名前の違う物は区別し、案件名を一般の見出しにはしない", () => {
  const { office, lead }=fixture();
  // 語をつないだ名前は、辞書の語だけでできていても見出しではない。
  lead.manual="## Review_Status\n- 集計表を確認する";
  expect(mayRelay(office,"## Review_Status\n20件が成功しました。")).toBe(false);
  lead.manual="## ReviewStatus\n- 集計表を確認する";
  expect(mayRelay(office,"## ReviewStatus\n20件が成功しました。")).toBe(false);
  // 空白や区切りで分けた一般語は、これまでどおり見出し。
  lead.manual="## Review Status\n- 3行で書く\n## Goals and Scope\n- あれば書く\n## HTMLの確認\n- 1行";
  for (const text of ["## Review Status\n20件が成功しました。","**Goals and Scope**\n利用者が迷わないようにします。","## HTMLの確認\n崩れはありません。"])
    expect(mayRelay(office,text)).toBe(true);
  expect(mayRelay(office,"## Review Status\n- 3行で書く")).toBe(false);
  // 指示の名前と1字違いの別の名前を含む報告は届ける。同じ名前なら止める。
  lead.manual="- `cache_key` の使われ方を調べる";
  expect(mayRelay(office,"```ts\nconst cachekey = 3;\n```\n別の変数でした。")).toBe(true);
  expect(mayRelay(office,"`cache_key` の使われ方を調べる")).toBe(false);
  // 飾りの _ と __ は、これまでどおり外して比べる。
  lead.manual="試作名は桜";
  for (const text of ["__試作名は桜__","_試作名_は桜です"]) expect(mayRelay(office,text)).toBe(false);
  // 名前の一部だけを太字にしても、_ を飾りと読み違えない。_ で挟んだ斜体は飾りとして外す。
  lead.manual="## Sakura_Status\n- 集計表を確認する\n略称はab";
  for (const text of ["## **Sakura**_Status\n20件が成功しました。","## Sakura_**Status**\n順調です。","略称は**a**_b_です。"])
    expect(mayRelay(office,text)).toBe(false);
  // _ の有無だけが違う名前は、同じ名前と数えて隠す（_ は飾りにも名前の一部にもなり、読み分けない）。別の名前は届ける。
  expect(mayRelay(office,"## SakuraStatus の話ではありません。")).toBe(false);
  expect(mayRelay(office,"## SakuraState の話です。")).toBe(true);
  // 日本語の一般語は、間に空白を入れて書いても見出しと数える。
  lead.manual="## 確認 事項\n- 3行で書く\n## テスト　結果\n- 1行";
  for (const text of ["## 確認事項\n社内レビューを7件完了。","## テスト結果\n20件が成功しました。"]) expect(mayRelay(office,text)).toBe(true);
  expect(mayRelay(office,"## 確認事項\n- 3行で書く")).toBe(false);
  // 同じ行に、名前の一部の _ と飾りの _ が混ざっても、入れ子の強調でも、コードの中の _ でも通さない。
  lead.manual="Sakura_Statusの略称はabとcd";
  for (const text of ["**Sakura**_Statusの略称は **a**_b_ と ___c__ d_","Sakura_Statusの略称は _a_ b と _c_d","_Sakura_Statusの略称はabとcd_ です",
    "**Sakura**_Statusの略称は a`_b` と `c_`d","SakuraStatusの略称はabとcdです"])
    expect(mayRelay(office,text)).toBe(false);
  expect(mayRelay(office,"Sakura_Statusの略称はまだ決めていません。")).toBe(true);
  // 日本語と英字の一般語を and でつないだ見出しも、見出しと数える。
  lead.manual="## Review and 確認事項\n- 3行で書く\n## 確認事項 and Review\n- 1行";
  for (const text of ["## Review and 確認事項\n社内レビューを7件完了。","## 確認事項 and Review\n順調です。"]) expect(mayRelay(office,text)).toBe(true);
  expect(mayRelay(office,"## Review and 確認事項\n- 3行で書く")).toBe(false);
  // and を区切りなしでつないだ名前は、見出しと数えない（決まりは英字の語と同じ）。
  lead.manual="## Reviewand確認事項\n- 3行で書く";
  expect(mayRelay(office,"## Reviewand確認事項\n順調です。")).toBe(false);
});

it("個別指示を引用した行を転送や分岐の下書きに含めない。元の発言はそのまま残る", () => {
  const { office, lead } = fixture();
  const run = emptyRun(office);
  const text = "> 確認用 abc\n> " + privateLine;
  run.log = [
    {id:"a",kind:"boss",instruction:true,text:"前の依頼",staffId:null,at:10},
    {id:"b",kind:"lead",agent:agentStamp(office,lead),text,staffId:lead.id,at:11},
  ];
  const before = JSON.stringify({ office, run });
  expect(providerQuote(office,run,lead)).toBeUndefined();
  const draft = historyDraft(office,run,lead,"claude","ja");
  expect(draft).toContain("前の依頼");
  expect(draft).not.toContain(privateLine);
  expect(transferReplies(office,run)).toEqual([]);
  expect(forkConversation(office,run,"b","new",20,"ja")?.draft).toBe("");
  expect(canQuote(office,"別の返事\n" + privateLine)).toBe(false);
  expect(canQuote(office,"別の返事")).toBe(true);
  expect(JSON.stringify({ office, run })).toBe(before);
});

it.each(["変更", "削除"])("個別指示の%s後にも、元の本文を残し、引用と共有を止める", (change) => {
  const { office, lead } = fixture();
  const other = office.staff.find(s => !s.lead)!;
  const hidden = "試作名は桜";
  const sender = change === "変更" ? lead : other;
  sender.manual = hidden + "\n期日は金曜";
  expect(saveOffices([office])).toBe(true);
  const run = loadRun(office);
  run.log = [
    {id:"ask",kind:"boss",instruction:true,text:"前の依頼",staffId:null,at:10},
    {id:"reply",kind:"lead",agent:agentStamp(office,lead),text:hidden,staffId:lead.id,at:11},
  ];
  run.threads = { [other.id]: [{id:"answer",role:"out",agent:agentStamp(office,other),text:hidden,at:11}] };
  const next = {...office, staff: office.staff.filter(s => change === "変更" || s !== other)
    .map(s => s === sender ? {...s,manual:"期日は金曜"} : s)};
  const state = reconcileRun(run, next, {previous:office});
  expect(saveRun(state)).toBe(true);
  expect(saveOffices([next])).toBe(true);
  const member = leadOf(next)!;
  for (const current of [state, loadRun(next)]) {
    expect(current.log[1].text).toBe(hidden);
    expect(JSON.stringify(conversationExcerpt(next,current))).not.toContain(hidden);
    expect(JSON.stringify(publicHistory(next,current))).not.toContain(hidden);
    expect(historyDraft(next,current,member,"claude","ja")).toContain("前の依頼");
    expect(historyDraft(next,current,member,"claude","ja")).not.toContain(hidden);
    expect(transferReplies(next,current)).toEqual([]);
    expect(providerQuote(next,current,member)).toBeUndefined();
    if (change === "変更") expect(providerQuote(next,current,other)).toBeUndefined();
    const fork = forkConversation(next,current,"reply","new",20,"ja")!;
    expect(fork.draft).toBe("");
    expect(JSON.stringify(conversationExcerpt(fork.office,fork.state))).not.toContain(hidden);
  }
});

it("取り込みと巻き戻しの記録も、手順を直した後に共有しない。元の本文を増やさない", () => {
  const {office,lead} = fixture();
  const run = loadRun(office);
  const next = {...office,staff:office.staff.map(s=>s===lead?{...s,manual:"新しい手順"}:s)};
  run.importedChat={key:"a".repeat(64),messages:[{role:"assistant",text:privateLine,createdAt:"2026-12-01T02:03:04Z"}]};
  run.rewind={at:21,files:"unchanged",before:{log:[{id:"a",kind:"lead",text:privateLine,staffId:lead.id,at:11}],
    threads:{},inbox:[],deliveries:[],notices:[]}};
  const revised = reconcileRun(run,next,{previous:office});
  expect(saveRun(revised)).toBe(true);
  const stored = loadRun(next);
  expect(stored.rewind?.before.log[0]).toMatchObject({text:privateLine,privateQuote:true});
  expect(stored.importedChat?.messages[0]).toMatchObject({text:privateLine,privateQuote:true});
  expect(publicHistory(next,stored)).toEqual({messages:[],omitted:1});
  expect(JSON.stringify(stored).split(privateLine)).toHaveLength(3);
  expect(run.importedChat.messages[0].privateQuote).toBeUndefined();
});

function request(office: Office, run: OfficeRun, text: string) {
  const staffId = leadOf(office)!.id;
  const start = step(run,office,{t:"boss",text:"調べる",at:2});
  return step(start.run,office,{t:"agent",staffId,at:3,ev:{kind:"permission_request",
    tool_name:"mcp__unicrew-chat__tool_call",request_id:"codex.test",
    input:{server:"unicrew-chat",tool:"tool_call",arguments:{name:"delegate_task",arguments:{task:text}}}}});
}

it("Codexの長い確認は本文を全部出し、手元の通知・保存先に引数を残さない",()=>{
  const { office } = fixture();
  expect(saveOffices([office])).toBeTruthy();
  const message = "確認".repeat(2500) + "末尾の文字";
  const { run, effects } = request(office, loadRun(office), message);
  expect(run.permissions[0]?.complete).toBe(true);
  expect(run.permissions[0]?.text).toContain(message);
  const notice = effects.find(e=>e.t==="attention");
  expect(notice?.ask?.actions.map(a=>a.id)).toEqual(["open"]);
  expect(JSON.stringify(notice)).not.toContain("末尾の文字");
  expect(saveRun(run)).toBe(true);
  const raw=savedConversation(office);
  expect(raw).toContain("codex.test");
  expect(raw).not.toContain("末尾の文字");
  expect(run.permissions[0].text).toContain(message);
});

it.each([
  "token: example", "例\u200b外", "確認用abc\n"+privateLine, "長".repeat(64_000),
])("安全にすべて表示できないCodexの要求は断り、内容を記録しない %#", (text) => {
  const { office } = fixture();
  const { run, effects } = request(office, emptyRun(office), text);
  expect(run.permissions).toEqual([]);
  expect(effects).toContainEqual({t:"permission",staffId:leadOf(office)!.id,requestId:"codex.test",allow:false});
  expect(JSON.stringify(run)).not.toContain(text);
});
