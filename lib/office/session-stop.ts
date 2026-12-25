import { agentStop, forceAgentStop } from "../tauri";

export const STOP_GRACE_MS = 4_000;
export const STOP_CONFIRM_MS = 8_000;

type Phase = "waiting" | "slow" | "forcing" | "failed";
export type PendingStop = Readonly<{ officeId: string; staffId: string; name: string; phase: Phase }>;
type Attempt = {
  ticket: PendingStop;
  timer?: ReturnType<typeof setTimeout>;
  /** 終了を確かめられたときだけ呼ぶ（時間切れ・失敗では呼ばない） */
  onStopped?: () => void;
  /** 終了を確かめられなかった（失敗）ときに1回だけ呼ぶ。そのあと強制終了で止まれば onStopped も呼ぶ */
  onFailed?: () => void;
};

// この窓で停止を依頼した接続だけを保持する。会話を切り替えても残し、保存・復元はしない。
const attempts = new Map<string, Attempt>();
const watchers = new Set<() => void>();
let snapshot: readonly PendingStop[] = [];

function publish() {
  snapshot = Array.from(attempts.values(), (item) => item.ticket);
  for (const watch of watchers) watch();
}

export function watchStops(watch: () => void) {
  watchers.add(watch);
  return () => { watchers.delete(watch); };
}

export function currentStops() { return snapshot; }
export function hasPendingStop(officeId: string) { return snapshot.some((item) => item.officeId === officeId); }

function update(item: Attempt, phase: Phase) {
  clearTimeout(item.timer);
  item.ticket = { ...item.ticket, phase };
  publish();
}

async function request(wire: string, item: Attempt, force: boolean) {
  if (attempts.get(wire) !== item) return;
  const ticket = item.ticket;
  try {
    if (force) await forceAgentStop(wire);
    else await agentStop(wire);
  } catch (error) {
    if (attempts.get(wire) !== item) return;
    console.warn("AI の終了を確認できませんでした", error);
    // 先の試みの失敗で、進行中の強制停止の表示を戻さない。
    if (item.ticket === ticket || (!force && item.ticket.phase === "slow")) {
      update(item, "failed");
      const failed = item.onFailed;
      item.onFailed = undefined;
      failed?.();
    }
    return;
  }
  // どちらの終了確認も有効。ただし古い接続への返事で新しい仕事を解放しない。
  if (attempts.get(wire) !== item) return;
  clearTimeout(item.timer);
  attempts.delete(wire);
  publish();
  item.onStopped?.();
}

/** 起動・送信が詰まっている時間も含め、停止を頼んだ時点から待つ。 */
export function trackStop(officeId: string, staffId: string, name: string, wire: string, previous: Promise<void>, onStopped?: () => void, onFailed?: () => void) {
  if (attempts.has(wire)) return;
  const item: Attempt = { ticket: { officeId, staffId, name, phase: "waiting" }, onStopped, onFailed };
  attempts.set(wire, item);
  item.timer = setTimeout(() => update(item, "slow"), STOP_GRACE_MS);
  const normal = () => request(wire, item, false);
  void previous.then(normal, normal);
  publish();
}

/** 表示した時と同じ依頼にだけ適用。新しい接続のIDを画面から受け取らない。 */
export function forceStop(ticket: PendingStop) {
  if (ticket.phase !== "slow" && ticket.phase !== "failed") return false;
  for (const [wire, item] of attempts) {
    if (item.ticket !== ticket) continue;
    update(item, "forcing");
    // 時間切れは成功扱いにしない。遅れて届く終了の返事も待ち続ける。
    item.timer = setTimeout(() => update(item, "failed"), STOP_CONFIRM_MS);
    void request(wire, item, true);
    return true;
  }
  return false;
}
