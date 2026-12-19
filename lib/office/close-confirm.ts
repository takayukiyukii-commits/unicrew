import type { AppSettings } from "../types";

export const prompts = {
  confirmThreadArchive:false,
  confirmThreadUnpin:false,
  confirmThreadDelete:true,
  confirmTerminalClose:true,
} as const;
export type Confirmation = keyof typeof prompts;
type Options=Pick<AppSettings,Confirmation>;

export function askBefore(settings:Options,key:Confirmation) {
  const value=settings[key];
  return typeof value==="boolean" ? value : prompts[key];
}

// 同じ操作で「完了」と「固定を外す」の両方が起こっても、確認は1回にまとめる。
export function movePrompt(settings:Options, before:(string|undefined)[], after?:string) {
  if (!after || before.every(v=>v===after)) return;
  const unpin=after!=="pinned" && before.includes("pinned");
  const archive=after==="archived" || after==="stored";
  if (!(unpin && askBefore(settings,"confirmThreadUnpin")) &&
      !(archive && askBefore(settings,"confirmThreadArchive"))) return;
  if (archive) return after==="stored" ? (unpin?"storeUnpin":"store") : unpin?"archiveUnpin":"archive";
  return unpin?"unpin":undefined;
}

export function confirmDelete(settings:Options, count:number, linked:boolean) {
  return count!==1 || linked || askBefore(settings,"confirmThreadDelete");
}
