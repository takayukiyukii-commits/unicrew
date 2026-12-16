/**
 * 取りまとめ役の返事に付ける「○秒作業しました」の見せ方（T3 Code の道具の見せ方3段にあたる）。
 * all＝開いた状態で全部／errors＝たたんで、失敗した道具だけ外に出す（既定）／none＝作業の行を出さない（失敗だけは出す）
 */
import type { Locale } from "../i18n";
import type { OfficeRun } from "./types";

export type ToolView = "all" | "errors" | "none";
export const TOOL_VIEWS: readonly ToolView[] = ["all", "errors", "none"];
const KEY = "unicrew.office.toolView.v1";

type KV = Pick<Storage, "getItem" | "setItem">;

export function loadToolView(store: KV | null = typeof window === "undefined" ? null : window.localStorage): ToolView {
  try {
    const v = store?.getItem(KEY);
    return v === "all" || v === "none" ? v : "errors";
  } catch {
    return "errors";
  }
}

export function saveToolView(view: ToolView, store: KV | null = typeof window === "undefined" ? null : window.localStorage): boolean {
  try {
    store?.setItem(KEY, view);
    return !!store;
  } catch {
    return false;
  }
}

/**
 * いま動いている仕事を頼んだ時刻（利用者の指示か、受け箱の相談）。無ければ undefined。
 * まだ渡していない（預かっている）分と、作業中に足した一言では数え直さない。
 */
export function askedAt(run: Pick<OfficeRun, "log" | "inbox" | "pending">): number | undefined {
  const held = [...(run.pending ?? [])];
  const asks = [...run.log.filter((m) => m.kind === "boss" && !m.steering), ...run.inbox.filter((q) => q.text)]
    .sort((a, b) => b.at - a.at);
  return asks.find(({ text }) => {
    const waiting = held.findIndex((item) => item.includes(text));
    if (waiting < 0) return true;
    held.splice(waiting, 1);
    return false;
  })?.at;
}

/**
 * 経過時間の数え始め。まだ返事の無い依頼なら頼んだ時刻から（最初の文字が届いた所で時計が戻らない）。
 * 返事をした後の続きの作業は、その作業が始まった時刻から。
 */
export function workSince(asked: number | undefined, replied: number | undefined, turnAt: number | null | undefined) {
  return asked !== undefined && asked > (replied ?? 0) ? asked : turnAt ?? asked;
}

/** かかった時間を短く言う（1分未満は秒、1時間未満は分と秒、それ以上は時間と分） */
export function formatWorkTime(ms: number, locale: Locale): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  const ja = locale !== "en";
  if (sec < 60) return ja ? `${sec}秒` : `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) {
    const s = sec % 60;
    return ja ? (s ? `${min}分${s}秒` : `${min}分`) : s ? `${min}m ${s}s` : `${min}m`;
  }
  const h = Math.floor(min / 60);
  const m = min % 60;
  return ja ? (m ? `${h}時間${m}分` : `${h}時間`) : m ? `${h}h ${m}m` : `${h}h`;
}
