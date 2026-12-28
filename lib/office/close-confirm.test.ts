// @vitest-environment node
import { it, expect } from "vitest";
import { applyResets, plannedResets } from "../settings-registry";
import { syncLiveSettings } from "../settings-store";
import type { AppSettings } from "../types";
import { askBefore, confirmDelete, movePrompt, prompts } from "./close-confirm";

it("既定で確認するのは削除と端末終了。壊れた値は確認を省かない",()=>{
  expect(askBefore({}, "confirmTerminalClose")).toBe(true);
  expect(askBefore({confirmTerminalClose:false},"confirmTerminalClose")).toBe(false);
  expect(askBefore({confirmTerminalClose:0 as never},"confirmTerminalClose")).toBe(true);
  expect(confirmDelete({},1,false)).toBe(true);
  const skip={confirmThreadDelete:false};
  expect(confirmDelete(skip,1,false)).toBe(false);
  expect(confirmDelete(skip,2,false)).toBe(true);
  expect(confirmDelete(skip,1,true)).toBe(true);
  expect(movePrompt({},["pinned"],"archived")).toBeUndefined();
});

it("まとめて整理するときも対象の操作を合わせて確認する",()=>{
  const all={confirmThreadUnpin:true,confirmThreadArchive:true};
  expect(movePrompt(all,["pinned","normal"],"archived")).toBe("archiveUnpin");
  expect(movePrompt(all,["pinned"],"stored")).toBe("storeUnpin");
  expect(movePrompt(all,["pinned"],"later")).toBe("unpin");
  expect(movePrompt(all,["pinned"],"normal")).toBe("unpin");
  expect(movePrompt(all,["pinned"],"pinned")).toBeUndefined();
  expect(movePrompt(all,[undefined],"archived")).toBe("archive");
  expect(movePrompt({confirmThreadUnpin:true},["normal"],"stored")).toBeUndefined();
  expect(movePrompt({confirmThreadUnpin:true},["pinned"],"stored")).toBe("storeUnpin");
  expect(movePrompt(all,["archived"],"archived")).toBeUndefined();
});

it("別窓と設定のリセットは4操作だけを変更し、終了キーや契約を残す",()=>{
  const initial:AppSettings={authMode:"subscription",showActivity:false,confirmQuit:"double-click"};
  const updates=Object.fromEntries(Object.entries(prompts).map(([key,v])=>[key,!v]));
  const next=syncLiveSettings(initial,{...initial,...updates});
  expect(next).toEqual({...initial,...updates});
  const reset=plannedResets(next,"general").filter(row=>Object.hasOwn(prompts,row.id));
  expect(reset).toHaveLength(4);
  expect(applyResets(next,reset)).toEqual(initial);
});
