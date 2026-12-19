import { androidRequest, sameTarget } from "../android-preview";
import { t } from "../i18n";
import { dataAnswer, invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { jpegPreview, sharePicture } from "./visual-reply";
import { only, sameMembers, shareable, type WorkspaceTool } from "./workspace-scope";

export const DEVICE_ACTIONS=["device_list","device_open","device_close","device_screenshot"];

export async function deviceAction(tool:WorkspaceTool,members:Office[]):Promise<ToolResult> {
  const {scope,locale,call:{action,arguments:args}}=tool;
  const valid=()=>sameMembers(tool,members) && tool.settings().androidPreview===true && tool.settings().androidProposals===true;
  if (!valid()) return [false,"Android test devices and reviewed Android requests must both be enabled by the user."];
  try {
    if (action==="device_list") {
      if (!only(args,[])) return invalid();
      delete scope.devices;
      delete scope.emulator;
      const {devices,current}=await androidRequest({op:"list"});
      const key=crypto.randomUUID();
      if (!valid() || (current && !shareable(current.name,96))) return refused();
      const names=devices.filter((name)=>shareable(name,96));
      const result=await shareData(tool,t("toolReview.devices",undefined,locale),{
        devices:names,current:current ? {name:current.name,device:key} : null,
      });
      if (!result[0] || !valid()) return refused();
      scope.devices=names;
      if (current) scope.emulator={key,target:current};
      return result;
    }
    if (action==="device_open") {
      const name=args.name;
      if (!only(args,["name"]) || !shareable(name,96) || !scope.devices?.includes(name) || scope.emulator) return invalid();
      if (!await tool.review("run",t("toolReview.openDevice",undefined,locale),name) || !valid()) return refused();
      const {current}=await androidRequest({op:"open",name});
      if (!current || current.name!==name || !valid()) return refused();
      const key=crypto.randomUUID();
      scope.emulator={key,target:current};
      return dataAnswer({device:key,opening:true});
    }
    const item=scope.emulator;
    const capture=action==="device_screenshot";
    if (!only(args,["device"]) || !item || item.key!==args.device || (!capture && action!=="device_close")) return invalid();
    const {name,session,version}=item.target;
    if (!await tool.review("run",t(capture?"toolReview.captureDevice":"toolReview.closeDevice",undefined,locale),name) ||
        scope.emulator!==item || !valid()) return refused();
    if (!capture) {
      await androidRequest({op:"close",session,version});
      delete scope.emulator;
      return dataAnswer({shutdownRequested:true});
    }
    const reply=await androidRequest({op:"capture",session,version});
    if (!reply.picture || !sameTarget(item.target,reply.current) || !valid()) return refused();
    const bytes=Uint8Array.from(atob(reply.picture),(ch)=>ch.charCodeAt(0));
    const image=await createImageBitmap(new Blob([bytes],{type:"image/jpeg"}));
    try {
      const shot=jpegPreview(image,image.width,image.height,"android.jpg");
      return await sharePicture(tool,shot,{name,width:image.width,height:image.height},
        ()=>valid() && scope.emulator===item);
    } finally { image.close(); }
  } catch (error) {
    const label=["ANDROID_MISSING","ANDROID_STARTING","ANDROID_BUSY","ANDROID_UNAVAILABLE","ANDROID_CHANGED"]
      .find((v)=>v===error || (error instanceof Error && error.message===v));
    console.warn("Android の見本の状態を確認できませんでした",label ?? "ANDROID_FAILED");
    return [false,(label ?? "ANDROID_FAILED")+". Check the Android preview. Do not open or close a different device."];
  }
}
