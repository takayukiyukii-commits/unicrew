import type { AttentionAction, AttentionAsk } from "./attention";
import { t } from "./i18n";
import { notify } from "./notices";

// 行き先はこの窓のメモリだけに置く。本文、フォルダ、入力する命令は持たない。
export type WorkTarget =
  | { kind: "chat"; id: string; staffId: string }
  | { kind: "classic"; id: string }
  | { kind: "terminal"; id: string };

const lifetime = 12 * 60 * 60 * 1000;
export class WorkDestinations {
  private targets = new Map<string, { target: WorkTarget; at: number }>();

  put(tag: string, target: WorkTarget, at = Date.now()) {
    this.targets.delete(tag);
    this.targets.set(tag, { target, at });
    while (this.targets.size > 100) this.targets.delete(this.targets.keys().next().value!);
  }

  find({ tag, action }: AttentionAction, at = Date.now()): WorkTarget | null {
    if (action !== "" && action !== "open") return null;
    const saved = this.targets.get(tag);
    if (saved && at >= saved.at && at - saved.at < lifetime) return saved.target;
    this.targets.delete(tag);
    return null;
  }
}

const destinations = new WorkDestinations();
type Host = { open: (target: WorkTarget) => boolean; visible: (target: WorkTarget) => boolean };
let host: Host | undefined;

export function registerWorkJumps(next: Host) {
  host = next;
  return () => { if (host === next) host = undefined; };
}

export function openWorkNotice(action: AttentionAction) {
  if (action.action !== "" && action.action !== "open") return;
  const target = destinations.find(action);
  if (!target || !host?.open(target)) notify({ kind: "error", body: t("attention.noLongerHere") });
}

/** 通知本文と「開く」には移動先だけを結びつける。承認・実行は別経路。 */
export function workNotice(target: WorkTarget, title: string, looking: boolean, ask?: AttentionAsk): AttentionAsk {
  const label = t(target.kind === "terminal" ? "attention.openTerminal" : "attention.openConversation");
  const tag = ask?.tag ?? "notice:" + crypto.randomUUID();
  destinations.put(tag, target);
  if (host && (!looking || !host.visible(target))) {
    notify({
      key: "work:" + JSON.stringify(target), body: title, timeoutMs: 12000,
      actions: [{ label, primary: true, run: () => openWorkNotice({ tag, action: "open" }) }],
    });
  }
  return ask ?? { tag, actions: [{ label, id: "open" }] };
}
