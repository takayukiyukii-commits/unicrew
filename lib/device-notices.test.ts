// @vitest-environment node
import { expect, it } from "vitest";
import { availableUpdates, claimVersionCheck, observeVersion, PressureHistory, takeVersionWarnings } from "./device-notices";
import type { CliVersionInfo } from "./tauri";

it("空きの注意は続けて不足したときだけ。読めなかった回を数えず、項目ごとに1時間は静かにする",()=>{
  const history=new PressureHistory();
  expect(history.measure({memory:true,disk:false},0)).toEqual({warnings:[],pending:true});
  expect(history.measure(undefined,1000).warnings).toEqual([]);
  expect(history.measure({memory:true,disk:1},2000).warnings).toEqual([]);
  expect(history.measure({memory:true,disk:true},3000).warnings).toEqual(["memory"]);
  expect(history.measure({memory:true,disk:true},4000).warnings).toEqual(["disk"]);
  expect(history.measure({memory:true,disk:true},3602999).warnings).toEqual([]);
  expect(history.measure({memory:true,disk:true},3603000).warnings).toEqual(["memory"]);
});
it("確認済みで実際に上がる版だけを知らせる。表示名をCLIの出力から取らない",()=>{
  const info:CliVersionInfo={name:"hidden",package:"private",current:"0.9.3",latest:"0.10.0",update_available:true};
  const rows=availableUpdates({claude:info,codex:{...info,latest:"0.9.2"}});
  expect(rows.map(r=>r.id)).toEqual(["claude"]);
  expect(JSON.stringify(rows)).not.toContain("hidden");
  for(const latest of [null,"0.9.3","v0.9.4","1.0.0\nunknown","-1.2.3"])
    expect(availableUpdates({claude:{...info,latest},codex:{...info,current:null}})).toEqual([]);
});
it("手元の接続で分かった注意は、版の直後に解消したら取り消す",()=>{
  observeVersion({id:"claude",state:"too_old",version:"1.2.3"});
  observeVersion({id:"codex",state:"bad_version",version:"4.2.1"});
  observeVersion({id:"codex",state:"ready",version:"4.2.2"});
  expect(takeVersionWarnings().map(r=>r.id)).toEqual(["claude"]);
  expect(takeVersionWarnings()).toEqual([]);
});
it("問い合わせ時刻は窓の再起動をまたいで24時間に一度。数値の破損や時計を戻した場合も回復できる",()=>{
  let last:string|null=null;
  const store={getItem:()=>last,setItem:(_:string,v:string)=>{last=v;}};
  expect(claimVersionCheck(store,1000)).toBe(true);
  expect(claimVersionCheck(store,86400999)).toBe(false);
  expect(claimVersionCheck(store,86401000)).toBe(true);
  last="NaN";
  expect(claimVersionCheck(store,12345)).toBe(true);
  expect(claimVersionCheck(store,1000)).toBe(true);
});
