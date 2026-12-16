import type { ChatAction } from "../shortcuts";
import { inChatComposer } from "./conversation-list";
import type { Office } from "./types";

export type Direction = "back" | "forward" | "worktree";
export type ConversationTrail = { ids: string[]; index: number; recent: string[] };
export const emptyTrail: ConversationTrail = { ids: [], index: -1, recent: [] };
const LIMIT = 100;

/** 履歴はこの窓だけ。選択できた後だけ記録し、戻って別の会話を選んだら進む先を入れ替える。 */
export function visit(trail: ConversationTrail, id: string, index?: number): ConversationTrail {
  if (trail.ids[trail.index] === id) return trail;
  const recent = [id, ...trail.recent.filter((x) => x !== id)].slice(0, LIMIT);
  if (index !== undefined && trail.ids[index] === id) return { ...trail, index, recent };
  const ids = [...trail.ids.slice(0, trail.index + 1), id].slice(-LIMIT);
  return { ids, index: ids.length - 1, recent };
}

export function destination(trail: ConversationTrail, offices: Office[], direction: Direction) {
  const current = trail.ids[trail.index];
  const live = new Map(offices.map((office) => [office.id, office]));
  if (!current || !live.has(current)) return null;
  if (direction === "worktree") {
    const previous = trail.recent.map((id) => live.get(id)).find((office) =>
      office && office.id !== current && office.worktree && office.workspace && office.workspace !== live.get(current)?.workspace);
    return previous ? { office: previous, index: undefined } : null;
  }
  const step = direction === "back" ? -1 : 1;
  for (let i = trail.index + step; i >= 0 && i < trail.ids.length; i += step) {
    const office = live.get(trail.ids[i]);
    if (office && office.id !== current) return { office, index: i };
  }
  return null;
}

// キー自体はショートカット設定が解決する。本文の編集中、端末や資料では既存の操作を優先。
export function canRunChatKey(event: KeyboardEvent, action: ChatAction) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey ||
      event.getModifierState?.("AltGraph")) return false;
  const target = event.target;
  if (target instanceof Element && target.closest(".xterm, [data-key-region=terminal], .unicrew-review, .unicrew-side, .monaco-editor")) return false;
  if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]")) {
    if (!inChatComposer(target)) return false;
    if ((action === "copyReference" || action === "branch") && target.selectionStart !== target.selectionEnd) return false;
  }
  if (action === "copyReference" && target instanceof Element && target.ownerDocument.getSelection()?.isCollapsed === false) return false;
  return true;
}
