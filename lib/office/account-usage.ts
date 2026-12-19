import type { CliEntry } from "../tauri";

export type QuotaSource = { provider:"codex"|"antigravity"; id?:string; name?:string };
export type Reading = { remaining:number; minutes?:number; resetsAt?:number };

export function quotaSources(profiles:CliEntry[]):QuotaSource[] {
  const saved = profiles.filter(p => p.provider === "codex").map(p => ({
    provider:"codex" as const, id:p.id, name:p.name,
  }));
  return [{provider:"codex"}, ...saved, {provider:"antigravity"}];
}

// 取り置いた残量で別の予約や会話を再開しない。日時と量が明らかな欄だけを表示する。
export function readQuota(input:unknown, provider:QuotaSource["provider"], now:number):Reading[] {
  if (!Array.isArray(input) || input.length===0 || input.length>(provider==="codex" ? 2 : 48)) throw Error("QUOTA_UNAVAILABLE");
  return input.map(item => {
    if (!item || typeof item !== "object") throw Error("QUOTA_UNAVAILABLE");
    const {remaining,minutes,resetsAt}=item;
    if (!Number.isFinite(remaining) || remaining<0 || remaining>100 ||
        (minutes!==undefined && (provider!=="codex" || !Number.isSafeInteger(minutes) || minutes<1 || minutes>527040)) ||
        (resetsAt!==undefined && (!Number.isSafeInteger(resetsAt) || resetsAt<=now || resetsAt>now+((minutes??527040)+1)*60000))) {
      throw Error("QUOTA_UNAVAILABLE");
    }
    return {remaining,minutes,resetsAt};
  });
}

export function quotaProgress(row:Reading, at:number) {
  if (!row.minutes || !row.resetsAt || row.resetsAt<=at) return;
  const elapsed=Math.max(0,1-(row.resetsAt-at)/(row.minutes*60000));
  return Math.round(100-row.remaining-elapsed*100);
}
