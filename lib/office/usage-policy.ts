// 明細に残すのは選択したモデル名まで。CLI の既定や複数モデルの合算から、実際のモデル名を推測しない。
import { PROVIDER_LABELS, type Provider } from "../types";
import { isExtraModel, isModelChoice } from "./model-options";

export function selectedModel(provider: Provider | undefined, raw: unknown) {
  if (!provider || typeof raw !== "string" || raw.length > 128 || isExtraModel(raw) ||
      raw === "codex-default" || raw === "live:default" || raw === provider + ":" ||
      !isModelChoice({model:raw}, provider)) return;
  return raw;
}

export function usageSelector(row: {provider?:Provider; model?:string; selection?:string}) {
  return (row.provider ?? "") + "|" + (row.selection ?? row.model ?? "");
}

export function validSelector(key: unknown): key is string {
  if(typeof key !== "string" || key.length > 150)return false;
  if(key === "|")return true;
  const parts=key.split("|");
  if(parts.length!==2||!Object.hasOwn(PROVIDER_LABELS,parts[0]))return false;
  return !parts[1]||!!selectedModel(parts[0] as Provider,parts[1]);
}

export const retentionDays=[1,7,30,90,180,365,0] as const;
export type Retention=typeof retentionDays[number];
export function keptDays(value: unknown): value is Retention {
  return retentionDays.some(days=>days===value);
}

export function retained<T extends {at:number}>(rows:T[], now:number, days:Retention){
  if(days===0)return rows;
  const after=now-days*86400000;
  return rows.filter(row=>row.at>after);
}
