import {beforeEach,describe,expect,it,vi} from "vitest";
import {emptyRun,step} from "./engine";
import {estimateCost,usageSummary} from "./pricing";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {appendUsage,readHistory,usageDetail,type UsageRow} from "./usage";
import {OPTIONS_KEY,parseOptions,saveOptions,standard,updateRule,usageRetention,usageView} from "./usage-options";
import {selectedModel,usageSelector} from "./usage-policy";
import {noteShortUsage,readShortUsage} from "../short-text";

const day=86400000,now=500*day;
const gpt:UsageRow={provider:"codex",selection:"gpt-6.3-astra",input:125,output:10,usd:null,at:now,cache:{read:25,write:0}};
const qwen:UsageRow={...gpt,provider:"qwen",selection:"qwen:demo(openai)",usd:1.234};
const other:UsageRow={...gpt,provider:"claude",selection:undefined,model:"sonnet",at:now-day*5};
beforeEach(()=>{localStorage.clear();vi.restoreAllMocks()});

describe("モデル別の集計",()=>{
  it("選択した版を残し、別の接続の名前や鍵らしい文字は採らない",()=>{
    const detail=usageDetail({provider:"codex",model:"sonnet",modelChoice:{model:"gpt-6.3-astra",effort:"low"}},null,125,10);
    expect(usageSelector(detail)).toBe("codex|gpt-6.3-astra");
    expect(selectedModel("claude","live:default")).toBeUndefined();
    expect(selectedModel("codex","codex-default")).toBeUndefined();
    expect(selectedModel("qwen","qwen:demo(openai)")).toBe(qwen.selection);
    expect(selectedModel("opencode","opencode:local/sk-test")).toBeUndefined();
    expect(selectedModel("codex","opencode:local/one")).toBeUndefined();
    expect(selectedModel("claude","custom:example/claude-dev")).toBeUndefined();
    expect(readHistory([{...gpt,selection:"other",priceAs:"cursor"}])).toEqual([{...gpt,selection:undefined}]);
    expect(readHistory([gpt,qwen])).toEqual([gpt,qwen]);
  });
  it("元の名前で絞ってから単価を合わせ、報告済みの金額と見積もりを分ける",()=>{
    const rates={cursor:{read:3,input:2,output:5},codex:{read:1,input:1,output:1}};
    const include=updateRule(standard,{key:usageSelector(gpt),filter:"include",alias:"cursor"});
    const both=updateRule(include,{key:usageSelector(qwen),filter:"include",alias:"cursor"});
    const rows=[gpt,qwen,other];
    const selected=usageView(rows,now,both);
    expect(selected).toHaveLength(2);
    expect(usageSummary(selected,now,7,rates).total).toEqual({input:250,output:20,reported:1.234,estimated:0.000325,unknown:0});
    expect(usageSummary(selected,now,7,rates,"claude").total).toBeNull();
    expect(usageSummary(selected,now,7,{codex:rates.codex}).total?.unknown).toBe(1);
    expect(estimateCost(gpt,rates)).toBeCloseTo(0.000135,9);
    expect(gpt).not.toHaveProperty("priceAs");
    expect(usageView(rows,now,updateRule(standard,{key:usageSelector(gpt),filter:"exclude"}))).toEqual([qwen,other]);
    expect(usageView(rows,now,updateRule(include,{key:usageSelector(gpt)}))).toEqual(rows);
  });
  it("履歴が消えても、選択した名前を全体に置き換えない",()=>{
    const options=updateRule(standard,{key:"codex|gpt-6.3-astra",filter:"include"});
    expect(usageView([qwen,other],now,options)).toEqual([]);
    expect(usageSelector({})).toBe("|");
    expect(usageView([{...qwen,selection:undefined}],now,{days:0,rules:[{key:"qwen|",filter:"exclude"}]})).toEqual([]);
  });
  it("短くした場合は次の追加で期限切れの明細だけを外し、本文と仕事の上限はそのまま",()=>{
    const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"確認",workspace:"D:/work",now:1,provider:"codex"});
    const lead=office.staff.find(s=>s.lead)!;
    lead.modelChoice={model:"gpt-6.3-astra",effort:"low"};
    const started=step({...emptyRun(office),history:[other,qwen]},office,{t:"boss",text:"試験本文",at:now-2},"ja",10000).run;
    const ev={kind:"result",subtype:"success",usage:{input_tokens:125,cached_input_tokens:25,output_tokens:10}} as const;
    const end=step(started,office,{t:"agent",staffId:lead.id,at:now,ev},"ja",10000,1).run;
    expect(started.history).toEqual([other,qwen]);
    expect(end.history).toEqual([qwen,gpt]);
    expect(end.log.find(m=>m.kind==="boss")?.text).toBe("試験本文");
    expect(end.usage).toMatchObject({inputTokens:125,outputTokens:10,tokenBudget:10000});
    expect(usageView(end.history!,now,updateRule(standard,{key:usageSelector(gpt),filter:"exclude"}))).toEqual([qwen]);
    expect(end.usage.inputTokens).toBe(125);
  });
  it("長期保存や無期限でも最大件数を超えず、変更を取り消せる",async()=>{
    const row={...other,at:now-135*day};
    const value=JSON.stringify({days:180,rules:[]});
    expect(await saveOptions(null,{days:180,rules:[]})).toBe("saved");
    expect(appendUsage([row],now,1,1,null,{},usageRetention())).toHaveLength(2);
    expect(appendUsage([row],now,1,1,null)).toHaveLength(1);
    expect(appendUsage(Array(5000).fill(row),now,1,1,null,{},0)).toHaveLength(5000);
    expect(await saveOptions(null,standard)).toBe("changed");
    expect(usageRetention()).toBe(180);
    expect(await saveOptions(value,standard)).toBe("saved");
    expect(localStorage.getItem(OPTIONS_KEY)).toBeNull();
    expect(usageRetention()).toBe(90);
  });
  it("短い文の使用量にも保管期間を適用し、本文を残さない",async()=>{
    const writer={provider:"codex",model:"gpt-6.3-astra"} as const;
    const answer={text:"残さない書きかけ",input:1,output:1,usd:0};
    expect(noteShortUsage(writer,answer,now-day*2)).toBe(true);
    await saveOptions(null,{days:1,rules:[]});
    expect(noteShortUsage(writer,answer,now)).toBe(true);
    expect(readShortUsage()).toHaveLength(1);
    expect(readShortUsage()![0].selection).toBe(writer.model);
    expect(JSON.stringify(readShortUsage())).not.toContain(answer.text);
  });
  it("壊れた設定を上書き・縮小せず、保存できないときは伝える",async()=>{
    for(const bad of [{days:0,rules:[{key:"|",alias:"codex"}]}, {days:-1,rules:[]},
      {days:7,rules:[{key:"qwen|",filter:"include"},{key:"qwen|",filter:"exclude"}]},
      {days:30,rules:[{key:"codex|gpt-demo",filter:"bad"}]}, {days:1,rules:[{key:"|",password:"unacceptable"}]}]){
      expect(parseOptions(JSON.stringify(bad))).toBeNull();
    }
    localStorage.setItem(OPTIONS_KEY,"broken");
    expect(usageRetention()).toBe(0);
    expect(await saveOptions("broken",standard)).toBe("invalid");
    expect(localStorage.getItem(OPTIONS_KEY)).toBe("broken");
    localStorage.clear();
    vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw Error("quota")});
    expect(await saveOptions(null,{days:1,rules:[]})).toBe("failed");
  });
});
