// @vitest-environment node
import { expect, it } from "vitest";
import { readQuota, quotaSources, quotaProgress } from "./account-usage";

it("契約を選べるのはこのPCのCodexだけ。従量のGoogle接続は含めない",()=>{
  const rows=quotaSources([
    {provider:"codex",id:"a",name:"A",custom:true},
    {provider:"claude",id:"b",name:"B",custom:false},
    {provider:"antigravity",id:"c",name:"C",custom:false,billing:"gemini"},
  ]);
  expect(rows).toEqual([{provider:"codex"},{provider:"codex",id:"a",name:"A"},{provider:"antigravity"}]);
});

it("時刻や量を検査し、名前や付随情報は表示用の値に含めない",()=>{
  const now=1_800_000_000_000;
  const item={remaining:25,minutes:300,resetsAt:now+2*3600000};
  const rows=readQuota([{...item,info:"非公開"}],"codex",now);
  expect(rows).toEqual([item]);
  expect(quotaProgress(rows[0],now)).toBe(15);
  expect(quotaProgress(rows[0],item.resetsAt)).toBeUndefined();
  expect(quotaProgress(readQuota([{remaining:76.56}],"antigravity",now)[0],now)).toBeUndefined();
  for (const invalid of [undefined, {}, [],[null],[{remaining:"0"}],[{remaining:-10}],[{remaining:101}],
    [{remaining:NaN}],[{...item,minutes:0}],[{...item,resetsAt:now}],[{...item,minutes:1}],Array(3).fill(item)]) {
    expect(()=>readQuota(invalid,"codex",now)).toThrow();
  }
  expect(()=>readQuota([item],"antigravity",now)).toThrow();
});
