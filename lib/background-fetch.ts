import { pauseReason, sameGrant, grantFor, type FetchGrant, type Policy, type Power, type Pause } from "./background-activity";
import type { RemoteStart } from "./worktree-origin";

export type FetchResult = "updated" | "changed" | "failed" | "busy" | "hidden" | Pause;

type Request = {
  target: FetchGrant;
  policy: Policy;
  current: () => boolean;
  power: () => Promise<Power | null>;
  plan: (workspace: string) => Promise<RemoteStart>;
  download: (workspace: string, plan: RemoteStart, policy: Policy, current: () => boolean) => Promise<void>;
};

const reasons: Record<string, FetchResult> = {
  BRANCH_SHARED: "busy", POWER_UNKNOWN: "unknown", POWER_BATTERY: "battery", POWER_SAVING: "saving",
  POWER_LOCKED: "locked", BACKGROUND_HIDDEN: "hidden", WORKTREE_REMOTE_CHANGED: "changed",
  WORKTREE_REMOTE_UNAVAILABLE: "changed",
};

// 設定を開いて取得先を表示するだけでは通信しない。予定の時刻に改めて照合する。
export async function refreshTrackingBranch(request: Request): Promise<FetchResult> {
  const { target, policy, current } = request;
  try {
    if (!policy.seconds || !current()) return "hidden";
    const pause = pauseReason(policy, await request.power());
    if (pause) return pause;
    if (!current()) return "hidden";
    const plan = await request.plan(target.workspace);
    if (!current()) return "hidden";
    if (!sameGrant(target, grantFor(target.workspace, plan))) return "changed";
    await request.download(target.workspace, plan, policy, current);
    return "updated";
  } catch (error) {
    const reason = error instanceof Error ? error.message : error;
    if (typeof reason === "string" && Object.hasOwn(reasons, reason)) return reasons[reason];
    return "failed";
  }
}

const available = () => !document.hidden && navigator.onLine !== false;

// 前回が済んでから時間を数える。休んだ回数をためず、失敗時は最大15分まで間を空ける。
export function scheduleFetch(request: Request, report: (result: FetchResult) => void) {
  const { seconds } = request.policy;
  if (!seconds) return;
  let alive = true;
  let busy = false;
  let errors = 0;
  let next = Date.now() + seconds * 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = () => alive && available() && request.current();
  const schedule = () => {
    clearTimeout(timer);
    if (!alive || busy || !available()) return;
    timer = setTimeout(tick, Math.max(0, next - Date.now()));
  };
  const tick = async () => {
    if (!alive || busy || !available()) return;
    busy = true;
    const result = await refreshTrackingBranch({ ...request, current });
    busy = false;
    if (!alive) return;
    report(result);
    if (result === "changed") {
      dispose();
      return;
    }
    errors = result === "failed" ? Math.min(6, errors + 1) : 0;
    const backoff = errors ? Math.min(900, 60 * 2 ** (errors - 1)) : result === "updated" ? 0 : 30;
    next = Date.now() + Math.max(seconds, backoff) * 1000;
    schedule();
  };
  const dispose = () => {
    alive = false;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
    window.removeEventListener("online", schedule);
    window.removeEventListener("offline", schedule);
  };
  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("online", schedule);
  window.addEventListener("offline", schedule);
  schedule();
  return dispose;
}
