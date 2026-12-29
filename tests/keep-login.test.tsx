import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopGate, readDesktopAccess } from "@/components/DesktopGate";
import { DevicesPanel } from "@/components/DevicesPanel";
import { disconnect, hideDevices, ownerStatus, refreshOwner, showDevices } from "@/lib/office/owner-link";
import { setLocale, t } from "@/lib/i18n";
import type { UnicrewUpdate } from "@/lib/use-unicrew-update";
import ja from "@/lib/messages/ja/common.json";
import en from "@/lib/messages/en/common.json";

const stub = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke:stub,
}));
vi.mock("@tauri-apps/api/event", () => ({listen:async () => () => {}}));
let mode:string, failure:string, calls:string[], host:HTMLDivElement, root:Root;
const update={} as UnicrewUpdate;
const render = async () => {
  await act(async () => root.render(<DesktopGate update={update}><b>作業中</b><DevicesPanel/></DesktopGate>));
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("__TAURI_INTERNALS__",{invoke:stub});
  HTMLDialogElement.prototype.showModal=function(){ this.open=true; };
  HTMLDialogElement.prototype.close=function(){ this.open=false; };
  host=document.body.appendChild(document.createElement("div"));
  root=createRoot(host);
  mode="kept";
  failure="";
  calls=[];
  localStorage.clear();
  setLocale("ja");
  stub.mockImplementation(async (cmd, args) => {
    if(cmd==="desktop_access")return {mode,signedOut:mode==="required"};
    if(cmd!=="owner_link")return null;
    const action=args.request.action;
    calls.push(action);
    if(action==="info")return {available:true,supported:true,signed:mode==="kept",kept:mode==="kept",host:"pc"};
    if(action==="poll"){
      if(failure)throw Error(failure);
      return {phase:"paired",kept:true,host:"pc",grants:[],expires:"2027-12-28T00:00:00Z",
        limits:{askOnly:false,outside:true,remote:"control"}};
    }
    return true;
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  hideDevices();
  await disconnect(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("kept の再起動では番号を発行せず、期限の代わりに保持の案内を出す",async()=>{
  await expect(readDesktopAccess()).resolves.toMatchObject({mode:"kept"});
  await render();
  expect(host.textContent).toContain("作業中");
  expect(calls.filter(x=>x==="poll")).toHaveLength(1);
  await act(async()=>{await showDevices()});
  expect(host.querySelector("[data-owner-expiry]")?.textContent).toBe("この PC では、サインインしたままです");
  expect(calls).not.toContain("share");
  expect(calls).not.toContain("begin");
  expect(JSON.stringify(localStorage)).not.toMatch(/proof|kept/);
});
it.each(["CONNECTION_OFFLINE","CONNECTION_DISABLED","CONNECTION_REFUSED"])("保持中の %s は端末画面内だけで伝え、再確認で消す",async error=>{
  failure=error;
  await render();
  expect(host.textContent).toContain("作業中");
  expect(ownerStatus().profile).toMatchObject({kept:true,phase:"paired"});
  expect(host.querySelector("[data-owner-active]")).toBeNull();
  await act(async()=>{await showDevices()});
  expect(host.textContent).toContain("UNIHUB につながりません");
  expect(host.querySelector("[data-device-logout]")).toBeTruthy();
  failure="";
  await act(async()=>{await refreshOwner(true)});
  expect(host.textContent).not.toContain("UNIHUB につながりません");
});
it("確認中は1秒後に知らせ、裏で外されたPCは1分以内に覆う",async()=>{
  vi.useFakeTimers();
  mode="checking";
  await render();
  expect(host.textContent).not.toContain("作業中");
  expect(host.textContent).not.toContain("サインインを確かめています");
  await act(async()=>{await vi.advanceTimersByTimeAsync(1100)});
  expect(host.textContent).toContain("サインインを確かめています…");
  mode="kept";
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000)});
  expect(host.textContent).toContain("作業中");
  mode="required";
  await act(async()=>{await vi.advanceTimersByTimeAsync(60000)});
  expect(host.querySelector("[data-desktop-login]")?.textContent).toContain("この PC はサインアウトされています");
  expect(ownerStatus().profile).toBeUndefined();
  expect(calls).not.toContain("signout");
});
it("日英の保持・解除・保管庫の案内がそろい、12時間の断定をしない",()=>{
  expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort());
  for(const lang of [ja,en]){
    for(const key of ["devices.kept","devices.signedOut","devices.keptOffline","devices.noVault","login.restoring"]){
      expect(lang).toHaveProperty([key]);
    }
    for(const key of ["devices.login","login.privacy","signals.how"] as const){
      expect(lang[key]).not.toMatch(/12\s*(時間|hours)/);
    }
    // 保存したサインインにも終わりがある（1年・20台）。「サインアウトするまで続く」と約束しない
    for(const key of ["devices.login","login.privacy","devices.signedOut"] as const){
      expect(lang[key]).not.toMatch(/サインアウトするまで|until you sign out/);
      expect(lang[key]).toMatch(/1年.*20台|a year.*20 PCs/);
      // 20台を超えたとき、切れるのはいま使っている PC ではない
      expect(lang[key]).toMatch(/長く使っていない PC から|longest time/);
    }
  }
  expect(t("login.privacy")).toContain("共用の PC");
});

