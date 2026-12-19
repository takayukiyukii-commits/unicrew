import { expect, it } from "vitest";
import { PreviewDesk, previewUrl } from "./preview-desk";
import { previewRequest } from "./preview-tools";
import { webWidth } from "../web-display";

it("依頼用アドレスの形式と共有できる内容を両方確認する",()=>{
  for(const invalid of ["file:///test","javascript:void(0)","http://tauri.localhost/a","https://x:y@sample.test/",
    "https://sample.test/#access_token=abc","https://sample.test/?code=a","http://example.test/?session=abc"]){
    expect(previewUrl(invalid)).toBeUndefined();
  }
  expect(previewUrl("http://localhost:3000/page?q=1")?.pathname).toBe("/page");
});

it("通常ページを登録できず依頼用を4枚まで持ち、閉じたタブ番号は再利用しない",()=>{
  const desk=new PreviewDesk();
  const url=new URL("https://example.test/");
  const first=desk.add(url)!;
  for(let i=0;i<3;i++) expect(desk.add(url)).toBeTruthy();
  expect(desk.add(url)).toBeUndefined();
  expect(first.page).toMatchObject({profile:"private",assisted:true});
  expect(desk.focus(first)).toBe(true);
  first.status({url:"https://example.test/other",back:true,forward:false});
  expect(first.summary().url).toBe("https://example.test/other");
  const revision=first.revision;
  first.status({url:"https://different.test/",back:true,forward:false});
  expect(first.revision).toBeGreaterThan(revision);
  expect(first.summary().url).toBeNull();
  desk.close(first);
  expect(desk.byId(first.key)).toBeUndefined();
  expect(desk.focus(first)).toBe(false);
  expect(desk.add(url)?.key).not.toBe(first.key);
  desk.clear();
  expect(desk.byId(undefined)).toBeUndefined();
});

it("タブに対する操作の引数を混ぜない",()=>{
  for(const [name,args] of [
    ["resize",{width:1200,fit:true}],["resize",{width:32}],["resize",{width:2401}],["resize",{fit:false}],
    ["act",{op:"click",selector:"a",value:"yes"}],["act",{op:"fill",selector:"#q"}],
    ["act",{op:"fill",selector:"#q",value:"token: private"}],["act",{op:"fill",selector:"#q",value:"hi",code:"x"}],
    ["wait_for",{}],["wait_for",{text:"ok",seconds:40}],["dialog",{ticket:"1",accept:false,text:"ok"}],
    ["navigate",{mode:"reload",url:"https://example.test"}],["navigate",{mode:"go",url:"file:///example"}],
    ["close",{}],["snapshot",{image:"ok"}],["recording_start",{keys:true}],
  ] as const) expect(previewRequest("preview_"+name,args)).toBeUndefined();
  expect(previewRequest("preview_dialog",{ticket:"12",accept:true,text:"OK"})).toMatchObject({action:"answer"});
  expect(previewRequest("preview_wait_for",{selector:"#q"})).toMatchObject({action:"wait"});
  expect(previewRequest("preview_recording_start",{clicks:true})).toEqual({clicks:true,keys:false});
  expect(previewRequest("preview_resize",{width:786})).toEqual({width:786});
  expect(webWidth({customWidth:786,size:"fit",theme:"system",zoom:1},1.5)).toBe(524);
});
