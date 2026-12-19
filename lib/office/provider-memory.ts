// T3 の会話ごとの再開位置を参考に、切り替え前の番号・位置と直近の使用量を控える。
import type { Provider } from "../types";
import type { Office, OfficeRun, Staff, StaffRuntime } from "./types";
import { agentSessionKey, knownAgent, sameSession } from "./agents";

export interface ProviderMemory {
  provider: Provider;
  cliProfile?: string;
  officeId: string;
  lead: boolean;
  sessionKey: string;
  cliSessionId: string;
  cliPlace?: string;
  onThisPc?: boolean;
  through?: string;
  contextSize?: ContextSize;
}

export type ContextSize = { used:number; limit?:number };
const count = (v:unknown):v is number => typeof v==="number" && Number.isSafeInteger(v) && v>0;
function size(used:unknown,limit?:unknown):ContextSize|undefined {
  if (!count(used)) return;
  return count(limit) ? {used,limit} : {used};
}

export function lastContext(provider:Provider, usage:unknown, latestInput?:number) {
  if (provider==="claude") return size(latestInput);
  if (provider!=="codex" || !usage || typeof usage!=="object") return;
  const raw=usage as {context_tokens?:unknown;context_limit?:unknown};
  return size(raw.context_tokens,raw.context_limit);
}

// 新しい作業に残す分を先に引く。残り1トークンにつき1バイトまで。外部の道具や画像は引用しない。
export function historyBytes(measured:ContextSize|undefined, previousBytes:number) {
  const current=size(measured?.used,measured?.limit);
  const limit=current?.limit ?? 128_000;
  const used=current?.used ?? Math.ceil(previousBytes/4);
  const work=Math.min(Math.ceil(limit/2),current?16_000:Math.max(16_000,Math.ceil(limit/4)));
  return Math.max(0,Math.min(64_000,limit-used-work));
}

function usable(item: ProviderMemory, office: Office, staff: Staff) {
  return !!item && knownAgent(item.provider) && item.officeId === office.id && item.lead === staff.lead &&
    typeof item.sessionKey === "string" && item.sessionKey.length <= 32_768 &&
    typeof item.cliSessionId === "string" && /^[^\s\u0000-\u001f\u007f]{1,512}$/u.test(item.cliSessionId) &&
    (item.onThisPc === undefined || typeof item.onThisPc === "boolean") &&
    (item.cliPlace === undefined || (typeof item.cliPlace === "string" && item.cliPlace.length <= 256)) &&
    (item.through === undefined || typeof item.through === "string") &&
    (item.cliProfile === undefined || (typeof item.cliProfile === "string" && /^[0-9a-f]{64}$/.test(item.cliProfile))) &&
    sameSession(item.sessionKey, agentSessionKey(office, { ...staff, provider:item.provider, cliProfile:item.cliProfile }));
}

export function memories(office: Office, staff: Staff, state?: StaffRuntime): ProviderMemory[] {
  return Array.isArray(state?.memories) ? state.memories.slice(0, 16).filter(item => usable(item,office,staff)) : [];
}

export function switchProvider(run: OfficeRun, before: Office, office: Office, staff: Staff, rt: StaffRuntime): StaffRuntime {
  const previous = before.staff.find(s => s.id === staff.id);
  if (!previous || run.busy || run.importedChat || run.officeId !== office.id || before.id !== office.id ||
      !office.workspace || office.workspace !== before.workspace || previous.lead !== staff.lead)
    return { ...rt, memories:undefined };
  const matches = (a:Pick<Staff,"provider"|"cliProfile">,b:ProviderMemory|Staff) =>
    b.provider===a.provider && b.cliProfile===a.cliProfile;
  if (matches(previous,staff)) return rt;
  const saved = memories(office,staff,rt);
  const restore = saved.find(entry => matches(staff,entry));
  const keep = saved.filter(entry => !matches(staff,entry) && !matches(previous,entry));
  const rows = staff.lead ? run.log : run.threads?.[staff.id];
  if (rt.sessionKey && rt.cliSessionId && !rt.forgot) {
    const item = { officeId:office.id, provider:previous.provider, cliProfile:previous.cliProfile, lead:staff.lead, sessionKey:rt.sessionKey,
      cliSessionId:rt.cliSessionId, onThisPc:rt.onThisPc, cliPlace:rt.cliPlace, through:rows?.at(-1)?.id,
      contextSize:size(rt.contextSize?.used,rt.contextSize?.limit) };
    if (usable(item,office,staff)) keep.unshift(item);
  }
  // 再開位置は同じ担当・同じ作業場所専用。CLI の実行場所と許可の再確認は通常の起動に任せる。
  return { ...rt, memories:keep.slice(0,16), started:false, before:undefined, providerTasks:undefined,
    cliSessionId:restore?.cliSessionId ?? null, cliPlace:restore?.cliPlace, onThisPc:restore?.onThisPc,
    sessionKey:restore?.sessionKey, forgot:!restore && (rt.forgot || !!rt.cliSessionId) || undefined,
    context:undefined, latestInput:undefined, contextSize:size(restore?.contextSize?.used,restore?.contextSize?.limit) };
}
