import type { CliEntry } from "../tauri";
import type { Provider } from "../types";
import { knownAgent } from "./agents";
import type { Reading } from "./account-usage";
import { readLimits } from "./usage";

export type UsageTarget = {
  provider: Provider; profile?: string; name?: string; key: string;
  method: "direct" | "reply" | "unsupported" | "wsl";
};
export type UsageRow = Reading & { at: number };
export type Snapshot = { at: number; rows: Reading[] };

// 環境はこの PC の既定接続か登録済みの CLI 設定。表示名が同じでも照会先を混ぜない。
export function usageTargets(profiles: CliEntry[], staff: Provider[], wsl: boolean): UsageTarget[] {
  const providers = new Set<Provider>(["codex", "claude", "grok", "antigravity", ...staff.filter(knownAgent)]);
  const targets: UsageTarget[] = [];
  for (const provider of providers) {
    if (!knownAgent(provider)) continue;
    const add = (entry?: CliEntry) => {
      const method = provider === "codex" && wsl ? "wsl" :
        provider === "codex" || (provider === "antigravity" && !entry) ? "direct" :
        provider === "claude" ? "reply" : "unsupported";
      targets.push({ provider, profile: entry?.id, name: entry?.name, method,
        key: provider + "/" + (entry?.id ?? "default") });
    };
    add();
    for (const entry of profiles) if (entry.provider === provider) add(entry);
  }
  return targets;
}

// 古い枠を新周期の残量として再利用しない。更新失敗時も、前回の出所と時刻を保つ。
export function panelRows(target: UsageTarget, limits: unknown, snapshot: Snapshot | undefined, now: number) {
  const reply = target.method === "reply" || target.method === "direct" ? readLimits(limits)
    .filter(l => (l.source ?? "claude") === target.provider && l.cliProfile === target.profile && l.at <= now)
    .map(l => ({ minutes: l.window === "five_hour" ? 300 : 10080, resetsAt: l.resetsAt,
      remaining: (1 - l.utilization) * 100, at: l.at })) : [];
  const newest = Math.max(0, ...reply.map(l => l.at));
  const direct = target.method === "direct" && snapshot && snapshot.at <= now && snapshot.at >= newest;
  const rows: UsageRow[] = direct ? snapshot.rows.map(r => ({ ...r, at: snapshot.at })) : reply;
  const current = rows.filter(r => r.resetsAt === undefined || r.resetsAt > now);
  return { rows: current, at: direct ? snapshot.at : newest, expired: current.length < rows.length, direct: !!direct };
}

export function resetIn(ms: number, ja: boolean) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const mins = Math.floor(ms / 60000);
  if (!mins) return ja ? "1分未満" : "<1m";
  const d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24, m = mins % 60;
  return [d && d+(ja ? "日" : "d"), h && h+(ja ? "時間" : "h"), !d && m && m+(ja ? "分" : "m")]
    .filter(Boolean).join(ja ? "" : " ");
}
