import { priceTargets, type PriceTarget } from "./pricing";
import type { UsageRow } from "./usage";
import { keptDays, retained, usageSelector, validSelector, type Retention } from "./usage-policy";

export const OPTIONS_KEY="unicrew.usage-options.v1";
export const OPTIONS_CHANGE="unicrew:usage-options";
export type UsageRule={key:string; filter?:"include"|"exclude"; alias?:PriceTarget};
export type UsageOptions={days:Retention; rules:UsageRule[]};
export const standard:UsageOptions={days:90,rules:[]};
export function defaultUsage(options:UsageOptions){
  return options.days===standard.days&&!options.rules.length;
}

export function parseOptions(raw:string|null):UsageOptions|null {
  if(raw===null)return standard;
  try{
    if(raw.length>65536)return null;
    const x=JSON.parse(raw);
    if(!x||!keptDays(x.days)||!Array.isArray(x.rules)||x.rules.length>256||
      Object.keys(x).some(k=>k!=="days"&&k!=="rules"))return null;
    const seen=new Set<string>();
    for(const row of x.rules){
      if(!row||!validSelector(row.key)||seen.has(row.key)||
        Object.keys(row).some(k=>k!=="key"&&k!=="alias"&&k!=="filter")||
        (row.filter!==undefined&&row.filter!=="include"&&row.filter!=="exclude")||
        (row.alias!==undefined&&(row.key.endsWith("|")||!priceTargets.includes(row.alias)))||
        (!row.filter&&!row.alias))return null;
      seen.add(row.key);
    }
    return x;
  }catch{return null}
}
export function readOptions(){
  try{return localStorage.getItem(OPTIONS_KEY)}
  catch{return "!"}
}

// 壊れた設定の読み込みで、長く残すように選んだ明細まで失わない。
export function usageRetention(){
  return parseOptions(readOptions())?.days??0;
}
export function updateRule(value:UsageOptions,rule:UsageRule):UsageOptions {
  const rules=value.rules.filter(row=>row.key!==rule.key);
  if(rule.filter||rule.alias)rules.push(rule);
  return {...value,rules};
}

export async function saveOptions(previous:string|null,value:UsageOptions) {
  const raw=defaultUsage(value)?null:JSON.stringify(value);
  if(!parseOptions(raw)||!parseOptions(previous))return "invalid";
  const write=()=>{
    if(readOptions()!==previous)return "changed" as const;
    if(raw===null)localStorage.removeItem(OPTIONS_KEY);
    else localStorage.setItem(OPTIONS_KEY,raw);
    window.dispatchEvent(new Event(OPTIONS_CHANGE));
    return "saved" as const;
  };
  try{return navigator.locks?await navigator.locks.request(OPTIONS_KEY,write):write()}
  catch{return "failed"}
}

// 絞り込みは元の名前に適用し、単価用の別名は集計のときだけ付ける。履歴や仕事の上限には書き戻さない。
export function usageView(rows:UsageRow[],now:number,options:UsageOptions):UsageRow[] {
  const current=retained(rows,now,options.days);
  if(!options.rules.length)return current;
  const rules=new Map(options.rules.map(row=>[row.key,row]));
  const selected=options.rules.some(row=>row.filter==="include");
  const result:UsageRow[]=[];
  for(const row of current){
    const rule=rules.get(usageSelector(row));
    if(rule?.filter==="exclude"||(selected&&rule?.filter!=="include"))continue;
    result.push(rule?.alias?{...row,priceAs:rule.alias}:row);
  }
  return result;
}
