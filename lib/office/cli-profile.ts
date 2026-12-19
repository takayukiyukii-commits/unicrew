import type { Office, Staff } from "./types";
import type { CliEntry, CliProvider } from "../tauri";
import { validStartup } from "./cli-startup";

export function profileProvider(provider:string): provider is CliProvider {
  return provider==="codex" || provider==="claude" || provider==="antigravity";
}
export function validProfile(id:unknown):id is string {
  return typeof id==="string" && /^[a-f0-9]{64}$/.test(id);
}

export function validGoogleProject(project:string, location:string):boolean {
  return /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) &&
    (location==="global" || (location.length>=4 && location.length<=35 && /^[a-z][a-z0-9-]*-[a-z0-9-]*[0-9]$/.test(location)));
}

export function availableCliEntries(input:unknown):CliEntry[]{
  if(!Array.isArray(input)||input.length>16||input.some(p=>!p||!validProfile(p.id)||
    (p.provider==="antigravity" ? p.custom || !["gemini","platform"].includes(p.billing) : p.billing!==undefined)||
    !profileProvider(p.provider)||!validStartup(p.provider,p.startup)||typeof p.name!=="string"||p.name.trim()!==p.name||
    !/^[\p{L}\p{N} ._・（）()-]{1,24}$/u.test(p.name)||typeof p.custom!=="boolean")||
    new Set(input.map(p=>p.id)).size!==input.length)throw Error("CLI_PROFILE_UNAVAILABLE");
  return input.map(({id,name,provider,custom,billing,startup})=>({
    id,name,provider,custom,...(billing && {billing}),...(startup?.length && {startup:[...startup]}),
  }));
}

// 同じ AI に複数の設定先があれば、明示された担当を優先する。担当を絞れないときは別の設定へ送らない。
export function chosenProfile(office:Office,staff:Staff,provider:string): {id?:string}|undefined {
  const matches=staff.provider===provider?[staff]:office.staff.filter(s=>s.provider===provider);
  if(!matches.length||new Set(matches.map(s=>s.cliProfile)).size!==1)return;
  const id=matches[0].cliProfile;
  if(id===undefined)return {};
  // 料金の生じる接続への照会や別会話の開始を AI が自分で選ぶことはできない。
  if(provider!=="antigravity"&&validProfile(id)&&profileProvider(provider))return {id};
}
