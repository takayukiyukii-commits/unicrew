/**
 * 添付つきの依頼を送ったあと、受け取ったと確かめるまで、文と添付をこの会話・この相手の分だけ手元に残す。
 * - 保存はしない（アプリを閉じると消える。今までの「添付は窓を開いている間だけ」を、送った依頼の結果が分かるまでに広げただけ）。
 * - ここからは送らない。届いたか分からない・送らなかった記録は、本人が添付の窓で送信先と中身を確かめ、
 *   「確かめた」を押してから送ったときだけ送る（自動で送り直さない）。
 * - 別の会話・別の相手・同じ担当枠でも別の AI の窓には出さない。
 * - 依頼ごとに番号で持つ（先の依頼の結果で、あとの依頼の控えを消さない）。
 *
 * 状態：sending（受け付けた・まだ書いていない）→ writing（CLI へ書いている）→ written（書き終えた・受け取りは未確認）。
 * written は、書いた接続のその番の結果が成功で返ったときだけ受け取ったとして消す（ほかの番・一般の知らせは数えない）。
 * 本人に見せるのは unknown（書き始めたあとに失敗・停止した＝届いたか分からない）と unsent（書く前に止めた・取り消した）。
 */
import { useSyncExternalStore } from "react";
import type { Attachment } from "./attachments";

export type KeptState = "sending" | "writing" | "written" | "unknown" | "unsent";

export interface KeptAttachment {
  id: string;
  officeId: string;
  staffId: string;
  /** 受け付けたときの AI と接続（同じ担当枠で AI・CLI の接続を替えたら見せない。keptAgent で作る） */
  provider: string;
  text: string;
  files: readonly Attachment[];
  /** 取りまとめ役あてのとき、送ったときに答えていた質問（null＝質問への答えではない新しい指示）と、その質問の文（短く） */
  ask?: { id: string | null; text: string };
  state: KeptState;
  /** writing・written のとき、書いた接続 */
  wire?: string;
  at: number;
}

const kept = new Map<string, KeptAttachment>();
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const update = (id: string, change: (item: KeptAttachment) => KeptAttachment | undefined) => {
  const item = kept.get(id);
  if (!item) return;
  const next = change(item);
  if (next === item) return;
  if (next) kept.set(id, next); else kept.delete(id);
  notify();
};
const of = (officeId: string, staffId: string) => [...kept.values()].filter((k) => k.officeId === officeId && k.staffId === staffId);

/** 控えを結び付ける AI の印（AI の種類と CLI の接続。同じ種類でも接続が違えば別の相手） */
export function keptAgent(staff: { provider: string; cliProfile?: string }): string {
  return staff.cliProfile ? staff.provider + "#" + staff.cliProfile : staff.provider;
}

/** 控えに残す質問の文の長さ（見分けるための引用に使う。全文は保存しない） */
export const KEPT_ASK_MAX = 400;
const QUOTE = 80;
/**
 * 送ったときの質問と、いま表示している質問の引用。先頭が同じで切り口では見分けられないときは、
 * 違いが始まる所の少し前から引用する（2つが同じ文に見えないように）。
 */
export function askQuotes(before: string, now: string): [string, string] {
  const a = Array.from(before), b = Array.from(now);
  const cut = (chars: string[], from: number) =>
    (from > 0 ? "…" : "") + chars.slice(from, from + QUOTE).join("") + (chars.length > from + QUOTE ? "…" : "");
  if (before === now || a.slice(0, QUOTE).join("") !== b.slice(0, QUOTE).join("")) return [cut(a, 0), cut(b, 0)];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  const from = Math.max(0, same - 20);
  return [cut(a, from), cut(b, from)];
}

/** 控えに残す質問。上限を超える質問は切ったと分かる印（…）を付ける（切った質問と、ちょうど上限の長さの別の質問が同じに見えないように） */
export function keptAsk(text: string | undefined): string {
  const chars = Array.from(text ?? "");
  return chars.length > KEPT_ASK_MAX ? chars.slice(0, KEPT_ASK_MAX - 1).join("") + "…" : chars.join("");
}

/** 添付つきの依頼を受け付けたときに呼ぶ（runner から。番号は依頼ごと） */
export function keepAttachment(id: string, officeId: string, staffId: string, provider: string, text: string, files: readonly Attachment[],
  ask?: { id: string | null; text: string }, at = Date.now()) {
  kept.set(id, { id, officeId, staffId, provider, text, files, ...(ask ? { ask } : {}), state: "sending", at });
  notify();
}

/** CLI へ書き始める・書き終えた */
export function writingAttachment(id: string, wire: string, done: boolean) {
  update(id, (item) => !done && item.state === "sending" ? { ...item, state: "writing", wire }
    : done && item.state === "writing" && item.wire === wire ? { ...item, state: "written" } : item);
}

/** 送る処理が終わったとき。書く前に終わった＝送らなかった／書いている途中で終わった＝届いたか分からない */
export function finishAttachment(id: string) {
  update(id, (item) => item.state === "sending" ? { ...item, state: "unsent" }
    : item.state === "writing" ? { ...item, state: "unknown" } : item);
}

/** 書いた接続の、その番の結果（成功なら受け取ったとして消す。失敗・エラーなら届いたか分からない） */
export function receiptAttachment(officeId: string, staffId: string, wire: string, ok: boolean) {
  for (const item of of(officeId, staffId)) {
    if (item.wire !== wire || (item.state !== "written" && item.state !== "writing")) continue;
    update(item.id, (x) => ok ? (x.state === "written" ? undefined : x) : { ...x, state: "unknown" });
  }
}

/** 止めた・取り消した・接続を切った。書く前なら送らなかった、書き始めていれば届いたか分からない（id を渡せばその依頼だけ） */
export function interruptAttachment(officeId: string, staffId: string, id?: string) {
  for (const item of of(officeId, staffId)) {
    if (id && item.id !== id) continue;
    update(item.id, (x) => x.state === "sending" ? { ...x, state: "unsent" }
      : x.state === "writing" || x.state === "written" ? { ...x, state: "unknown" } : x);
  }
}

/** 本人が消した・送り直した */
export function dropAttachment(id: string) {
  if (kept.delete(id)) notify();
}

/** 本人に見せる記録（届いたか分からない・送らなかったもののうち、いちばん新しいもの。いまの AI と同じものだけ） */
export function keptAttachment(officeId: string, staffId: string, provider?: string): KeptAttachment | undefined {
  return of(officeId, staffId)
    .filter((k) => (k.state === "unknown" || k.state === "unsent") && (provider === undefined || k.provider === provider))
    .sort((a, b) => b.at - a.at)[0];
}

/** その会話・その相手の記録の状態（見せないものも含む。古い順。試験と確かめ用） */
export function attachmentStates(officeId: string, staffId: string): KeptState[] {
  return of(officeId, staffId).sort((a, b) => a.at - b.at).map((k) => k.state);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useKeptAttachment(officeId: string, staffId: string, provider: string): KeptAttachment | undefined {
  return useSyncExternalStore(subscribe, () => keptAttachment(officeId, staffId, provider), () => undefined);
}

/** 試験用：全部消す */
export function clearKeptAttachments() {
  kept.clear();
  notify();
}