it("サインアウト後に届いた info で登録を戻さない",async()=>{
  let resume!:()=>void;
  stub.mockImplementation(async(cmd,args)=>{
    if(cmd==="owner_link"&&args.request.action==="info")return new Promise(resolve=>{resume=()=>resolve({signed:true,host:"old",kept:true})});
    if(cmd==="owner_link"&&args.request.action==="poll")throw "CONNECTION_OFFLINE";
  });
  const opening=showDevices();
  await vi.waitFor(()=>expect(resume).toBeDefined());
  await disconnect(true);
  resume();
  await opening;
  expect(ownerStatus().profile).toBeUndefined();
});
it("圏外でのサインアウトと消去失敗を区別する",async()=>{
  let reason="CONNECTION_OFFLINE";
  stub.mockImplementation(async(cmd,args)=>{if(cmd==="owner_link"&&args.request.action==="signout")throw reason});
  await disconnect(true);
  expect(ownerStatus().error).toContain("この PC ではサインアウトしました");
  reason="CONNECTION_VAULT";
  await disconnect(true);
  expect(ownerStatus().error).toContain("この PC のサインインを消せませんでした");
});
it("保管できない PC の期限切れで保持を約束しない",async()=>{
  mode="required";
  stub.mockImplementation(async(cmd,args)=>{
    if(cmd==="desktop_access")return {mode:"required"};
    if(cmd==="owner_link"&&args.request.action==="info")return {available:true,noVault:true,signed:false};
    if(cmd==="owner_link"&&args.request.action==="poll")throw "CONNECTION_SIGNED_OUT";
  });
  await render();
  await act(async()=>{await showDevices();await refreshOwner(true)});
  const content=host.querySelector("[data-desktop-login]")?.textContent;
  expect(content).toContain("サインインの期限が切れました（最長12時間）");
  expect(content).not.toContain("サインアウトするまで続きます");
});
it("保管できない Linux では、入れれば残せる部品の名前まで出す",async()=>{
  mode="required";
  stub.mockImplementation(async(cmd,args)=>{
    if(cmd==="desktop_access")return {mode:"required"};
    if(cmd==="owner_link"&&args.request.action==="info")return {available:true,noVault:true,signed:false};
  });
  for(const [os,named] of [["Linux x86_64",true],["Win32",false],["MacIntel",false]] as const){
    vi.spyOn(navigator,"platform","get").mockReturnValue(os);
    await render();
    const content=host.querySelector("[data-desktop-login]")?.textContent;
    expect(content).toContain("アプリを開くたびにサインインが要ります");
    expect(content?.includes("libsecret-tools")).toBe(named);
    await act(async()=>root.unmount());
    root=createRoot(host);
  }
});
