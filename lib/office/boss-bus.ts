import type { RoutineGate } from "../routine-delivery";
import { sameTarget, type RoutineTarget } from "../routine-target";

/** ターミナルと定期実行から、表示中の会話の取りまとめ役へ指示を渡す。保存・再送は送り手が扱う。 */
export type BossDelivery = "accepted" | "notReady" | "noOffice" | "noWorkspace" | "noLead" | "empty" | "differentTarget" | "routineBusy" | "severalWindows" | "recordFailed" | "staleConversation";
type Receiver = (text: string, target?: RoutineTarget, scheduled?: RoutineGate) => BossDelivery;
let receiver: Receiver | null = null;

export function sendBossInstruction(text: string, target?: RoutineTarget, scheduled?: RoutineGate): BossDelivery {
  if (!text.trim()) return "empty";
  if (!receiver) return "notReady";
  if (target && !scheduled) return "notReady";
  return scheduled ? receiver(text, target, scheduled) : receiver(text);
}

// 手で選んだ端末の出力は一件ずつ、選んだ時の会話にだけ渡す。
// 予定の実行権は使わない。受け取り側でも開いている会話と保存済みの場所を照合する。
export type TerminalRequest = { text: string; target: RoutineTarget | null };
export function sendTerminalRequest(request: TerminalRequest, current: RoutineTarget | null): BossDelivery {
  if (!request.text.trim()) return "empty";
  if (!request.target) return "noWorkspace";
  if (!sameTarget(request.target, current)) return "differentTarget";
  if (!receiver) return "notReady";
  return receiver(request.text, request.target);
}

export function registerBossReceiver(next: Receiver): () => void {
  receiver = next;
  return () => {
    if (receiver === next) receiver = null;
  };
}
