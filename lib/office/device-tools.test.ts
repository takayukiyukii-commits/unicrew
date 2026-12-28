// @vitest-environment node
import { expect, it } from "vitest";
import { readReply } from "../android-preview";
const current = {name:"Small",session:"ucabba",version:2};

it("撮影は同じ起動と直前の状態に限り、画像は撮影への応答だけで返す",()=>{
  const reply = {devices:[],current,picture:"/9j/test"};
  const req = {op:"capture",session:current.session,version:2} as const;
  expect(readReply(reply,req)).toBe(reply);
  expect(()=>readReply(reply,{...req,version:1})).toThrow("ANDROID_CHANGED");
  expect(()=>readReply(reply,{...req,session:"uc4444"})).toThrow("ANDROID_CHANGED");
  expect(()=>readReply({...reply,picture:"file:///tmp/a"},req)).toThrow("ANDROID_CHANGED");
  expect(()=>readReply(reply,{op:"list"})).toThrow("ANDROID_CHANGED");
});

it("終了要求で接続先が残っているときは終了扱いしない",()=>{
  const req = {op:"close",session:current.session,version:2} as const;
  expect(()=>readReply({devices:[],current},req)).toThrow("ANDROID_CHANGED");
  expect(readReply({devices:[],current:null},req).current).toBeNull();
});
